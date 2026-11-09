import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { deriveManifest, manifestHash as runtimeManifestHashOf } from "@morph/validation";
import { assert, result, sha256, uuid, type Client } from "./common.ts";

export interface SourceFile {
  path: string;
  sha256: string;
}

export interface Inventory {
  schemaVersion: number;
  kind: string;
  shellCommit: string;
  runtimeVersion: string;
  dependencyLockHash: string;
  /** Hash of the runtime manifest derived from the shell commit. Absent only for a legacy inventory. */
  runtimeManifestHash?: string | null;
  sourceManifestHash: string;
  sourceFiles: SourceFile[];
  shellFiles: SourceFile[];
}

export interface Manifest {
  schemaVersion: 1;
  snapshotId: string;
  userId: string;
  baseShellCommit: string;
  runtimeVersion: string;
  dependencyLockHash: string;
  /** Null or absent for a legacy snapshot, which keeps the legacy import policy. */
  runtimeManifestHash?: string | null;
  sourceManifestHash: string;
  sourceFiles: SourceFile[];
  parentSnapshotId?: string;
  requestSummary?: string;
}

export const gitBlob = (repo: string, commit: string, path: string) =>
  execFileSync("git", ["-c", `safe.directory=${repo}`, "show", `${commit}:${path}`], {
    cwd: repo,
    maxBuffer: 16 * 1024 * 1024,
  });

/** The runtime manifest of a shell commit, derived from committed files only. */
export const manifestOfCommit = (repo: string, commit: string) =>
  deriveManifest(commit, (path) => gitBlob(repo, commit, path));

export function validateFiles(files: SourceFile[]) {
  assert(
    Array.isArray(files) && files.length > 0 && files.length <= 1000,
    "invalid_manifest_files",
  );

  let previous = "";

  for (const file of files) {
    assert(
      typeof file.path === "string" && /^[a-zA-Z0-9_@+./-]+$/.test(file.path),
      "invalid_source_path",
    );

    const parts = file.path.split("/");

    assert(
      parts.every(
        (part) =>
          part &&
          part !== "." &&
          part !== ".." &&
          !part.startsWith(".") &&
          !["node_modules", "android", "ios"].includes(part),
      ),
      "invalid_source_path",
    );

    assert(
      file.path > previous && /^[a-f0-9]{64}$/.test(file.sha256),
      "invalid_manifest_order_or_hash",
    );

    previous = file.path;
  }

  assert(
    files.some((file) => file.path === "src/App.tsx") &&
      files.some((file) => file.path === "package.json"),
    "missing_snapshot_entry",
  );
}

function prefix(userId: string, snapshotId: string) {
  return `snapshots/${uuid(userId)}/${uuid(snapshotId)}`;
}

async function download(client: Client, key: string): Promise<Buffer> {
  const blob = result(await client.storage.from("snapshot_blobs").download(key));
  assert(blob && blob.size <= 16 * 1024 * 1024, "snapshot_blob_limit");

  return Buffer.from(await blob.arrayBuffer());
}

