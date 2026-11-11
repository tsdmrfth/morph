import assert from "node:assert/strict";
import { test } from "node:test";
import { claudeOptions, runClaude, SYSTEM_PROMPT, TOOL_NAMES } from "../src/claude.ts";
import { SESSION_CAP_MS } from "../src/budget.ts";
import { AgentEditError } from "../src/failures.ts";
import {
  CODE_PROFILE,
  PLAN_PROFILE,
  profileToolNames,
  type StageProfile,
} from "../src/profiles.ts";
import { Workspace } from "../src/workspace.ts";
import { withTrace } from "../../build-worker/src/trace.ts";

const auth = { mode: "subscription" as const, localOnly: true as const };
const contract = Buffer.from("export interface FeatureProps {}");
const files = [{ path: "src/App.tsx", bytes: Buffer.from("export default () => null;") }];

type Query = NonNullable<NonNullable<Parameters<typeof runClaude>[5]>["query"]>;

const WRITE = "mcp__workspace__write_file";
const READ = "mcp__workspace__read_file";
const LIST = "mcp__workspace__list_dir";

async function withWorkspace<T>(fn: (ws: Workspace) => Promise<T>) {
  const ws = await Workspace.create(files, contract);

  try {
    return await fn(ws);
  } finally {
    await ws.dispose();
  }
}

/** Runs the PreToolUse hook the way the SDK does and returns its decision plus the traced records. */
const reported: string[] = [];

async function decide(profile: StageProfile, toolName: string) {
  return withWorkspace(async (ws) => {
    const hook = claudeOptions(
      ws,
      auth,
      "sonnet",
      async (code) => void reported.push(code),
      profile,
    ).hooks!.PreToolUse![0]!.hooks[0]!;

    const records: Record<string, unknown>[] = [];

    const output = await withTrace(
      {},
      () =>
        hook(
          {
            hook_event_name: "PreToolUse",
            tool_name: toolName,
            tool_input: {},
            tool_use_id: "id",
            session_id: "id",
            transcript_path: "",
            cwd: ws.root,
          },
          undefined,
          { signal: new AbortController().signal },
        ),
      (record) => records.push(record),
    );

    return {
      decision: (output as { hookSpecificOutput: { permissionDecision: string } })
        .hookSpecificOutput.permissionDecision,
      records,
    };
  });
}

function fakeQuery(messages: unknown[], hang = false): Query {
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
  }) as unknown as Query;
}

const success = {
  type: "result",
  subtype: "success",
  is_error: false,
  duration_ms: 1,
  duration_api_ms: 1,
  num_turns: 1,
  total_cost_usd: 0,
  usage: { input_tokens: 1, output_tokens: 1 },
};

const sessionWith = (profile: StageProfile, tools: string[], timeoutMs?: number) =>
  withWorkspace((ws) =>
    runClaude(ws, auth, "sonnet", "{}", undefined, {
      profile,
      timeoutMs,
      query: fakeQuery([{ type: "system", subtype: "init", tools }, success]),
    }),
  );

test("the code profile keeps today's tools, limits and prompt", async () => {
  assert.deepEqual(TOOL_NAMES, [LIST, READ, WRITE]);
  assert.deepEqual(profileToolNames(CODE_PROFILE), TOOL_NAMES);
  assert.equal(CODE_PROFILE.maxTurns, 16);
  assert.equal(CODE_PROFILE.timeoutMs, SESSION_CAP_MS);
  assert.equal(CODE_PROFILE.systemPrompt, SYSTEM_PROMPT);

  await withWorkspace(async (ws) => {
    const defaults = claudeOptions(ws, auth, "sonnet");
    const explicit = claudeOptions(ws, auth, "sonnet", undefined, CODE_PROFILE);

    for (const options of [defaults, explicit]) {
      assert.deepEqual(options.allowedTools, TOOL_NAMES);
      assert.equal(options.maxTurns, 16);
      assert.equal(options.systemPrompt, SYSTEM_PROMPT);
      // Only the workspace server: an account login's own connectors must never reach a session.
      assert.equal(options.strictMcpConfig, true);
      assert.equal(options.env?.ENABLE_CLAUDEAI_MCP_SERVERS, "false");
    }
  });

  const allowed = await decide(CODE_PROFILE, WRITE);
  assert.equal(allowed.decision, "allow");
  assert.equal(allowed.records[0]!.tool, WRITE);
  assert.equal(allowed.records[0]!.outcome, "allow");
  assert.deepEqual(reported, ["tool_write_file"]);
});

