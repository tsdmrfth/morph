import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { hash, inventory } from "../src/snapshot.ts";
import { storeChild, loadSnapshot, type Manifest } from "../../build-worker/src/snapshots.ts";
import { MemoryService } from "./memory-service.ts";

export function fixture() {
  const service = new MemoryService();
  const userId = randomUUID();
  const snapshotId = randomUUID();
  service.owner = userId;

  const files = [
    { path: "package.json", bytes: Buffer.from("{}") },
    { path: "src/App.tsx", bytes: Buffer.from("export default function App() { return null; }") },
  ];

  const lock = Buffer.from("fixture-lock");
  const sourceFiles = inventory(files);

  const manifest: Manifest = {
    schemaVersion: 1,
    userId,
    snapshotId,
    baseShellCommit: "a".repeat(40),
    runtimeVersion: "v2",
    sourceFiles,
    sourceManifestHash: hash(JSON.stringify(sourceFiles)),
    dependencyLockHash: hash(lock),
  };

  service.rows.set("app_snapshots", [
    {
      id: snapshotId,
      user_id: userId,
      parent_snapshot_id: null,
      snapshot_manifest_hash: null,
      base_shell_commit: manifest.baseShellCommit,
      runtime_version: "v2",
      source_manifest_hash: manifest.sourceManifestHash,
      dependency_lock_hash: manifest.dependencyLockHash,
      status: "valid",
    },
  ]);

  const base = `snapshots/${userId}/${snapshotId}`;
  service.objects.set(`${base}/manifest.json`, Buffer.from(JSON.stringify(manifest)));
  service.objects.set(`${base}/pnpm-lock.yaml`, lock);

  for (const file of files) {
    service.objects.set(`${base}/source/${file.path}`, file.bytes);
  }

  return { service, files, lock, manifest };
}

test("create-only child preserves parent; exact retry succeeds; tampered hosted manifest fails", async () => {
  const f = fixture();

  const manifest = {
    ...f.manifest,
    snapshotId: randomUUID(),
    parentSnapshotId: f.manifest.snapshotId,
    requestSummary: "counter",
  };

  const input = { ...f, manifest, validation: { passed: true } };
  const stored = await storeChild(f.service.client, input);
  assert.equal(stored.row.parent_snapshot_id, f.manifest.snapshotId);
  await storeChild(f.service.client, input);
  assert.equal(f.service.rows.get("app_snapshots")!.length, 2);
  const key = `snapshots/${manifest.userId}/${manifest.snapshotId}/manifest.json`;

  f.service.objects.set(
    key,
    Buffer.from(JSON.stringify({ ...manifest, requestSummary: "tampered" })),
  );

  await assert.rejects(
    loadSnapshot(f.service.client, manifest.snapshotId, manifest.userId),
    /snapshot_manifest_hash_mismatch/,
  );
});

test("partial upload and readback failure leave no valid DB row; retry never overwrites conflicts", async () => {
  const f = fixture();

  const manifest = {
    ...f.manifest,
    snapshotId: randomUUID(),
    parentSnapshotId: f.manifest.snapshotId,
    requestSummary: "counter",
  };

  const input = { ...f, manifest, validation: { passed: true } };
  f.service.failAt = 2;
  await assert.rejects(storeChild(f.service.client, input));
  assert.equal(f.service.rows.get("app_snapshots")!.length, 1);

  assert.equal(
    [...f.service.objects.keys()].filter((key) => key.includes(manifest.snapshotId)).length,
    1,
  );

  f.service.failAt = Infinity;
  await storeChild(f.service.client, input);
  assert.equal(f.service.rows.get("app_snapshots")!.length, 2);

  f.service.objects.set(
    `snapshots/${manifest.userId}/${manifest.snapshotId}/source/package.json`,
    Buffer.from("conflict"),
  );

  await assert.rejects(storeChild(f.service.client, input), /storage_conflict/);

  assert.equal(
    f.service.objects
      .get(`snapshots/${manifest.userId}/${manifest.snapshotId}/source/package.json`)!
      .toString(),
    "conflict",
  );
});

test("wrong parent identity, source bytes and readback corruption cannot insert a child", async () => {
  for (const mode of ["parent", "bytes", "readback"]) {
    const f = fixture();

    const manifest = {
      ...f.manifest,
      snapshotId: randomUUID(),
      parentSnapshotId: f.manifest.snapshotId,
      requestSummary: "counter",
    };

    if (mode === "parent") {
      manifest.runtimeVersion = "wrong";
    }

    if (mode === "bytes") {
      f.files[1]!.bytes = Buffer.from("wrong");
    }

    if (mode === "readback") {
      f.service.readCorrupt = `snapshots/${manifest.userId}/${manifest.snapshotId}/source/package.json`;
    }

    await assert.rejects(storeChild(f.service.client, { ...f, manifest, validation: {} }));
    assert.equal(f.service.rows.get("app_snapshots")!.length, 1);
  }
});

test("ambiguous DB insert response recovers only the exact fully readback-verified snapshot", async () => {
  const f = fixture();

  const manifest = {
    ...f.manifest,
    snapshotId: randomUUID(),
    parentSnapshotId: f.manifest.snapshotId,
    requestSummary: "counter",
  };

  f.service.insertErrorAfterWrite = true;
  const stored = await storeChild(f.service.client, { ...f, manifest, validation: {} });
  assert.equal(stored.row.id, manifest.snapshotId);
  assert.equal(f.service.rows.get("app_snapshots")!.length, 2);
});
