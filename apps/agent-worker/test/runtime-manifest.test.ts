import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmod, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { manifestHash, type RuntimeManifest } from "@morph/validation";
import { storeChild, manifestOfCommit } from "../../build-worker/src/snapshots.ts";
import { prepareS0 } from "../../../scripts/prepare-s0.mjs";
import { generateSnapshot, RepairableValidationError } from "../src/workflow.ts";
import {
  hash,
  inventory,
  readSnapshot,
  verifyParent,
  type ParentSnapshot,
} from "../src/snapshot.ts";
import { fixture } from "./storage-fixture.ts";

const repo = fileURLToPath(new URL("../../../", import.meta.url));

const files = [
  { path: "package.json", bytes: Buffer.from("{}") },
  { path: "src/App.tsx", bytes: Buffer.from("export default function App() { return null; }") },
];

const lock = Buffer.from("lock");

const manifest = (change: Partial<RuntimeManifest> = {}): RuntimeManifest => ({
  schemaVersion: 1,
  baseShellCommit: "1".repeat(40),
  runtimeVersion: "test",
  dependencyLockHash: hash(lock),
  platforms: ["ios", "android"],
  dependencies: { react: "19.3.0", "react-native": "0.88.1", "expo-camera": "17.0.8" },
  nativeModules: ["expo-camera"],
  permissions: { ios: ["NSCameraUsageDescription"], android: ["android.permission.CAMERA"] },
  allowedImports: ["react", "react-native", "react/jsx-runtime", "expo-camera"],
  typeOnlyImports: [],
  ...change,
});

const parentOf = (
  runtimeManifest: RuntimeManifest | null,
  recorded?: string | null,
): ParentSnapshot => ({
  snapshotId: "16c06b91-b746-42b2-9643-860699429b83",
  userId: "00000000-0000-4000-8000-000000000001",
  baseShellCommit: "1".repeat(40),
  runtimeVersion: "test",
  dependencyLockHash: hash(lock),
  sourceManifestHash: hash(JSON.stringify(inventory(files))),
  files,
  lock,
  runtimeManifestHash:
    recorded === undefined ? (runtimeManifest ? manifestHash(runtimeManifest) : null) : recorded,
  runtimeManifest,
});

test("verifyParent: a legacy parent has neither hash nor manifest; a modern one needs both and they must agree", () => {
  assert.doesNotThrow(() => verifyParent(parentOf(null)));
  assert.doesNotThrow(() => verifyParent(parentOf(manifest())));

  // A hash without a manifest, or a manifest without a hash, is never trusted.
  assert.throws(() => verifyParent(parentOf(null, "a".repeat(64))), /parent_manifest_mismatch/);

  assert.throws(
    () => verifyParent({ ...parentOf(manifest()), runtimeManifestHash: null }),
    /parent_manifest_mismatch/,
  );

  // A manifest that hashes to something else, or that belongs to another commit, runtime or lock.
  assert.throws(
    () => verifyParent(parentOf(manifest(), "b".repeat(64))),
    /parent_manifest_mismatch/,
  );

  assert.throws(() => verifyParent(parentOf(manifest(), "not a hash")), /parent_manifest_mismatch/);

  for (const change of [
    { baseShellCommit: "2".repeat(40) },
    { runtimeVersion: "other" },
    { dependencyLockHash: "c".repeat(64) },
  ]) {
    const other = manifest(change);
    assert.throws(() => verifyParent(parentOf(other)), /parent_manifest_mismatch/);
  }
});

test("the manifest hash survives sealing, and a native import is allowed only with a manifest that lists it", async () => {
  const out = await mkdtemp(join(tmpdir(), "morph-output-"));

  const camera =
    'import { CameraView } from "expo-camera";\nexport default function App() { return CameraView; }';

  const run = (parent: ParentSnapshot) =>
    generateSnapshot({
      parent,
      contract: Buffer.from("export interface FeatureProps {}"),
      request: "add camera",
      outputRoot: out,
      edit: async (ws) => {
        await ws.writeFile("user-app/src/App.tsx", camera);
      },
      validate: async () => ({ exported: true }),
      maxAttempts: 1,
    });

  try {
    const modern = manifest();
    const sealed = await run(parentOf(modern));
    const stored = await readSnapshot(sealed.root, sealed.manifestHash);
    assert.equal(stored.manifest.runtimeManifestHash, manifestHash(modern));

    // The legacy parent keeps the legacy policy: the same edit is refused.
    await assert.rejects(run(parentOf(null)));

    for (const path of [
      sealed.root,
      join(sealed.root, "source"),
      join(sealed.root, "source/src"),
    ]) {
      await chmod(path, 0o700);
    }
  } finally {
    await rm(out, { recursive: true, force: true });
  }
});

