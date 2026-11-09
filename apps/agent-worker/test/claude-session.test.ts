import assert from "node:assert/strict";
import { test } from "node:test";
import { runClaude, TOOL_NAMES, type ClaudeRunOptions } from "../src/claude.ts";
import { AgentEditError } from "../src/failures.ts";
import { Workspace } from "../src/workspace.ts";

const auth = { mode: "subscription" as const, localOnly: true as const };
const contract = Buffer.from("export interface FeatureProps {}");
const files = [{ path: "src/App.tsx", bytes: Buffer.from("export default () => null;") }];

type Fake = NonNullable<ClaudeRunOptions["query"]>;

/** Builds a fake SDK stream from messages; `hang` keeps it open until the session is aborted. */
function fakeQuery(messages: unknown[], hang = false): Fake {
  return ((params: { options?: { abortController?: AbortController } }) => {
    const signal = params.options!.abortController!.signal;

    const generator = (async function* () {
      for (const message of messages) {
        yield message;
      }

      if (hang) {
        await new Promise<never>((_, reject) => {
          signal.addEventListener("abort", () => reject(new Error("The operation was aborted")));
        });
      }
    })();

    return Object.assign(generator, { close() {} });
  }) as unknown as Fake;
}

const init = { type: "system", subtype: "init", tools: TOOL_NAMES };

const result = (fields: Record<string, unknown>) => ({
  type: "result",
  subtype: "success",
  is_error: false,
  duration_ms: 1,
  duration_api_ms: 1,
  num_turns: 1,
  total_cost_usd: 0,
  usage: { input_tokens: 1, output_tokens: 1 },
  ...fields,
});

async function run(query: Fake, timeoutMs = 1_000) {
  const ws = await Workspace.create(files, contract);

  try {
    return await runClaude(ws, auth, "sonnet", "{}", undefined, { query, timeoutMs });
  } finally {
    await ws.dispose();
  }
}

test("a successful session resolves", async () => {
  await run(fakeQuery([init, result({})]));
});

test("session abort at the timeout becomes a typed timeout error with the cause kept", async () => {
  await assert.rejects(run(fakeQuery([init], true), 20), (error) => {
    assert.ok(error instanceof AgentEditError);
    assert.equal(error.kind, "timeout");
    assert.equal(error.message, "agent_timeout_failed");
    assert.match(String((error.cause as Error).message), /aborted/);

    return true;
  });
});

test("provider failure results are classified, not reported as timeouts", async () => {
  const failed = (text: string) =>
    run(
      fakeQuery([
        init,
        result({ subtype: "error_during_execution", is_error: true, errors: [text] }),
      ]),
    );

  await assert.rejects(failed("API Error: 529 overloaded_error"), { kind: "rate_limit" });
  await assert.rejects(failed("Invalid API key"), { kind: "authentication" });
  await assert.rejects(failed("Usage limit reached"), { kind: "execution" });
});

test("unexpected tools and a missing result are rejected", async () => {
  await assert.rejects(
    run(fakeQuery([{ type: "system", subtype: "init", tools: ["Bash"] }])),
    /unexpected_agent_tool/,
  );

  await assert.rejects(run(fakeQuery([init])), /agent_result_missing/);
});

test("a non-success result after our own abort is a timeout, not an execution failure", async () => {
  const query = ((params: { options?: { abortController?: AbortController } }) => {
    const controller = params.options!.abortController!;

    const generator = (async function* () {
      yield init;
      controller.abort();

      yield result({
        subtype: "error_during_execution",
        is_error: true,
        errors: ["Request was aborted"],
      });
    })();

    return Object.assign(generator, { close() {} });
  }) as unknown as Fake;

  await assert.rejects(run(query), { kind: "timeout" });
});

test("aborting the lease signal ends a running session, and an already lost lease never starts one", async () => {
  const controller = new AbortController();
  const ws = await Workspace.create(files, contract);

  try {
    const pending = runClaude(ws, auth, "sonnet", "{}", undefined, {
      query: fakeQuery([init], true),
      timeoutMs: 5_000,
      signal: controller.signal,
    });

    setTimeout(() => controller.abort(), 20);
    await assert.rejects(pending, (error: Error) => error instanceof AgentEditError);

    // The stream ends without a result; the lost lease still makes it a typed error, not a missing result.
    await assert.rejects(
      runClaude(ws, auth, "sonnet", "{}", undefined, {
        query: fakeQuery([init]),
        timeoutMs: 5_000,
        signal: controller.signal,
      }),
      (error: Error) => error instanceof AgentEditError,
    );
  } finally {
    await ws.dispose();
  }
});

test("a session reports its cost as numbers, and bad numbers count as zero", async () => {
  const seen: unknown[] = [];
  const ws = await Workspace.create(files, contract);

  try {
    await runClaude(ws, auth, "sonnet", "{}", undefined, {
      usage: (usage) => seen.push(usage),
      query: fakeQuery([
        init,
        result({
          total_cost_usd: 0.25,
          duration_ms: 900,
          num_turns: 4,
          usage: { input_tokens: 120, output_tokens: -5 },
        }),
      ]),
    });
  } finally {
    await ws.dispose();
  }

  assert.deepEqual(seen, [
    { costUsd: 0.25, inputTokens: 120, outputTokens: 0, durationMs: 900, turns: 4 },
  ]);
});