test("the plan profile is read-only: list_dir and read_file, nothing else", async () => {
  assert.deepEqual(PLAN_PROFILE.tools, ["list_dir", "read_file"]);
  assert.deepEqual(profileToolNames(PLAN_PROFILE), [LIST, READ]);

  await withWorkspace(async (ws) => {
    const options = claudeOptions(ws, auth, "sonnet", undefined, PLAN_PROFILE);
    assert.deepEqual(options.allowedTools, [LIST, READ]);
    assert.equal(options.maxTurns, PLAN_PROFILE.maxTurns);
    assert.equal(options.systemPrompt, PLAN_PROFILE.systemPrompt);
    assert.deepEqual(options.tools, []);

    // The MCP server itself must not register write_file (SDK internal, checked on purpose).
    const server = (options.mcpServers as Record<string, { instance: unknown }>).workspace!;

    const registered = (server.instance as { _registeredTools: Record<string, unknown> })
      ._registeredTools;

    assert.deepEqual(Object.keys(registered), ["list_dir", "read_file"]);
  });
});

test("plan profile: the hook allows reads and rejects write_file and unknown tools", async () => {
  assert.equal((await decide(PLAN_PROFILE, READ)).decision, "allow");
  assert.equal((await decide(PLAN_PROFILE, LIST)).decision, "allow");

  const write = await decide(PLAN_PROFILE, WRITE);
  assert.equal(write.decision, "deny");

  assert.equal(write.records[0]!.event, "tool_permission");
  assert.equal(write.records[0]!.tool, "unapproved_tool");
  assert.equal(write.records[0]!.outcome, "deny");

  assert.equal((await decide(PLAN_PROFILE, "Bash")).decision, "deny");
});

test("plan profile: a session that exposes write_file is rejected at start", async () => {
  await assert.rejects(sessionWith(PLAN_PROFILE, [LIST, READ, WRITE]), /unexpected_agent_tool/);
  await sessionWith(PLAN_PROFILE, [LIST, READ]);

  // The same tool set is fine for the code profile.
  await sessionWith(CODE_PROFILE, [LIST, READ, WRITE]);
});

async function timeoutAfter(profileMs: number, callerMs: number | undefined) {
  const started = Date.now();

  await assert.rejects(
    withWorkspace((ws) =>
      runClaude(ws, auth, "sonnet", "{}", undefined, {
        profile: { ...PLAN_PROFILE, timeoutMs: profileMs },
        timeoutMs: callerMs,
        query: fakeQuery([{ type: "system", subtype: "init", tools: [LIST, READ] }], true),
      }),
    ),
    (error) => {
      assert.ok(error instanceof AgentEditError);
      assert.equal(error.kind, "timeout");

      return true;
    },
  );

  return Date.now() - started;
}

test("the profile timeout is a ceiling: a larger caller value cannot extend it", async () => {
  assert.ok((await timeoutAfter(30, 60_000)) < 2_000);
  assert.ok((await timeoutAfter(30, undefined)) < 2_000);
});

test("a caller may shorten the profile timeout", async () => {
  assert.ok((await timeoutAfter(60_000, 30)) < 2_000);
});

test("a successful session hands back the final result text", async () => {
  const text = await withWorkspace((ws) =>
    runClaude(ws, auth, "sonnet", "{}", undefined, {
      profile: PLAN_PROFILE,
      query: fakeQuery([
        { type: "system", subtype: "init", tools: [LIST, READ] },
        { ...success, result: '{"schemaVersion":1}' },
      ]),
    }),
  );

  assert.equal(text, '{"schemaVersion":1}');
});

test("the coding prompt takes its import rule from the parent's manifest, legacy text unchanged", async () => {
  const { codeProfile } = await import("../src/profiles.ts");

  const manifest = {
    schemaVersion: 1 as const,
    baseShellCommit: "a".repeat(40),
    runtimeVersion: "v2",
    dependencyLockHash: "b".repeat(64),
    platforms: ["ios" as const],
    dependencies: { react: "19.3.0", "react-native": "0.88.1", "expo-camera": "17.0.8" },
    nativeModules: ["expo-camera"],
    permissions: { ios: ["NSCameraUsageDescription"], android: [] },
    allowedImports: ["react", "react-native", "react/jsx-runtime", "expo-camera"],
    typeOnlyImports: [],
  };

  assert.equal(codeProfile().systemPrompt, SYSTEM_PROMPT);
  assert.equal(codeProfile(null).systemPrompt, SYSTEM_PROMPT);

  assert.ok(
    codeProfile(manifest).systemPrompt.includes("Imports: react, react-native, expo-camera,"),
  );

  assert.ok(!SYSTEM_PROMPT.includes("expo-camera"));
});
