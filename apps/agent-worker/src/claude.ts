import { query, tool, createSdkMcpServer, type Options } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
import { agentEnv, type AgentAuth } from "./auth.ts";
import type { Workspace } from "./workspace.ts";
import { createHash } from "node:crypto";
import { AgentEditError, classifyAgentDetail } from "./failures.ts";
import {
  CODE_PROFILE,
  profileToolNames,
  type StageProfile,
  type WorkspaceToolName,
} from "./profiles.ts";
import { trace, traceSpan, safeErrorChain } from "../../build-worker/src/trace.ts";

export { SYSTEM_PROMPT } from "./profiles.ts";

/** MCP tool names of the `code` profile. */
export const TOOL_NAMES = profileToolNames(CODE_PROFILE);

export function claudeOptions(
  workspace: Workspace,
  auth: AgentAuth,
  model: string,
  report?: (code: string) => Promise<void>,
  profile: StageProfile = CODE_PROFILE,
): Options {
  const allowed = profileToolNames(profile);

  const reply = (value: unknown) => ({
    content: [{ type: "text" as const, text: JSON.stringify(value) }],
  });

  const guarded = async (
    name: string,
    path: string,
    inputBytes: number,
    action: () => Promise<unknown>,
  ) => {
    try {
      const value = await traceSpan("workspace_tool", { tool: name, path, inputBytes }, action);

      trace("tool_result", {
        tool: name,
        path,
        outcome: "succeeded",
        outputBytes: typeof value === "string" ? Buffer.byteLength(value) : undefined,
        files: Array.isArray(value) ? value.length : undefined,
        sha256:
          typeof value === "string" ? createHash("sha256").update(value).digest("hex") : undefined,
      });

      return reply(value);
    } catch (error) {
      trace("tool_result", {
        tool: name,
        path,
        outcome: "rejected",
        errors: safeErrorChain(error),
      });

      return { ...reply({ error: "workspace_operation_rejected" }), isError: true };
    }
  };

  const server = createSdkMcpServer({
    name: "workspace",
    version: "1.0.0",
    tools: [
      tool(
        "list_dir",
        "List a directory inside user-app/ or the read-only shell-api/pack/",
        { path: z.string().max(240) },
        ({ path }) => guarded("list_dir", path, 0, () => workspace.listDir(path)),
      ),
      tool(
        "read_file",
        "Read user-app/, shell-api/index.d.ts or the read-only shell-api/pack/",
        { path: z.string().max(240) },
        ({ path }) => guarded("read_file", path, 0, () => workspace.readFile(path)),
      ),
      tool(
        "write_file",
        "Replace a source file inside user-app/src/",
        { path: z.string().max(240), content: z.string().max(512 * 1024) },
        ({ path, content }) =>
          guarded("write_file", path, Buffer.byteLength(content), async () => {
            await workspace.writeFile(path, content);

            trace("source_written", {
              path,
              bytes: Buffer.byteLength(content),
              sha256: createHash("sha256").update(content).digest("hex"),
            });

            return { written: true };
          }),
      ),
    ].filter((definition) => profile.tools.includes(definition.name as WorkspaceToolName)),
  });

  const permitted = (input: { hook_event_name: string; tool_name?: string }) =>
    input.hook_event_name === "PreToolUse" && allowed.includes(input.tool_name ?? "");

  return {
    cwd: workspace.root,
    model,
    systemPrompt: profile.systemPrompt,
    env: agentEnv(auth),
    tools: [],
    allowedTools: allowed,
    settingSources: [],
    permissionMode: "dontAsk",
    mcpServers: { workspace: server },
    // Only the workspace server above: never the account's own connectors or on-disk MCP configuration.
    strictMcpConfig: true,
    persistSession: false,
    maxTurns: profile.maxTurns,
    hooks: {
      PreToolUse: [
        {
          hooks: [
            async (input) => {
              const ok = permitted(input);

              trace("tool_permission", {
                tool:
                  ok && input.hook_event_name === "PreToolUse"
                    ? input.tool_name
                    : "unapproved_tool",
                outcome: ok ? "allow" : "deny",
              });

              if (ok && input.hook_event_name === "PreToolUse") {
                await report?.(`tool_${input.tool_name.split("__").at(-1)}`);
              }

              return {
                hookSpecificOutput: {
                  hookEventName: "PreToolUse",
                  permissionDecision: ok ? "allow" : "deny",
                  permissionDecisionReason: "Scoped workspace tools only",
                },
              };
            },
          ],
        },
      ],
    },
  };
}

