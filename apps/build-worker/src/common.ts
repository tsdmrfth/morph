import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { createClient } from "@supabase/supabase-js";
import type { Database, Json } from "@morph/db";

export const PROJECT_ID = "700796af-417d-4d13-8ee2-f34cfe4f825c";
export const sha256 = (bytes: string | Uint8Array) => createHash("sha256").update(bytes).digest("hex");
export function assert(value: unknown, code: string): asserts value {
  if (!value) throw new Error(code);
}
export function uuid(value: string): string {
  assert(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value), "invalid_uuid");
  return value;
}
export function serviceClient() {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY;
  assert(url && key, "missing_server_supabase_config");
  return createClient<Database>(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
}
export type Client = ReturnType<typeof serviceClient>;
export function result<T>(response: { data: T; error: { code?: string; message?: string } | null }): T {
  if (response.error) throw new Error(`supabase_operation_failed:${response.error.code ?? "unknown"}`);
  return response.data;
}
export function json(value: unknown): Json { return JSON.parse(JSON.stringify(value)) as Json; }

// Dependency/export subprocesses receive no server credentials or inherited test flags.
export function buildEnv(publicEnv: Record<string, string> = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    PATH: process.env.PATH, HOME: process.env.HOME, TMPDIR: process.env.TMPDIR,
    CI: "1", EXPO_NO_TELEMETRY: "1", EXPO_NO_DOTENV: "1", EAS_NO_VCS: "1",
  };
  return { ...env, ...publicEnv };
}
export function publicEnv(value: unknown): Record<string, string> {
  assert(value && typeof value === "object" && !Array.isArray(value), "invalid_public_env");
  const env = value as Record<string, string>;
  const keys = ["EXPO_PUBLIC_SUPABASE_URL", "EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY"];
  assert(Object.keys(env).length === 2 && keys.every(key => typeof env[key] === "string" && env[key]), "invalid_public_env");
  assert(new URL(env.EXPO_PUBLIC_SUPABASE_URL!).protocol === "https:", "invalid_public_url");
  const key = env.EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY!;
  if (!key.startsWith("sb_publishable_")) {
    let role: unknown;
    try { role = JSON.parse(Buffer.from(key.split(".")[1]!, "base64url").toString()).role; } catch { /* rejected below */ }
    assert(role === "anon", "server_key_in_public_env");
  }
  return env;
}

export interface RunOptions { cwd: string; env?: NodeJS.ProcessEnv; timeoutMs?: number; maxBytes?: number }
export async function run(command: string, args: string[], options: RunOptions): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: options.cwd, env: options.env ?? buildEnv(), stdio: ["ignore", "pipe", "pipe"], detached: true,
    });
    const chunks: Buffer[] = [];
    let bytes = 0;
    let failure: Error | undefined;
    const stop = (code: string) => {
      failure ??= new Error(code);
      if (child.pid) { try { process.kill(-child.pid, "SIGKILL"); } catch { /* already exited */ } }
    };
    const timer = setTimeout(() => stop("command_timeout"), options.timeoutMs ?? 10 * 60_000);
    child.stdout.on("data", (chunk: Buffer) => {
      bytes += chunk.length;
      if (bytes > (options.maxBytes ?? 16 * 1024 * 1024)) stop("command_output_limit");
      else chunks.push(chunk);
    });
    // Never echo CLI output: it may contain environment values, tokens or signed URLs.
    child.stderr.on("data", (chunk: Buffer) => {
      bytes += chunk.length;
      if (bytes > (options.maxBytes ?? 16 * 1024 * 1024)) stop("command_output_limit");
    });
    child.on("error", () => { clearTimeout(timer); reject(new Error("command_spawn_failed")); });
    child.on("close", code => {
      clearTimeout(timer);
      if (failure || code !== 0) reject(failure ?? new Error(`command_failed:${command}:${code}`));
      else resolve(Buffer.concat(chunks).toString());
    });
  });
}
