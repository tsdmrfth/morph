import { createHash, randomUUID } from "node:crypto";
import { chmod, mkdir, open, readFile, readdir, lstat, rm } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import {
  manifestMatchesParent,
  sourcePath,
  type RuntimeManifest,
  type Source,
} from "@morph/validation";

export const hash = (bytes: string | Uint8Array) =>
  createHash("sha256").update(bytes).digest("hex");

export interface ParentSnapshot {
  snapshotId: string;
  userId: string;
  baseShellCommit: string;
  runtimeVersion: string;
  dependencyLockHash: string;
  sourceManifestHash: string;
  files: Source[];
  lock: Buffer;
  /** The hash recorded on the parent snapshot. Null or absent for a legacy parent. */
  runtimeManifestHash?: string | null;
  /**
   * Derived from the shell commit, never read from the workspace. It must be present exactly when the hash is;
   * a parent without one is a legacy parent and gets the legacy import policy.
   */
  runtimeManifest?: RuntimeManifest | null;
}

export interface SnapshotManifest {
  schemaVersion: 1;
  snapshotId: string;
  userId: string;
  parentSnapshotId: string;
  baseShellCommit: string;
  runtimeVersion: string;
  dependencyLockHash: string;
  /** Carried from the parent unchanged: a child never changes what the shell binary can run. */
  runtimeManifestHash: string | null;
  sourceManifestHash: string;
  sourceFiles: { path: string; sha256: string }[];
  status: "valid";
  requestSummary: string;
}

export const inventory = (files: Source[]) =>
  files
    .map((f) => ({ path: f.path, sha256: hash(f.bytes) }))
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));

const HASH = /^[a-f0-9]{64}$/;

export function verifyParent(parent: ParentSnapshot) {
  const recorded = parent.runtimeManifestHash ?? null;

  if (
    recorded === null
      ? parent.runtimeManifest
      : !HASH.test(recorded) ||
        !parent.runtimeManifest ||
        !manifestMatchesParent(parent.runtimeManifest, {
          baseShellCommit: parent.baseShellCommit,
          runtimeVersion: parent.runtimeVersion,
          dependencyLockHash: parent.dependencyLockHash,
          runtimeManifestHash: recorded,
        })
  ) {
    throw new Error("parent_manifest_mismatch");
  }

  if (
    ![parent.snapshotId, parent.userId].every((value) =>
      /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(value),
    ) ||
    !/^[a-f0-9]{40}$/.test(parent.baseShellCommit) ||
    !parent.runtimeVersion ||
    hash(parent.lock) !== parent.dependencyLockHash ||
    hash(JSON.stringify(inventory(parent.files))) !== parent.sourceManifestHash
  ) {
    throw new Error("parent_integrity_failed");
  }
}

// Create-only local artifact. There is no mutation API; every read verifies bytes.
export async function sealSnapshot(
  outputRoot: string,
  parent: ParentSnapshot,
  files: Source[],
  request: string,
  validation: unknown,
) {
  outputRoot = resolve(outputRoot);
  verifyParent(parent);
  const sourceFiles = inventory(files);

  const manifest: SnapshotManifest = {
    schemaVersion: 1,
    snapshotId: randomUUID(),
    userId: parent.userId,
    parentSnapshotId: parent.snapshotId,
    baseShellCommit: parent.baseShellCommit,
    runtimeVersion: parent.runtimeVersion,
    dependencyLockHash: parent.dependencyLockHash,
    runtimeManifestHash: parent.runtimeManifestHash ?? null,
    sourceManifestHash: hash(JSON.stringify(sourceFiles)),
    sourceFiles,
    status: "valid",
    requestSummary: request,
  };

  await mkdir(outputRoot, { recursive: true });
  const root = join(outputRoot, manifest.snapshotId);
  await mkdir(root, { mode: 0o700 });
  const directories = new Set([root]);

  async function put(path: string, bytes: Buffer) {
    const target = join(root, path);
    await mkdir(dirname(target), { recursive: true });

    for (let dir = dirname(target); dir !== outputRoot; dir = dirname(dir)) {
      directories.add(dir);
    }

    const handle = await open(target, "wx", 0o400);

    try {
      await handle.writeFile(bytes);
      await handle.sync();
    } finally {
      await handle.close();
    }
  }

  try {
    for (const file of files) {
      if (!sourcePath(file.path)) {
        throw new Error("invalid_source_path");
      }

      await put(`source/${file.path}`, file.bytes);
    }

    await put("pnpm-lock.yaml", parent.lock);
    await put("manifest.json", Buffer.from(JSON.stringify(manifest, null, 2) + "\n"));
    const manifestHash = hash(await readFile(join(root, "manifest.json")));

    await put(
      "validation.json",
      Buffer.from(JSON.stringify({ manifestHash, validation }, null, 2) + "\n"),
    );

    for (const directory of [...directories].sort((a, b) => b.length - a.length)) {
      await chmod(directory, 0o500);
    }

    await readSnapshot(root, manifestHash);

    return { root, manifest, manifestHash };
  } catch (error) {
    for (const directory of directories) {
      await chmod(directory, 0o700).catch(() => {});
    }

    await rm(root, { recursive: true, force: true });
    throw error;
  }
}