test("storeChild records the parent's runtime manifest hash and refuses any other", async () => {
  const recorded = "d".repeat(64);
  const f = fixture(recorded);

  const child = {
    ...f.manifest,
    snapshotId: randomUUID(),
    parentSnapshotId: f.manifest.snapshotId,
    requestSummary: "counter",
  };

  const stored = await storeChild(f.service.client, { ...f, manifest: child, validation: {} });
  assert.equal(stored.row.runtime_manifest_hash, recorded);

  for (const runtimeManifestHash of ["e".repeat(64), null]) {
    const forged = { ...child, snapshotId: randomUUID(), runtimeManifestHash };

    await assert.rejects(
      storeChild(f.service.client, { ...f, manifest: forged, validation: {} }),
      /child_parent_mismatch/,
    );
  }

  // A legacy parent stays legacy: a child cannot claim a manifest its parent never had.
  const legacy = fixture(null);

  const claim = {
    ...legacy.manifest,
    snapshotId: randomUUID(),
    parentSnapshotId: legacy.manifest.snapshotId,
    requestSummary: "counter",
    runtimeManifestHash: recorded,
  };

  await assert.rejects(
    storeChild(legacy.service.client, { ...legacy, manifest: claim, validation: {} }),
    /child_parent_mismatch/,
  );
});

test("the S0 inventory and the worker derive the same manifest from the same commit", () => {
  const commit = execFileSync("git", ["rev-parse", "HEAD"], { cwd: repo }).toString().trim();
  const inventoryOf = prepareS0(commit, repo);
  const derived = manifestOfCommit(repo, commit);

  assert.equal(inventoryOf.runtimeManifestHash, manifestHash(derived));
  assert.deepEqual(inventoryOf.runtimeManifest, derived);
  assert.equal(derived.baseShellCommit, commit);
});

