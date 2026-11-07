import test from "node:test";
import assert from "node:assert/strict";
import { chmod, link, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Workspace } from "../src/workspace.ts";
import { agentAuth, agentEnv } from "../src/auth.ts";
import { claudeOptions, TOOL_NAMES } from "../src/claude.ts";
import { AgentEditError } from "../src/failures.ts";
import { generateSnapshot, RepairableValidationError } from "../src/workflow.ts";
import { hash, inventory, readSnapshot } from "../src/snapshot.ts";
import { withTrace } from "../../build-worker/src/trace.ts";

const files = [
  { path: "package.json", bytes: Buffer.from("{}") },
  { path: "src/App.tsx", bytes: Buffer.from("export default function App() { return null; }") },
];

const contract = Buffer.from("export interface FeatureProps {}");

const parent = {
  snapshotId: "16c06b91-b746-42b2-9643-860699429b83",
  userId: "00000000-0000-4000-8000-000000000001",
  baseShellCommit: "1".repeat(40),
  runtimeVersion: "test",
  dependencyLockHash: hash("lock"),
  sourceManifestHash: hash(JSON.stringify(inventory(files))),
  files,
  lock: Buffer.from("lock"),
};

const localAuth = { mode: "subscription" as const, localOnly: true as const };

test("only user-app source is writable; contract and protected files are read-only", async () => {
  const ws = await Workspace.create(files, contract);

  try {
    assert.deepEqual(await ws.listDir(), ["package.json", "src"]);
    assert.equal(await ws.readFile("shell-api/index.d.ts"), contract.toString());

    for (const path of [
      "../escape.ts",
      "user-app/../escape.ts",
      "/tmp/escape",
      "user-app/src/../../escape.ts",
      "user-app/src/a\\b.ts",
      "user-app/src/.env",
    ]) {
      await assert.rejects(ws.readFile(path));
      await assert.rejects(ws.writeFile(path, "escape"));
    }

    for (const path of [
      "shell-api/index.d.ts",
      "user-app/package.json",
      "user-app/tsconfig.json",
      "user-app/src/x.d.ts",
    ]) {
      await assert.rejects(ws.writeFile(path, "escape"));
    }

    await ws.writeFile("user-app/src/nested/counter.ts", "export const n = 1;");
    assert.equal((await ws.collect()).length, 3);
    await assert.rejects(ws.readFile("core/shell/src/Shell.tsx"));
  } finally {
    await ws.dispose();
  }
});

test("file and directory symlinks, hardlinks and unexpected root entries are rejected", async () => {
  const outside = await mkdtemp(join(tmpdir(), "morph-sentinel-"));
  await writeFile(join(outside, "secret.ts"), "sentinel");
  const ws = await Workspace.create(files, contract);

  try {
    await symlink(outside, join(ws.root, "user-app/src/escape"));
    await assert.rejects(ws.readFile("user-app/src/escape/secret.ts"), /symlink/);
    await assert.rejects(ws.writeFile("user-app/src/escape/secret.ts", "attack"), /symlink/);
    await assert.rejects(ws.collect(), /symlink/);
    await rm(join(ws.root, "user-app/src/escape"));
    await symlink(join(outside, "secret.ts"), join(ws.root, "user-app/src/link.ts"));
    await assert.rejects(ws.readFile("user-app/src/link.ts"), /symlink/);
    await rm(join(ws.root, "user-app/src/link.ts"));
    await link(join(outside, "secret.ts"), join(ws.root, "user-app/src/link.ts"));
    await assert.rejects(ws.writeFile("user-app/src/link.ts", "attack"));
    await rm(join(ws.root, "user-app/src/link.ts"));
    assert.equal(await readFile(join(outside, "secret.ts"), "utf8"), "sentinel");
    await mkdir(join(ws.root, "core"));
    await assert.rejects(ws.collect(), /unexpected_workspace/);
  } finally {
    await ws.dispose();
    await rm(outside, { recursive: true, force: true });
  }
});

test("auth fails closed and subprocess env excludes controller secrets/provider overrides", () => {
  assert.throws(() => agentAuth({}, true));
  assert.throws(() => agentAuth({ AGENT_AUTH_MODE: "subscription" }, false));
  assert.throws(() => agentAuth({ AGENT_AUTH_MODE: "api_key" }, true));

  assert.deepEqual(
    agentAuth({ AGENT_AUTH_MODE: "subscription", ANTHROPIC_API_KEY: "ignored" }, true),
    localAuth,
  );

  const env = agentEnv(localAuth, {
    PATH: "/bin",
    HOME: "/home",
    USER: "local-user",
    EXPO_TOKEN: "secret",
    SUPABASE_SECRET_KEY: "secret",
    NODE_OPTIONS: "evil",
    ANTHROPIC_BASE_URL: "evil",
    ANTHROPIC_API_KEY: "ignored",
  });

  assert.equal(env.HOME, "/home");
  assert.equal(env.USER, "local-user"); // macOS CLI keychain account lookup needs USER.

  for (const key of [
    "EXPO_TOKEN",
    "SUPABASE_SECRET_KEY",
    "NODE_OPTIONS",
    "ANTHROPIC_BASE_URL",
    "ANTHROPIC_API_KEY",
  ]) {
    assert.equal(env[key], undefined);
  }

  assert.equal(
    agentEnv(agentAuth({ AGENT_AUTH_MODE: "api_key", ANTHROPIC_API_KEY: "test" }, false))
      .ANTHROPIC_API_KEY,
    "test",
  );
});