export async function readSnapshot(root: string, expectedManifestHash: string) {
  const rootStat = await lstat(root);

  if (
    !rootStat.isDirectory() ||
    rootStat.isSymbolicLink() ||
    (await readdir(root)).sort().join(",") !== "manifest.json,pnpm-lock.yaml,source,validation.json"
  ) {
    throw new Error("snapshot_entry_invalid");
  }

  async function regular(path: string) {
    const stat = await lstat(join(root, path));

    if (!stat.isFile() || stat.nlink !== 1 || stat.isSymbolicLink()) {
      throw new Error("snapshot_entry_invalid");
    }

    return readFile(join(root, path));
  }

  const manifestBytes = await regular("manifest.json");

  if (hash(manifestBytes) !== expectedManifestHash) {
    throw new Error("snapshot_manifest_tampered");
  }

  if (
    JSON.parse((await regular("validation.json")).toString()).manifestHash !== expectedManifestHash
  ) {
    throw new Error("snapshot_validation_mismatch");
  }

  const manifest = JSON.parse(manifestBytes.toString()) as SnapshotManifest;
  const lock = await regular("pnpm-lock.yaml");

  if (manifest.runtimeManifestHash !== null && !HASH.test(String(manifest.runtimeManifestHash))) {
    throw new Error("snapshot_integrity_failed");
  }

  if (
    hash(lock) !== manifest.dependencyLockHash ||
    hash(JSON.stringify(manifest.sourceFiles)) !== manifest.sourceManifestHash
  ) {
    throw new Error("snapshot_integrity_failed");
  }

  const files: Source[] = [];
  const seen: string[] = [];

  async function walk(path: string) {
    const directory = await lstat(join(root, path));

    if (!directory.isDirectory() || directory.isSymbolicLink()) {
      throw new Error("snapshot_entry_invalid");
    }

    for (const name of await readdir(join(root, path))) {
      const child = `${path}/${name}`;
      const stat = await lstat(join(root, child));

      if (stat.isSymbolicLink()) {
        throw new Error("snapshot_entry_invalid");
      }

      if (stat.isDirectory()) {
        await walk(child);
      } else {
        seen.push(child.slice(7));
      }
    }
  }

  await walk("source");

  if (seen.sort().join("\n") !== manifest.sourceFiles.map((f) => f.path).join("\n")) {
    throw new Error("snapshot_tree_tampered");
  }

  for (const file of manifest.sourceFiles) {
    if (!sourcePath(file.path)) {
      throw new Error("snapshot_entry_invalid");
    }

    const bytes = await regular(`source/${file.path}`);

    if (hash(bytes) !== file.sha256) {
      throw new Error("snapshot_source_tampered");
    }

    files.push({ path: file.path, bytes });
  }

  return { manifest, lock, files };
}
