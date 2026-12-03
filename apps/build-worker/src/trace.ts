import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import {
  constants,
  closeSync,
  fstatSync,
  fsyncSync,
  mkdirSync,
  openSync,
  writeSync,
} from "node:fs";
import { join } from "node:path";

type Fields = Record<string, unknown>;

export type WorkLogSink = (record: Fields) => void;

interface Context {
  requestId?: string;
  jobId?: string;
  buildId?: string;
  workerId?: string;
  spanId?: string;
  sink?: WorkLogSink;
}

const context = new AsyncLocalStorage<Context>();
let defaultSink: WorkLogSink | undefined;
const runId = randomUUID();
let sequence = 0;
const id = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;

const knownErrors = new Set([
  "agent_timeout_failed",
  "command_timeout",
  "command_output_limit",
  "command_spawn_failed",
  "untrusted_runner_image",
  "native_binary_required",
  "build_snapshot_mismatch",
  "invalid_manifest_order_or_hash",
  "invalid_source_path",
  "lock_hash_mismatch",
  "invalid_public_env",
  "invalid_public_url",
  "server_key_in_public_env",
  "runner_result_mismatch",
  "invalid_export_files",
  "missing_export_metadata",
  "unsafe_export_reference",
  "eas_head_changed",
  "agent_base_mismatch",
  "agent_request_missing",
  "agent_pipeline_failed",
  "agent_completion_uncertain",
  "agent_repair_exhausted",
  "agent_plan_invalid",
  "agent_plan_uncertain",
  "agent_plan_unavailable",
  "agent_plan_needs_dependency",
  "agent_tests_invalid",
  "agent_test_writer_requires_plan",
  "agent_test_writer_unavailable",
  "agent_criteria_unmet",
  "agent_lease_lost",
  "agent_budget_exhausted",
  "agent_result_missing",
  "unexpected_agent_tool",
  "snapshot_typecheck_failed",
  "snapshot_integrity_or_size",
  "storage_readback_mismatch",
  "work_log_write_failed",
  "workspace_operation_rejected",
  "ENOENT",
  "EACCES",
  "ENOSPC",
  "EMFILE",
  "EIO",
  "ECONNREFUSED",
  "ECONNRESET",
  "ETIMEDOUT",
  "ENOTFOUND",
  "EPIPE",
  "EAGAIN",
  "outside_user_app",
  "workspace_replaced",
  "special_entry_rejected",
  "source_limit",
  "file_size_or_type",
  "protected_file",
  "file_size_or_encoding",
  "contract_changed",
  "unexpected_workspace_entry",
  "snapshot_integrity_or_size",
  "agent_auth_config_required",
  "parent_integrity_failed",
  "snapshot_entry_invalid",
  "snapshot_integrity_failed",
  "snapshot_manifest_tampered",
  "snapshot_source_tampered",
  "snapshot_tree_tampered",
  "snapshot_validation_mismatch",
  "file_count_limit",
  "file_missing",
  "symlink_rejected",
  "channel_branch_missing",
  "channel_rollout_unsupported",
  "compatible_group_missing",
  "eas_result_mismatch",
  "unexpected_eas_updates",
  "invalid_shell_commit",
  "node_pin_mismatch",
  "unsafe_shell_path",
  "unsupported_git_entry",
  "unsupported_seed_entry",
  "export_size_limit",
  "invalid_asset_extension",
  "invalid_export_data",
  "invalid_export_metadata",
  "invalid_runner_mount",
  "invalid_runner_resource",
  "unsafe_export_path",
  "child_files_mismatch",
  "child_hash_mismatch",
  "child_parent_mismatch",
  "invalid_child_manifest",
  "invalid_manifest_files",
  "invalid_s0_inventory",
  "manifest_hash_mismatch",
  "missing_snapshot_entry",
  "shell_hash_mismatch",
  "snapshot_blob_limit",
  "snapshot_insert_missing",
  "snapshot_manifest_hash_mismatch",
  "snapshot_metadata_mismatch",
  "snapshot_missing",
  "source_hash_mismatch",
]);

export function safeErrorChain(error: unknown): string[] {
  const codes: string[] = [];
  const seen = new Set<unknown>();

  while (error && !seen.has(error) && codes.length < 8) {
    seen.add(error);
    const message = error instanceof Error ? error.message : "";

    if (process.env.MORPH_DEBUG_ERRORS) {
      console.error("DEBUG_ERR", error);
    }

    const controlled =
      knownErrors.has(message) ||
      /^command_failed:(docker|git|pnpm|node):-?\d+$/.test(message) ||
      /^agent_(authentication|rate_limit|execution)_failed:(success|error_during_execution|error_max_turns|error_max_budget_usd|error_max_structured_output_retries)$/.test(
        message,
      ) ||
      /^supabase_operation_failed:([A-Z0-9]{5}|unknown)$/.test(message);

    const errno = (error as { code?: unknown }).code;

    codes.push(
      controlled
        ? message
        : typeof errno === "string" && knownErrors.has(errno)
          ? errno
          : "unclassified_error",
    );

    error = error instanceof Error ? error.cause : undefined;
  }

  return codes.length ? codes : ["unclassified_error"];
}

// Explicit metadata allowlist: callers cannot accidentally persist prompts,
// tool arguments/results, stderr, source, provider text, env or credentials.
const numbers = new Set([
  "durationMs",
  "apiDurationMs",
  "attempt",
  "inputBytes",
  "outputBytes",
  "stderrBytes",
  "inputTokens",
  "outputTokens",
  "turns",
  "sessions",
  "sessionMs",
  "costUsd",
  "files",
  "bytes",
  "issues",
  "messages",
  "exitCode",
  "remainingMs",
  "retry",
  "waitMs",
  "totalMs",
  "criteria",
  "tests",
  "testIds",
  "passed",
  "failed",
  "notRun",
  "missing",
  "unused",
]);

