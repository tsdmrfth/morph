// Local operator adapter. CLI credentials remain in memory, never in mobile env/files.
import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";

export const root = fileURLToPath(new URL("../", import.meta.url));

export function localServerEnv() {
  if (process.versions.node !== "24.22.2") {
    throw new Error("Use Node 24.22.2");
  }

  const env = { ...process.env };

  for (const line of readFileSync(new URL("../.env", import.meta.url), "utf8").split(/\r?\n/)) {
    const match = line.match(/^\s*([A-Z_]+)\s*=\s*(.*?)\s*$/);

    if (match && !env[match[1]]) {
      env[match[1]] = match[2].replace(/^(["'])(.*)\1$/, "$2");
    }
  }

  if (!env.SUPABASE_SECRET_KEY && !env.SUPABASE_SERVICE_ROLE_KEY) {
    const projectRef = readFileSync(
      new URL("../supabase/.temp/project-ref", import.meta.url),
      "utf8",
    ).trim();

    if (new URL(env.SUPABASE_URL).hostname !== `${projectRef}.supabase.co`) {
      throw new Error("Linked project mismatch");
    }

    let keys;

    try {
      keys = JSON.parse(
        execFileSync(
          "supabase",
          ["projects", "api-keys", "--project-ref", projectRef, "--reveal", "--output", "json"],
          { stdio: ["ignore", "pipe", "pipe"] },
        ),
      );
    } catch {
      throw new Error("Cannot load admin key from authenticated Supabase CLI");
    }

    const list = Array.isArray(keys) ? keys : (keys.api_keys ?? keys.rows);

    env.SUPABASE_SERVICE_ROLE_KEY =
      list?.find((key) => key.name === "service_role")?.api_key ??
      list?.find((key) => key.type === "secret")?.api_key;

    if (!env.SUPABASE_SERVICE_ROLE_KEY) {
      throw new Error("Server credential unavailable");
    }
  }

  return env;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const env = localServerEnv();

  const child = spawnSync(
    process.execPath,
    ["apps/build-worker/src/index.ts", ...process.argv.slice(2)],
    { cwd: root, env, stdio: "inherit" },
  );

  process.exit(child.status ?? 1);
}
