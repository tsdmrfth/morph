// Creates two confirmed, disposable test accounts (no email is sent), then cleans up.
// Never imports into the mobile app. Admin credential stays in process memory.
import { execFileSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";

const { createClient } = createRequire(new URL("../packages/db/package.json", import.meta.url))(
  "@supabase/supabase-js",
);

const root = new URL("../", import.meta.url);
const env = {};

for (const line of readFileSync(new URL(".env", root), "utf8").split(/\r?\n/)) {
  const match = line.match(/^\s*([A-Z_]+)\s*=\s*(.*?)\s*$/);

  if (match) {
    env[match[1]] = match[2].replace(/^(["'])(.*)\1$/, "$2");
  }
}

const projectRef = readFileSync(new URL("supabase/.temp/project-ref", root), "utf8").trim();
const url = env.SUPABASE_URL;

if (new URL(url).hostname !== `${projectRef}.supabase.co`) {
  throw new Error("Linked project and public URL differ");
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
  throw new Error("Could not read project API keys through the authenticated Supabase CLI");
}

const list = Array.isArray(keys) ? keys : (keys.api_keys ?? keys.rows);

const adminKey =
  list?.find((key) => key.name === "service_role")?.api_key ??
  list?.find((key) => key.type === "secret")?.api_key;

if (!adminKey) {
  throw new Error("Admin API key unavailable; nothing was created");
}

const options = { auth: { persistSession: false, autoRefreshToken: false } };
const admin = createClient(url, adminKey, options);
const publicKey = env.SUPABASE_PUBLISHABLE_KEY || env.SUPABASE_ANON_KEY;
const clients = [createClient(url, publicKey, options), createClient(url, publicKey, options)];
const ids = [];
let objectKey;
const checks = [];

function check(value, label) {
  if (!value) {
    throw new Error(`Verification failed: ${label}`);
  }

  checks.push(label);
}

function result(response, label) {
  if (response.error) {
    throw new Error(
      `API operation failed: ${label} (${response.error.code ?? response.error.status ?? "unknown"})`,
    );
  }

  return response.data;
}

let failure;

try {
  for (let i = 0; i < 2; i++) {
    const email = `morph-smoke-${randomUUID()}@example.com`;
    const password = randomBytes(30).toString("base64url");

    const { user } = result(
      await admin.auth.admin.createUser({ email, password, email_confirm: true }),
      "create disposable user",
    );

    ids.push(user.id);

    const login = result(
      await clients[i].auth.signInWithPassword({ email, password }),
      "password login",
    );

    check(login.user.id === user.id, `user ${i + 1}: password login`);

    check(
      result(await clients[i].auth.getUser(), "verify identity").user.id === user.id,
      `user ${i + 1}: server identity`,
    );

    result(
      await admin
        .from("user_apps")
        .insert({ user_id: user.id, active_runtime_version: "morph-sdk58-v2" }),
      "seed own row",
    );

    const snapshot = result(
      await admin
        .from("app_snapshots")
        .insert({
          user_id: user.id,
          base_shell_commit: "smoke-fixture",
          runtime_version: "morph-sdk58-v2",
          source_manifest_hash: "smoke-fixture",
          dependency_lock_hash: "smoke-fixture",
          status: "valid",
        })
        .select()
        .single(),
      "seed snapshot",
    );

    result(
      await admin.from("builds").insert({
        user_id: user.id,
        snapshot_id: snapshot.id,
        shell_commit: "smoke-fixture",
        runtime_version: "morph-sdk58-v2",
        dependency_lock_hash: "smoke-fixture",
        status: "queued",
      }),
      "seed build",
    );

    result(
      await admin.from("jobs").insert({ user_id: user.id, type: "build", status: "queued" }),
      "seed job",
    );
  }

  for (let i = 0; i < clients.length; i++) {
    for (const table of ["user_apps", "app_snapshots", "builds", "jobs"]) {
      const rows = result(await clients[i].from(table).select("user_id"), `read ${table}`);

      check(
        rows.length === 1 && rows[0].user_id === ids[i],
        `user ${i + 1}: ${table} owner isolation`,
      );
    }
  }

  check(
    Boolean(
      (await clients[0].from("jobs").insert({ user_id: ids[0], type: "agent", status: "queued" }))
        .error,
    ),
    "client job writes denied",
  );

  const anonymous = createClient(url, publicKey, options);

  check(
    Boolean((await anonymous.from("user_apps").select("*")).error),
    "anonymous database reads denied",
  );

  check(
    result(await admin.storage.getBucket("snapshot_blobs"), "get bucket").public === false,
    "snapshot bucket private",
  );

  objectKey = `snapshots/${ids[0]}/${randomUUID()}/src/App.tsx`;

  result(
    await admin.storage
      .from("snapshot_blobs")
      .upload(objectKey, new TextEncoder().encode("// disposable verification source"), {
        contentType: "text/plain",
      }),
    "upload fixture source",
  );

  check(
    Boolean((await clients[0].storage.from("snapshot_blobs").download(objectKey)).error),
    "authenticated source download denied",
  );

  check(
    Boolean((await anonymous.storage.from("snapshot_blobs").download(objectKey)).error),
    "anonymous source download denied",
  );

  check(
    Boolean(
      (
        await clients[0].storage
          .from("snapshot_blobs")
          .upload(`${objectKey}.denied`, new TextEncoder().encode("denied"))
      ).error,
    ),
    "client source upload denied",
  );

  const refreshed = result(await clients[0].auth.refreshSession(), "refresh session");
  check(Boolean(refreshed.session?.refresh_token), "session refresh");
  const refreshToken = refreshed.session.refresh_token;
  result(await clients[0].auth.signOut({ scope: "local" }), "signout");

  check(
    Boolean((await clients[0].auth.refreshSession({ refresh_token: refreshToken })).error),
    "signed-out refresh token revoked",
  );
} catch (error) {
  failure = error;
} finally {
  if (objectKey) {
    const { error } = await admin.storage
      .from("snapshot_blobs")
      .remove([objectKey, `${objectKey}.denied`]);

    if (error) {
      failure ??= new Error("Fixture storage cleanup failed");
    }
  }

  for (const id of ids) {
    const { error } = await admin.auth.admin.deleteUser(id);

    if (error) {
      failure ??= new Error("Fixture account cleanup failed");
    }
  }
}

if (failure) {
  console.error(failure.message);
  process.exitCode = 1;
} else {
  console.log(
    JSON.stringify({ projectRef, checks, fixturesRemoved: ids.length, emailsSent: 0 }, null, 2),
  );
}
