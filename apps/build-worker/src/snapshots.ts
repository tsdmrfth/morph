import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { assert, result, sha256, uuid, type Client } from "./common.ts";

export interface SourceFile { path: string; sha256: string }
export interface Inventory {
  schemaVersion: number; kind: string; shellCommit: string; runtimeVersion: string;
  dependencyLockHash: string; sourceManifestHash: string; sourceFiles: SourceFile[];
  shellFiles: SourceFile[];
}
export interface Manifest {
  schemaVersion: 1; snapshotId: string; userId: string; baseShellCommit: string;
  runtimeVersion: string; dependencyLockHash: string; sourceManifestHash: string;
  sourceFiles: SourceFile[];
}
export const gitBlob = (repo: string, commit: string, path: string) =>
  execFileSync("git", ["-c", `safe.directory=${repo}`, "show", `${commit}:${path}`], { cwd: repo, maxBuffer: 16 * 1024 * 1024 });

export function validateFiles(files: SourceFile[]) {
  assert(Array.isArray(files) && files.length > 0 && files.length <= 1000, "invalid_manifest_files");
  let previous = "";
  for (const file of files) {
    assert(typeof file.path === "string" && /^[a-zA-Z0-9_@+./-]+$/.test(file.path), "invalid_source_path");
    const parts = file.path.split("/");
    assert(parts.every(part => part && part !== "." && part !== ".."
      && !part.startsWith(".") && !["node_modules", "android", "ios"].includes(part)), "invalid_source_path");
    assert(file.path > previous && /^[a-f0-9]{64}$/.test(file.sha256), "invalid_manifest_order_or_hash");
    previous = file.path;
  }
  assert(files.some(file => file.path === "src/App.tsx") && files.some(file => file.path === "package.json"), "missing_snapshot_entry");
}

function prefix(userId: string, snapshotId: string) { return `snapshots/${uuid(userId)}/${uuid(snapshotId)}`; }
async function download(client: Client, key: string): Promise<Buffer> {
  const blob = result(await client.storage.from("snapshot_blobs").download(key));
  assert(blob && blob.size <= 16 * 1024 * 1024, "snapshot_blob_limit");
  return Buffer.from(await blob.arrayBuffer());
}

// Storage writes are create-only. The DB row becomes visible only after readback.
// On partial failure no valid snapshot is inserted; orphan objects are left for GC.
export async function storeS0(client: Client, repo: string, inventory: Inventory, userId: string) {
  uuid(userId);
  assert(inventory.schemaVersion === 1 && inventory.kind === "morph-s0-source-inventory"
    && /^[a-f0-9]{40}$/.test(inventory.shellCommit), "invalid_s0_inventory");
  validateFiles(inventory.sourceFiles);
  assert(sha256(JSON.stringify(inventory.sourceFiles)) === inventory.sourceManifestHash, "manifest_hash_mismatch");
  const files = inventory.sourceFiles.map(file => {
    const bytes = gitBlob(repo, inventory.shellCommit, `core/user-app/${file.path}`);
    assert(sha256(bytes) === file.sha256, "source_hash_mismatch");
    return { ...file, bytes };
  });
  const lock = gitBlob(repo, inventory.shellCommit, "pnpm-lock.yaml");
  assert(sha256(lock) === inventory.dependencyLockHash, "lock_hash_mismatch");
  for (const file of inventory.shellFiles) {
    assert(sha256(gitBlob(repo, inventory.shellCommit, file.path)) === file.sha256, "shell_hash_mismatch");
  }
  const existing = result(await client.from("app_snapshots").select("*").eq("user_id", userId)
    .eq("base_shell_commit", inventory.shellCommit).eq("runtime_version", inventory.runtimeVersion)
    .eq("source_manifest_hash", inventory.sourceManifestHash).eq("dependency_lock_hash", inventory.dependencyLockHash).maybeSingle());
  if (existing) {
    await loadSnapshot(client, existing.id, existing.user_id);
    return existing;
  }
  const snapshotId = randomUUID();
  const base = prefix(userId, snapshotId);
  const manifest: Manifest = {
    schemaVersion: 1, snapshotId, userId, baseShellCommit: inventory.shellCommit,
    runtimeVersion: inventory.runtimeVersion, dependencyLockHash: inventory.dependencyLockHash,
    sourceManifestHash: inventory.sourceManifestHash, sourceFiles: inventory.sourceFiles,
  };
  const objects = [
    ...files.map(file => ({ key: `source/${file.path}`, bytes: file.bytes })),
    { key: "pnpm-lock.yaml", bytes: lock },
    { key: "manifest.json", bytes: Buffer.from(JSON.stringify(manifest)) },
  ];
  for (const object of objects) {
    result(await client.storage.from("snapshot_blobs").upload(`${base}/${object.key}`, object.bytes,
      { upsert: false, contentType: "application/octet-stream" }));
    assert(sha256(await download(client, `${base}/${object.key}`)) === sha256(object.bytes), "storage_readback_mismatch");
  }
  const stored = result(await client.from("app_snapshots").insert({
    id: snapshotId, user_id: userId, base_shell_commit: inventory.shellCommit,
    runtime_version: inventory.runtimeVersion, source_manifest_hash: inventory.sourceManifestHash,
    dependency_lock_hash: inventory.dependencyLockHash, status: "valid", request_summary: "S0 immutable Git seed",
  }).select().single());
  assert(stored, "snapshot_insert_missing");
  return stored;
}

export async function loadSnapshot(client: Client, snapshotId: string, userId: string) {
  const row = result(await client.from("app_snapshots").select("*").eq("id", uuid(snapshotId))
    .eq("user_id", uuid(userId)).eq("status", "valid").single());
  assert(row, "snapshot_missing");
  const base = prefix(userId, snapshotId);
  const manifest = JSON.parse((await download(client, `${base}/manifest.json`)).toString()) as Manifest;
  assert(manifest.schemaVersion === 1 && manifest.snapshotId === snapshotId && manifest.userId === userId
    && manifest.baseShellCommit === row.base_shell_commit && manifest.runtimeVersion === row.runtime_version
    && manifest.dependencyLockHash === row.dependency_lock_hash
    && manifest.sourceManifestHash === row.source_manifest_hash, "snapshot_metadata_mismatch");
  validateFiles(manifest.sourceFiles);
  assert(sha256(JSON.stringify(manifest.sourceFiles)) === row.source_manifest_hash, "manifest_hash_mismatch");
  const lock = await download(client, `${base}/pnpm-lock.yaml`);
  assert(sha256(lock) === row.dependency_lock_hash, "lock_hash_mismatch");
  const files = [];
  let total = lock.length;
  for (const file of manifest.sourceFiles) {
    const bytes = await download(client, `${base}/source/${file.path}`);
    total += bytes.length;
    assert(total <= 32 * 1024 * 1024 && sha256(bytes) === file.sha256, "snapshot_integrity_or_size");
    files.push({ ...file, bytes });
  }
  return { row, manifest, lock, files };
}
export async function writeSources(destination: string, files: { path: string; bytes: Buffer }[]) {
  for (const file of files) {
    const target = join(destination, file.path);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, file.bytes, { flag: "wx" });
  }
}
