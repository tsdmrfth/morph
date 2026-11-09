import { randomUUID } from "node:crypto";
import { hash, inventory } from "../src/snapshot.ts";
import type { Manifest } from "../../build-worker/src/snapshots.ts";
import { MemoryService } from "./memory-service.ts";

export function fixture(runtimeManifestHash: string | null = null) {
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
    runtimeManifestHash,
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
      runtime_manifest_hash: runtimeManifestHash,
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