test("SDK exposes only scoped MCP tools, no settings, sessions or permission bypass", async () => {
  const ws = await Workspace.create(files, contract);

  try {
    const options = claudeOptions(ws, localAuth, "sonnet");
    assert.deepEqual(options.tools, []);
    assert.deepEqual(options.allowedTools, TOOL_NAMES);
    assert.deepEqual(options.settingSources, []);
    assert.equal(options.persistSession, false);
    assert.equal(options.permissionMode, "dontAsk");
    const hook = options.hooks!.PreToolUse![0]!.hooks[0]!;
    const records: Record<string, unknown>[] = [];

    const result = await withTrace(
      {},
      () =>
        hook(
          {
            hook_event_name: "PreToolUse",
            tool_name: "Bash",
            tool_input: { command: "SECRET_COMMAND" },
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

    assert.equal(
      (result as { hookSpecificOutput: { permissionDecision: string } }).hookSpecificOutput
        .permissionDecision,
      "deny",
    );

    assert.equal(records[0]!.event, "tool_permission");
    assert.equal(records[0]!.outcome, "deny");
    assert.doesNotMatch(JSON.stringify(records), /SECRET_COMMAND/);
  } finally {
    await ws.dispose();
  }
});

test("self-repair escalates after two failures and seals a complete child only after runner success", async () => {
  const out = await mkdtemp(join(tmpdir(), "morph-output-"));
  const models: string[] = [];
  let checks = 0;

  try {
    const child = await generateSnapshot({
      parent,
      contract,
      request: "add counter",
      outputRoot: out,
      edit: async (ws, model) => {
        models.push(model);

        await ws.writeFile(
          "user-app/src/App.tsx",
          models.length === 1 ? 'import "node:fs";' : "export default function App() { return 1; }",
        );
      },
      validate: async () => {
        if (++checks === 1) {
          throw new RepairableValidationError("typecheck failed");
        }

        return { exported: true };
      },
    });

    assert.deepEqual(models, ["sonnet", "sonnet", "opus"]);

    assert.deepEqual(
      child.attempts.map(({ stage, failure }) => ({ stage, failure })),
      [
        { stage: "static", failure: "policy" },
        { stage: "runner", failure: "compile" },
        { stage: "complete", failure: undefined },
      ],
    );

    const stored = await readSnapshot(child.root, child.manifestHash);
    assert.equal(stored.manifest.parentSnapshotId, parent.snapshotId);
    assert.equal(stored.manifest.baseShellCommit, parent.baseShellCommit);
    assert.equal(stored.manifest.dependencyLockHash, parent.dependencyLockHash);
    assert.equal(stored.files.length, files.length);
    assert.notEqual(stored.manifest.sourceManifestHash, parent.sourceManifestHash);
    await chmod(join(child.root, "source/src/App.tsx"), 0o600);
    await writeFile(join(child.root, "source/src/App.tsx"), "tamper");
    await assert.rejects(readSnapshot(child.root, child.manifestHash), /tampered/);

    // Read-only artifacts are a guardrail, integrity hashes are the authority.
    for (const path of [child.root, join(child.root, "source"), join(child.root, "source/src")]) {
      await chmod(path, 0o700);
    }
  } finally {
    await rm(out, { recursive: true, force: true });
  }
});

test("exhausted repairs and operational validator failures never produce a valid artifact", async () => {
  const out = await mkdtemp(join(tmpdir(), "morph-output-"));
  let calls = 0;

  try {
    await assert.rejects(
      generateSnapshot({
        parent,
        contract,
        request: "x",
        outputRoot: out,
        edit: async () => {
          calls++;
        },
        validate: async () => {
          throw new RepairableValidationError("fail");
        },
      }),
      /repair_exhausted/,
    );

    assert.equal(calls, 3);
    calls = 0;
    const records: Record<string, unknown>[] = [];

    await assert.rejects(
      withTrace(
        {},
        () =>
          generateSnapshot({
            parent,
            contract,
            request: "x",
            outputRoot: out,
            edit: async () => {
              calls++;
            },
            validate: async () => {
              throw new Error("command_failed:docker:1");
            },
          }),
        (record) => records.push(record),
      ),
      /command_failed:docker:1/,
    );

    assert.equal(calls, 1);

    assert.equal(
      records.find((record) => record.event === "agent_attempt_started")!.model,
      "sonnet",
    );

    assert.deepEqual(
      records.find((record) => record.event === "stage_failed" && record.stage === "validation")!
        .errors,
      ["command_failed:docker:1"],
    );
  } finally {
    await rm(out, { recursive: true, force: true });
  }
});

test("edit failures are traced with their class and rethrown unchanged", async () => {
  const out = await mkdtemp(join(tmpdir(), "morph-output-"));
  const records: Record<string, unknown>[] = [];

  const failure = new AgentEditError(
    "rate_limit",
    "agent_rate_limit_failed:error_during_execution",
  );

  try {
    await assert.rejects(
      withTrace(
        {},
        () =>
          generateSnapshot({
            parent,
            contract,
            request: "x",
            outputRoot: out,
            edit: async () => {
              throw failure;
            },
            validate: async () => ({}),
          }),
        (record) => records.push(record),
      ),
      (error) => error === failure,
    );

    const traced = records.find((record) => record.event === "agent_edit_failed");
    assert.equal(traced?.failure, "transient");
    assert.equal(traced?.model, "sonnet");
  } finally {
    await rm(out, { recursive: true, force: true });
  }
});