test("the pack is readable and listable inside the workspace but cannot be written or escaped", async () => {
  const { buildCapabilityPack } = await import("@morph/validation");
  const { readFileSync } = await import("node:fs");
  const { Workspace } = await import("../src/workspace.ts");
  const { codeSystemPrompt } = await import("../src/profiles.ts");

  const camera = manifest();
  const pack = buildCapabilityPack(camera, (path) => readFileSync(join(repo, path)));
  // buildCapabilityPack ties the pack to the manifest it was given; the shell's own manifest is the real pairing.
  const workspace = await Workspace.create(files, Buffer.from("contract"), pack);

  try {
    assert.deepEqual(await workspace.listDir("shell-api/pack"), [
      "NOTES.md",
      "examples",
      "pack.json",
      "runtime.json",
      "types",
    ]);

    assert.ok((await workspace.listDir("shell-api/pack/examples")).includes("counter.tsx"));
    assert.match(await workspace.readFile("shell-api/pack/NOTES.md"), /read-only/);

    assert.equal(
      JSON.parse(await workspace.readFile("shell-api/pack/runtime.json")).runtimeVersion,
      "test",
    );

    await assert.rejects(workspace.readFile("shell-api/pack/missing.md"));
    await assert.rejects(workspace.listDir("shell-api/pack/missing"));
    await assert.rejects(workspace.writeFile("shell-api/pack/NOTES.md", "x"), /protected_file/);
    await assert.rejects(workspace.writeFile("user-app/src/../../shell-api/pack/x.md", "x"));

    // The source listing the controller collects never includes the pack.
    assert.deepEqual(
      (await workspace.collect()).map((file) => file.path),
      ["package.json", "src/App.tsx"],
    );
  } finally {
    await workspace.dispose();
  }

  // Without a pack the paths do not exist, and the prompt only mentions the pack for a manifest parent.
  const bare = await Workspace.create(files, Buffer.from("contract"));

  try {
    await assert.rejects(bare.listDir("shell-api/pack"));
  } finally {
    await bare.dispose();
  }

  assert.match(codeSystemPrompt(camera, true), /shell-api\/pack\//);
  assert.doesNotMatch(codeSystemPrompt(camera), /shell-api\/pack\//);
  assert.doesNotMatch(codeSystemPrompt(null), /shell-api\/pack\//);
});

test("a pack for another runtime, or without a manifest, stops the run before any session", async () => {
  const { buildCapabilityPack } = await import("@morph/validation");
  const { readFileSync } = await import("node:fs");
  const out = await mkdtemp(join(tmpdir(), "morph-output-"));
  const pack = buildCapabilityPack(manifest(), (path) => readFileSync(join(repo, path)));

  const run = (parent: ParentSnapshot, withPack = pack) =>
    generateSnapshot({
      parent,
      pack: withPack,
      stages: { capabilityPack: true },
      contract: Buffer.from("contract"),
      request: "x",
      outputRoot: out,
      edit: async () => {
        throw new Error("must not start");
      },
      validate: async () => ({}),
    });

  try {
    await assert.rejects(run(parentOf(null)), /agent_pack_without_manifest/);

    await assert.rejects(
      run(parentOf(manifest({ runtimeVersion: "test" })), {
        ...pack,
        manifestHash: "0".repeat(64),
      }),
      /capability_pack:manifest_mismatch/,
    );
  } finally {
    await rm(out, { recursive: true, force: true });
  }
});

test("the pack flag only decides what the agent is shown; the manifest policy holds either way", async () => {
  const { buildCapabilityPack } = await import("@morph/validation");
  const { readFileSync } = await import("node:fs");
  const out = await mkdtemp(join(tmpdir(), "morph-output-"));
  const modern = manifest();
  const pack = buildCapabilityPack(modern, (path) => readFileSync(join(repo, path)));
  const prompts: string[] = [];
  const reads: string[] = [];

  const camera =
    'import { CameraView } from "expo-camera";\nexport default function App() { return CameraView; }';

  const maps =
    'import MapView from "react-native-maps";\nexport default function App() { return MapView; }';

  const sealed: string[] = [];

  const run = async (
    parent: ParentSnapshot,
    source: string,
    stages?: { capabilityPack: boolean },
  ) => {
    const result = await generateSnapshot({
      parent,
      pack,
      stages,
      contract: Buffer.from("contract"),
      request: "x",
      outputRoot: out,
      maxAttempts: 1,
      edit: async (workspace, _model, _prompt, _report, session) => {
        prompts.push(session?.profile.systemPrompt ?? "");
        reads.push(await workspace.readFile("shell-api/pack/NOTES.md").catch(() => "none"));
        await workspace.writeFile("user-app/src/App.tsx", source);
      },
      validate: async () => ({ exported: true }),
    });

    sealed.push(result.root);

    return result;
  };

  try {
    // Off: not shown (no mention, not readable), yet a listed native import is still allowed and an unlisted one refused.
    await run(parentOf(modern), camera);
    assert.doesNotMatch(prompts.at(-1)!, /shell-api\/pack\//);
    assert.equal(reads.at(-1), "none");
    await assert.rejects(run(parentOf(modern), maps));
    await assert.rejects(run(parentOf(null), camera));

    // On: shown, and the policy is exactly the same.
    await run(parentOf(modern), camera, { capabilityPack: true });
    assert.match(prompts.at(-1)!, /shell-api\/pack\//);
    assert.match(reads.at(-1)!, /read-only/);
    await assert.rejects(run(parentOf(modern), maps, { capabilityPack: true }));
  } finally {
    for (const root of sealed) {
      for (const path of [root, join(root, "source"), join(root, "source/src")]) {
        await chmod(path, 0o700);
      }
    }

    await rm(out, { recursive: true, force: true });
  }
});

test("the Ponytail flag puts the pinned skill in every session of the run, repairs included, and leaves it out otherwise", async () => {
  const out = await mkdtemp(join(tmpdir(), "morph-output-"));
  const modern = manifest();
  const sealed: string[] = [];
  let prompts: string[] = [];

  const run = async (stages?: { ponytail: boolean }) => {
    prompts = [];
    let validations = 0;

    const result = await generateSnapshot({
      parent: parentOf(modern),
      stages,
      contract: Buffer.from("contract"),
      request: "x",
      outputRoot: out,
      maxAttempts: 2,
      edit: async (workspace, _model, _prompt, _report, session) => {
        prompts.push(session?.profile.systemPrompt ?? "");

        await workspace.writeFile(
          "user-app/src/App.tsx",
          "export default function App() { return null; }",
        );
      },
      validate: async () => {
        validations++;

        if (validations === 1) {
          throw new RepairableValidationError("typecheck_failed");
        }

        return { exported: true };
      },
    });

    sealed.push(result.root);

    return result;
  };

  try {
    await run();
    assert.equal(prompts.length, 2);
    assert.ok(prompts.every((prompt) => !prompt.includes("Ponytail")));

    const on = await run({ ponytail: true });

    assert.equal(prompts.length, 2, "the first attempt failed validation and a repair ran");
    assert.ok(prompts.every((prompt) => prompt.includes("# Ponytail")));
    assert.equal(prompts[0], prompts[1], "the repair session got the same text");
    assert.equal(on.run.ponytail?.commit, "96608e078b2d5ea607c5c3b8b5a54d1c1fba6846");
  } finally {
    for (const root of sealed) {
      for (const path of [root, join(root, "source"), join(root, "source/src")]) {
        await chmod(path, 0o700);
      }
    }

    await rm(out, { recursive: true, force: true });
  }
});