const words = new Set([
  "stage",
  "code",
  "operation",
  "model",
  "tool",
  "outcome",
  "messageType",
  "subtype",
  "command",
  "signal",
  "failure",
  "profile",
  "promptVersion",
  "reason",
  "detail",
]);

function metadata(fields: Fields): Fields {
  const result: Fields = {};

  for (const [key, value] of Object.entries(fields)) {
    if (numbers.has(key) && typeof value === "number" && Number.isFinite(value)) {
      result[key] = value;
    } else if (
      words.has(key) &&
      typeof value === "string" &&
      /^[a-zA-Z0-9_:.-]{1,100}$/.test(value) &&
      !/^(sb_|sbp_|sk-|eyJ)/.test(value)
    ) {
      result[key] = value;
    } else if (
      [
        "requestId",
        "jobId",
        "buildId",
        "snapshotId",
        "updateId",
        "group",
        "spanId",
        "parentSpanId",
      ].includes(key) &&
      typeof value === "string" &&
      id.test(value)
    ) {
      result[key] = value;
    } else if (
      key === "workerId" &&
      typeof value === "string" &&
      /^(agent|build|shell-touch-fix|mobile-bootstrap)-[a-f0-9-]{36}$/.test(value)
    ) {
      result[key] = value;
    } else if (
      key === "path" &&
      typeof value === "string" &&
      value.length <= 240 &&
      /^(user-app\/(src\/)?[a-zA-Z0-9_./-]+|shell-api\/index.d.ts)$/.test(value) &&
      !value.split("/").some((part) => part === ".." || part.startsWith("."))
    ) {
      result[key] = value;
    } else if (
      ["sha256", "configHash", "promptHash"].includes(key) &&
      typeof value === "string" &&
      /^[a-f0-9]{64}$/.test(value)
    ) {
      result[key] = value;
    } else if (key === "errors" && Array.isArray(value)) {
      result[key] = value
        .slice(0, 8)
        .map((code) =>
          typeof code === "string" && safeErrorChain(new Error(code))[0] === code
            ? code
            : "unclassified_error",
        );
    } else if (key === "diagnostics" && Array.isArray(value)) {
      result[key] = value
        .filter(
          (code) =>
            typeof code === "string" &&
            /^(TS\d{3,6}|@typescript-eslint\/[a-z-]{1,40}|ERR_PNPM_[A-Z_]+|docker_unavailable|disk_full|permission_denied)$/.test(
              code,
            ),
        )
        .slice(0, 30);
    }
  }

  return result;
}

export function createWorkLogSink(directory: string): WorkLogSink {
  mkdirSync(directory, { recursive: true, mode: 0o700 });

  return (record) => {
    const file =
      typeof record.requestId === "string" && id.test(record.requestId)
        ? record.requestId
        : typeof record.buildId === "string" && id.test(record.buildId)
          ? `build-${record.buildId}`
          : "worker";

    const path = join(directory, `${file}.jsonl`);
    let fd: number | undefined;

    try {
      fd = openSync(
        path,
        constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT | constants.O_NOFOLLOW,
        0o600,
      );

      const stat = fstatSync(fd);

      if (!stat.isFile() || stat.nlink !== 1 || (stat.mode & 0o077) !== 0) {
        throw new Error("unsafe_log_file");
      }

      const bytes = Buffer.from(JSON.stringify(record) + "\n");
      let written = 0;

      while (written < bytes.length) {
        written += writeSync(fd, bytes, written, bytes.length - written);
      }

      fsyncSync(fd);
    } catch {
      throw new Error("work_log_write_failed");
    } finally {
      if (fd !== undefined) {
        closeSync(fd);
      }
    }
  };
}

export function configureWorkLogs(directory: string) {
  defaultSink = createWorkLogSink(directory);
  trace("work_log_ready");
}

export function withTrace<T>(
  fields: Omit<Context, "sink">,
  action: () => T,
  sink?: WorkLogSink,
): T {
  return context.run({ ...context.getStore(), ...fields, ...(sink ? { sink } : {}) }, action);
}

/** The request the current work belongs to, for local-only artifacts that must be filed per request. */
export function currentRequestId(): string | undefined {
  return context.getStore()?.requestId;
}

export function trace(event: string, fields: Fields = {}) {
  const ctx = context.getStore();
  const sink = ctx?.sink ?? defaultSink;

  if (!sink) {
    return;
  }

  sink({
    time: new Date().toISOString(),
    runId,
    pid: process.pid,
    sequence: ++sequence,
    event: /^[a-z_]{1,80}$/.test(event) ? event : "unknown_event",
    ...metadata({ ...ctx, ...fields }),
  });
}

export async function traceSpan<T>(
  stage: string,
  fields: Fields,
  action: () => Promise<T>,
): Promise<T> {
  const parentSpanId = context.getStore()?.spanId;

  return withTrace({ spanId: randomUUID() }, async () => {
    const started = performance.now();
    trace("stage_started", { ...fields, stage, parentSpanId });

    try {
      const result = await action();

      trace("stage_completed", {
        ...fields,
        stage,
        durationMs: Math.round(performance.now() - started),
      });

      return result;
    } catch (error) {
      trace("stage_failed", {
        ...fields,
        stage,
        durationMs: Math.round(performance.now() - started),
        errors: safeErrorChain(error),
      });

      throw error;
    }
  });
}