// Storage writes are create-only. The DB row becomes visible only after readback.
// On partial failure no valid snapshot is inserted; orphan objects are left for GC.
export async function storeS0(client: Client, repo: string, inventory: Inventory, userId: string) {
  uuid(userId);

  assert(
    inventory.schemaVersion === 1 &&
      inventory.kind === "morph-s0-source-inventory" &&
      /^[a-f0-9]{40}$/.test(inventory.shellCommit),
    "invalid_s0_inventory",
  );

  validateFiles(inventory.sourceFiles);

  assert(
    sha256(JSON.stringify(inventory.sourceFiles)) === inventory.sourceManifestHash,
    "manifest_hash_mismatch",
  );

  const files = inventory.sourceFiles.map((file) => {
    const bytes = gitBlob(repo, inventory.shellCommit, `core/user-app/${file.path}`);
    assert(sha256(bytes) === file.sha256, "source_hash_mismatch");

    return { ...file, bytes };
  });

  const lock = gitBlob(repo, inventory.shellCommit, "pnpm-lock.yaml");
  assert(sha256(lock) === inventory.dependencyLockHash, "lock_hash_mismatch");

  for (const file of inventory.shellFiles) {
    assert(
      sha256(gitBlob(repo, inventory.shellCommit, file.path)) === file.sha256,
      "shell_hash_mismatch",
    );
  }

  // The inventory only claims a manifest hash; the repo decides. A forged or stale value stops here.
  const runtimeManifestHash = inventory.runtimeManifestHash ?? null;

  if (runtimeManifestHash !== null) {
    const manifest = manifestOfCommit(repo, inventory.shellCommit);

    assert(
      runtimeManifestHashOf(manifest) === runtimeManifestHash &&
        manifest.runtimeVersion === inventory.runtimeVersion &&
        manifest.dependencyLockHash === inventory.dependencyLockHash,
      "runtime_manifest_mismatch",
    );
  }

  const seed = client
    .from("app_snapshots")
    .select("*")
    .eq("user_id", userId)
    .is("parent_snapshot_id", null)
    .eq("base_shell_commit", inventory.shellCommit)
    .eq("runtime_version", inventory.runtimeVersion)
    .eq("source_manifest_hash", inventory.sourceManifestHash)
    .eq("dependency_lock_hash", inventory.dependencyLockHash);

  const existing = result(
    await (
      runtimeManifestHash === null
        ? seed.is("runtime_manifest_hash", null)
        : seed.eq("runtime_manifest_hash", runtimeManifestHash)
    ).maybeSingle(),
  );

  if (existing) {
    await loadSnapshot(client, existing.id, existing.user_id);

    return existing;
  }

  const snapshotId = randomUUID();
  const base = prefix(userId, snapshotId);

  const manifest: Manifest = {
    schemaVersion: 1,
    snapshotId,
    userId,
    baseShellCommit: inventory.shellCommit,
    runtimeVersion: inventory.runtimeVersion,
    dependencyLockHash: inventory.dependencyLockHash,
    runtimeManifestHash,
    sourceManifestHash: inventory.sourceManifestHash,
    sourceFiles: inventory.sourceFiles,
  };

  const objects = [
    ...files.map((file) => ({ key: `source/${file.path}`, bytes: file.bytes })),
    { key: "pnpm-lock.yaml", bytes: lock },
    { key: "manifest.json", bytes: Buffer.from(JSON.stringify(manifest)) },
  ];

  for (const object of objects) {
    result(
      await client.storage.from("snapshot_blobs").upload(`${base}/${object.key}`, object.bytes, {
        upsert: false,
        contentType: "application/octet-stream",
      }),
    );

    assert(
      sha256(await download(client, `${base}/${object.key}`)) === sha256(object.bytes),
      "storage_readback_mismatch",
    );
  }

  const stored = result(
    await client
      .from("app_snapshots")
      .insert({
        id: snapshotId,
        user_id: userId,
        base_shell_commit: inventory.shellCommit,
        runtime_version: inventory.runtimeVersion,
        source_manifest_hash: inventory.sourceManifestHash,
        dependency_lock_hash: inventory.dependencyLockHash,
        runtime_manifest_hash: runtimeManifestHash,
        status: "valid",
        request_summary: "S0 immutable Git seed",
      })
      .select()
      .single(),
  );

  assert(stored, "snapshot_insert_missing");

  return stored;
}

