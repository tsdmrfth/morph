import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { storeChild, loadSnapshot } from "../../build-worker/src/snapshots.ts";
import { fixture } from "./storage-fixture.ts";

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
