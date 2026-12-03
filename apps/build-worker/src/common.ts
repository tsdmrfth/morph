import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { basename } from "node:path";
import { trace, traceSpan } from "./trace.ts";
import { createClient } from "@supabase/supabase-js";
import type { Database, Json } from "@morph/db";

// Your EAS project ID; must match the shell's app.config.ts. No built-in default.
export function expoProjectId(): string {
  const value = process.env.EXPO_PROJECT_ID;

  assert(value, "missing_EXPO_PROJECT_ID");
  assert(
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value),
    "invalid_expo_project_id",
  );

  return value;
}

// Non-secret Expo identity forwarded to the runner so app.config.ts resolves identically there.
export function expoIdentityEnv(): Record<string, string> {
  const owner = process.env.EXPO_OWNER;

  assert(owner, "missing_EXPO_OWNER");
  assert(/^[A-Za-z0-9._-]+$/.test(owner), "invalid_expo_identity");

  return { EXPO_PROJECT_ID: expoProjectId(), EXPO_OWNER: owner };
}

export const sha256 = (bytes: string | Uint8Array) =>
  createHash("sha256").update(bytes).digest("hex");

export function assert(value: unknown, code: string): asserts value {
  if (!value) {
    throw new Error(code);
  }
}

export function uuid(value: string): string {
  assert(
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value),
    "invalid_uuid",
  );

  return value;
}

export function serviceClient() {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY;
  assert(url && key, "missing_server_supabase_config");

  return createClient<Database>(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

export type Client = ReturnType<typeof serviceClient>;

export function result<T>(response: {
  data: T;
  error: { code?: string; message?: string } | null;
}): T {
  if (response.error) {
    throw new Error(`supabase_operation_failed:${response.error.code ?? "unknown"}`);
  }

  return response.data;
}

/** Keeps a running job's lease fresh. Failures are ignored: an expired lease is the recovery path. */
export function startHeartbeat(client: Client, jobId: string, workerId: string, everyMs = 60_000) {
  const timer = setInterval(() => {
    void (async () => {
      try {
        await client.rpc("heartbeat_job", { p_job_id: jobId, p_worker_id: workerId });
      } catch {
        /* lease expiry is the recovery path */
      }
    })();
  }, everyMs);

  timer.unref();

  return () => clearInterval(timer);
}

export function json(value: unknown): Json {
  return JSON.parse(JSON.stringify(value)) as Json;
}

// For trusted controller tooling only. Untrusted code uses the Docker runner.
export function buildEnv(publicEnv: Record<string, string> = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    PATH: process.env.PATH,
    HOME: "/nonexistent",
    TMPDIR: "/tmp",
    CI: "1",
    EXPO_NO_TELEMETRY: "1",
    EXPO_NO_DOTENV: "1",
    EAS_NO_VCS: "1",
  };

  return { ...env, ...publicEnv };
}

export function publicEnv(value: unknown): Record<string, string> {
  assert(value && typeof value === "object" && !Array.isArray(value), "invalid_public_env");
  const env = value as Record<string, string>;
  const keys = ["EXPO_PUBLIC_SUPABASE_URL", "EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY"];

  assert(
    Object.keys(env).length === 2 && keys.every((key) => typeof env[key] === "string" && env[key]),
    "invalid_public_env",
  );

  assert(new URL(env.EXPO_PUBLIC_SUPABASE_URL!).protocol === "https:", "invalid_public_url");
  const key = env.EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY!;

  if (!key.startsWith("sb_publishable_")) {
    let role: unknown;

    try {
      role = JSON.parse(Buffer.from(key.split(".")[1]!, "base64url").toString()).role;
    } catch {
      /* rejected below */
    }

    assert(role === "anon", "server_key_in_public_env");
  }

  // Runner-only overlays must never mutate the controller's shared configuration.
  return { ...env };
}

export interface RunOptions {
  cwd: string;
  env?: NodeJS.ProcessEnv;
  timeoutMs?: number;
  maxBytes?: number;
}

export async function run(command: string, args: string[], options: RunOptions): Promise<string> {
  return traceSpan(
    "command",
    { command: basename(command) },
    () =>
      new Promise<string>((resolve, reject) => {
        const child = spawn(command, args, {
          cwd: options.cwd,
          env: options.env ?? buildEnv(),
          stdio: ["ignore", "pipe", "pipe"],
          detached: true,
        });

        const chunks: Buffer[] = [];
        let bytes = 0;
        let outputBytes = 0;
        let stderrBytes = 0;
        let stderrTail = "";
        const diagnostics = new Set<string>();
        let failure: Error | undefined;

        const stop = (code: string) => {
          failure ??= new Error(code);

          if (child.pid) {
            try {
              process.kill(-child.pid, "SIGKILL");
            } catch {
              /* already exited */
            }
          }
        };

        const timer = setTimeout(() => stop("command_timeout"), options.timeoutMs ?? 10 * 60_000);

        child.stdout.on("data", (chunk: Buffer) => {
          bytes += chunk.length;
          outputBytes += chunk.length;

          if (bytes > (options.maxBytes ?? 16 * 1024 * 1024)) {
            stop("command_output_limit");
          } else {
            chunks.push(chunk);
          }
        });

        // Never echo CLI output: it may contain environment values, tokens or signed URLs.
        child.stderr.on("data", (chunk: Buffer) => {
          bytes += chunk.length;
          stderrBytes += chunk.length;
          const text = stderrTail + chunk.toString("utf8");

          for (const code of text.match(/\b(?:TS\d{3,6}|ERR_PNPM_[A-Z_]+)\b/g) ?? []) {
            if (diagnostics.size < 30) {
              diagnostics.add(code);
            }
          }

          if (/cannot connect to.*docker|docker daemon.*not running/i.test(text)) {
            diagnostics.add("docker_unavailable");
          }

          if (/no space left on device/i.test(text)) {
            diagnostics.add("disk_full");
          }

          if (/permission denied/i.test(text)) {
            diagnostics.add("permission_denied");
          }

          stderrTail = text.slice(-256);

          if (bytes > (options.maxBytes ?? 16 * 1024 * 1024)) {
            stop("command_output_limit");
          }
        });

        child.on("error", () => {
          clearTimeout(timer);
          reject(new Error("command_spawn_failed"));
        });

        child.on("close", (code, signal) => {
          clearTimeout(timer);

          try {
            trace("command_result", {
              command: basename(command),
              exitCode: code,
              signal,
              outputBytes,
              stderrBytes,
              diagnostics: [...diagnostics],
            });
          } catch (error) {
            reject(error);

            return;
          }

          if (failure || code !== 0) {
            reject(failure ?? new Error(`command_failed:${command}:${code}`));
          } else {
            resolve(Buffer.concat(chunks).toString());
          }
        });
      }),
  );
}