export async function loadSnapshot(client: Client, snapshotId: string, userId: string) {
  const row = result(
    await client
      .from("app_snapshots")
      .select("*")
      .eq("id", uuid(snapshotId))
      .eq("user_id", uuid(userId))
      .eq("status", "valid")
      .single(),
  );

  assert(row, "snapshot_missing");
  const base = prefix(userId, snapshotId);
  const manifestBytes = await download(client, `${base}/manifest.json`);

  if (row.snapshot_manifest_hash) {
    assert(sha256(manifestBytes) === row.snapshot_manifest_hash, "snapshot_manifest_hash_mismatch");
  }

  const manifest = JSON.parse(manifestBytes.toString()) as Manifest;

  assert(
    manifest.schemaVersion === 1 &&
      manifest.snapshotId === snapshotId &&
      manifest.userId === userId &&
      manifest.baseShellCommit === row.base_shell_commit &&
      manifest.runtimeVersion === row.runtime_version &&
      manifest.dependencyLockHash === row.dependency_lock_hash &&
      (manifest.runtimeManifestHash ?? null) === (row.runtime_manifest_hash ?? null) &&
      manifest.sourceManifestHash === row.source_manifest_hash &&
      (manifest.parentSnapshotId ?? null) === row.parent_snapshot_id,
    "snapshot_metadata_mismatch",
  );

  validateFiles(manifest.sourceFiles);

  assert(
    sha256(JSON.stringify(manifest.sourceFiles)) === row.source_manifest_hash,
    "manifest_hash_mismatch",
  );

  const lock = await download(client, `${base}/pnpm-lock.yaml`);
  assert(sha256(lock) === row.dependency_lock_hash, "lock_hash_mismatch");
  const files = [];
  let total = lock.length;

  for (const file of manifest.sourceFiles) {
    const bytes = await download(client, `${base}/source/${file.path}`);
    total += bytes.length;

    assert(
      total <= 32 * 1024 * 1024 && sha256(bytes) === file.sha256,
      "snapshot_integrity_or_size",
    );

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

/** Bytes must have passed static checks and validateInRunner before this trusted call.
 * No overwrite/delete compensation: partial prefixes remain unreferenced for GC.
 * Retry uses the same ID and exact bytes; a conflicting blob is never replaced.
 */
export async function storeChild(
  client: Client,
  input: {
    manifest: Manifest & { parentSnapshotId: string; requestSummary: string };
    files: { path: string; bytes: Buffer }[];
    lock: Buffer;
    validation: unknown;
  },
) {
  const { manifest, files, lock } = input;
  uuid(manifest.snapshotId);
  uuid(manifest.userId);
  uuid(manifest.parentSnapshotId);

  assert(
    manifest.schemaVersion === 1 &&
      manifest.snapshotId !== manifest.parentSnapshotId &&
      manifest.requestSummary.trim() &&
      manifest.requestSummary.length <= 4000,
    "invalid_child_manifest",
  );

  validateFiles(manifest.sourceFiles);

  assert(
    sha256(JSON.stringify(manifest.sourceFiles)) === manifest.sourceManifestHash &&
      sha256(lock) === manifest.dependencyLockHash,
    "child_hash_mismatch",
  );

  const parent = await loadSnapshot(client, manifest.parentSnapshotId, manifest.userId);

  assert(
    parent.row.base_shell_commit === manifest.baseShellCommit &&
      parent.row.runtime_version === manifest.runtimeVersion &&
      parent.row.dependency_lock_hash === manifest.dependencyLockHash &&
      (parent.row.runtime_manifest_hash ?? null) === (manifest.runtimeManifestHash ?? null),
    "child_parent_mismatch",
  );

  assert(files.length === manifest.sourceFiles.length, "child_files_mismatch");
  let total = lock.length;

  for (const [index, file] of files.entries()) {
    const entry = manifest.sourceFiles[index]!;
    total += file.bytes.length;

    assert(
      file.path === entry.path &&
        sha256(file.bytes) === entry.sha256 &&
        file.bytes.length <= 16 * 1024 * 1024 &&
        total <= 32 * 1024 * 1024,
      "child_files_mismatch",
    );
  }

  const manifestBytes = Buffer.from(JSON.stringify(manifest));
  const manifestHash = sha256(manifestBytes);

  const objects = [
    ...files.map((file) => ({ key: `source/${file.path}`, bytes: file.bytes })),
    { key: "pnpm-lock.yaml", bytes: lock },
    { key: "manifest.json", bytes: manifestBytes },
    {
      key: "validation.json",
      bytes: Buffer.from(JSON.stringify({ manifestHash, validation: input.validation })),
    },
  ];

  const base = prefix(manifest.userId, manifest.snapshotId);

  for (const object of objects) {
    const uploaded = await client.storage
      .from("snapshot_blobs")
      .upload(`${base}/${object.key}`, object.bytes, {
        upsert: false,
        contentType: "application/octet-stream",
      });

    // A conflict or ambiguous transport result is safe only if readback matches.
    if (uploaded.error) {
      assert(
        sha256(await download(client, `${base}/${object.key}`)) === sha256(object.bytes),
        "storage_conflict",
      );
    } else {
      assert(
        sha256(await download(client, `${base}/${object.key}`)) === sha256(object.bytes),
        "storage_readback_mismatch",
      );
    }
  }

  const existing = result(
    await client.from("app_snapshots").select("*").eq("id", manifest.snapshotId).maybeSingle(),
  );

  if (existing) {
    assert(
      existing.user_id === manifest.userId &&
        existing.snapshot_manifest_hash === manifestHash &&
        existing.status === "valid",
      "snapshot_id_conflict",
    );
  } else {
    const inserted = await client.from("app_snapshots").insert({
      id: manifest.snapshotId,
      user_id: manifest.userId,
      parent_snapshot_id: manifest.parentSnapshotId,
      base_shell_commit: manifest.baseShellCommit,
      runtime_version: manifest.runtimeVersion,
      source_manifest_hash: manifest.sourceManifestHash,
      dependency_lock_hash: manifest.dependencyLockHash,
      runtime_manifest_hash: manifest.runtimeManifestHash ?? null,
      snapshot_manifest_hash: manifestHash,
      status: "valid",
      request_summary: manifest.requestSummary,
    });

    if (inserted.error) {
      // An insert response can be lost after commit. Recover only this exact identity.
      const recovered = result(
        await client.from("app_snapshots").select("*").eq("id", manifest.snapshotId).maybeSingle(),
      );

      assert(
        recovered &&
          recovered.user_id === manifest.userId &&
          recovered.status === "valid" &&
          recovered.snapshot_manifest_hash === manifestHash,
        "snapshot_insert_uncertain",
      );
    }
  }

  return loadSnapshot(client, manifest.snapshotId, manifest.userId);
}