/** What one session cost: numbers only, reported to the run record and never to the user. */
export interface SessionUsage {
  costUsd: number;
  inputTokens: number;
  outputTokens: number;
  durationMs: number;
  turns: number;
}

export interface ClaudeRunOptions {
  /** Called once with the session's cost when the SDK reports its result. */
  usage?: (usage: SessionUsage) => void;
  /** Capability profile of the stage. Defaults to `code`. */
  profile?: StageProfile;
  /** Session ceiling in ms; the workflow passes min(profile ceiling, remaining budget). */
  timeoutMs?: number;
  /** Aborts the session when the job lease is lost. */
  signal?: AbortSignal;
  /** Injectable SDK entry point, for tests only. */
  query?: typeof query;
}

export async function runClaude(
  workspace: Workspace,
  auth: AgentAuth,
  model: string,
  prompt: string,
  report?: (code: string) => Promise<void>,
  run: ClaudeRunOptions = {},
): Promise<string> {
  return traceSpan("sdk_session", { model }, () =>
    runClaudeSession(workspace, auth, model, prompt, report, run),
  );
}

async function runClaudeSession(
  workspace: Workspace,
  auth: AgentAuth,
  model: string,
  prompt: string,
  report: ((code: string) => Promise<void>) | undefined,
  run: ClaudeRunOptions,
): Promise<string> {
  const profile = run.profile ?? CODE_PROFILE;
  const allowed = profileToolNames(profile);
  const abortController = new AbortController();

  // The profile is a hard ceiling; a caller may only shorten it.
  const timeout = setTimeout(
    () => abortController.abort(),
    Math.min(run.timeoutMs ?? profile.timeoutMs, profile.timeoutMs),
  );

  const stop = () => abortController.abort();

  if (run.signal?.aborted) {
    stop();
  }

  run.signal?.addEventListener("abort", stop, { once: true });

  let stream: ReturnType<typeof query> | undefined;
  let success = false;
  let finalText = "";

  try {
    stream = (run.query ?? query)({
      prompt,
      options: { ...claudeOptions(workspace, auth, model, report, profile), abortController },
    });

    for await (const message of stream) {
      trace("sdk_message", { messageType: message.type });

      if (message.type === "system" && message.subtype === "init") {
        const unexpected = message.tools.filter((name) => !allowed.includes(name));

        if (unexpected.length) {
          // Tool names are identifiers, not user content; the trace drops anything that is not a plain word.
          for (const name of unexpected.slice(0, 10)) {
            trace("unexpected_agent_tool", { tool: name });
          }

          throw new Error("unexpected_agent_tool");
        }
      }

      if (message.type === "result") {
        trace("sdk_result", {
          subtype: message.subtype,
          durationMs: message.duration_ms,
          apiDurationMs: message.duration_api_ms,
          turns: message.num_turns,
          costUsd: message.total_cost_usd,
          inputTokens: message.usage.input_tokens,
          outputTokens: message.usage.output_tokens,
        });

        const finite = (value: unknown) =>
          typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : 0;

        run.usage?.({
          costUsd: finite(message.total_cost_usd),
          inputTokens: finite(message.usage.input_tokens),
          outputTokens: finite(message.usage.output_tokens),
          durationMs: finite(message.duration_ms),
          turns: finite(message.num_turns),
        });

        success = message.subtype === "success" && !message.is_error;

        if (success && message.subtype === "success") {
          finalText = message.result;
        }

        if (!success) {
          const detail = message.subtype === "success" ? message.result : message.errors.join(" ");

          if (abortController.signal.aborted) {
            // Our own abort (session timeout / budget cap) surfaced as a result message.
            throw new AgentEditError("timeout", "agent_timeout_failed");
          }

          const kind = classifyAgentDetail(detail);

          throw new AgentEditError(kind, `agent_${kind}_failed:${message.subtype}`);
        }
      }
    }

    if (!success) {
      throw new Error("agent_result_missing");
    }

    return finalText;
  } catch (error) {
    if (abortController.signal.aborted && !(error instanceof AgentEditError)) {
      throw new AgentEditError("timeout", "agent_timeout_failed", { cause: error });
    }

    throw error;
  } finally {
    clearTimeout(timeout);
    run.signal?.removeEventListener("abort", stop);
    stream?.close();
  }
}
