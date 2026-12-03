import { createHash } from "node:crypto";
import { manifestHash, type RuntimeManifest } from "./manifest.ts";
import type { ReadCommitted } from "./derive.ts";

/** Committed next to the app, beside the policy file; the agent never receives the means to change it. */
export const PACK_INDEX_PATH = "apps/shell/capability-pack/index.json";

const PACK_DIRECTORY = "apps/shell/capability-pack/";

const TYPES_SOURCE = "packages/shell-api/src/index.d.ts";

export const PACK_TYPES_PATH = "types/shell-api.d.ts";

export const PACK_MANIFEST_PATH = "runtime.json";

export const PACK_HEADER_PATH = "pack.json";

const MAX_FILES = 16;

const MAX_FILE_BYTES = 32 * 1024;

const MAX_TOTAL_BYTES = 128 * 1024;

const PACK_FILE = /^[A-Za-z0-9][A-Za-z0-9_-]*(?:\/[A-Za-z0-9][A-Za-z0-9_-]*)*\.(?:md|tsx?|json)$/;

const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

const fail = (code: string): never => {
  throw new Error(`capability_pack:${code}`);
};

export interface PackFile {
  path: string;
  bytes: Buffer;
}

/**
 * Read-only reference material for one runtime: the host types, a short note, working examples and the manifest
 * itself. `manifestHash` is the hash of the manifest the pack was built from, so a pack can never be paired
 * with a runtime it does not describe.
 */
export interface CapabilityPack {
  manifestHash: string;
  files: PackFile[];
}

/**
 * Builds the pack of a shell commit. The file list comes from the committed index and every file is read from the
 * same commit; the types and the manifest are added here. Throws a fixed code on anything unexpected.
 */
export function buildCapabilityPack(
  manifest: RuntimeManifest,
  read: ReadCommitted,
): CapabilityPack {
  let index: { schemaVersion?: unknown; files?: unknown };

  try {
    index = JSON.parse(Buffer.from(read(PACK_INDEX_PATH)).toString("utf8"));
  } catch {
    return fail("index_unreadable");
  }

  const listed = index?.files;

  if (
    index?.schemaVersion !== 1 ||
    !Array.isArray(listed) ||
    listed.length === 0 ||
    listed.length > MAX_FILES - 3 ||
    listed.some((path) => typeof path !== "string" || !PACK_FILE.test(path)) ||
    new Set(listed).size !== listed.length
  ) {
    return fail("index_invalid");
  }

  const reserved = [PACK_TYPES_PATH, PACK_MANIFEST_PATH, PACK_HEADER_PATH];

  if ((listed as string[]).some((path) => reserved.includes(path))) {
    return fail("index_reserved_path");
  }

  const files: PackFile[] = (listed as string[]).map((path) => ({
    path,
    bytes: Buffer.from(read(PACK_DIRECTORY + path)),
  }));

  files.push(
    { path: PACK_TYPES_PATH, bytes: Buffer.from(read(TYPES_SOURCE)) },
    { path: PACK_MANIFEST_PATH, bytes: Buffer.from(JSON.stringify(manifest, null, 2) + "\n") },
  );

  const hash = manifestHash(manifest);

  const header = {
    schemaVersion: 1,
    manifestHash: hash,
    files: files
      .map((file) => ({ path: file.path, sha256: sha256(file.bytes) }))
      .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0)),
  };

  files.push({
    path: PACK_HEADER_PATH,
    bytes: Buffer.from(JSON.stringify(header, null, 2) + "\n"),
  });

  return verifyCapabilityPack({ manifestHash: hash, files }, manifest);
}

/**
 * Checks a pack against the manifest it is used with: same hash, the header lists exactly the files present with
 * their digests, sizes are bounded. Returns the pack so callers can use it inline.
 */
export function verifyCapabilityPack(
  pack: CapabilityPack,
  manifest: RuntimeManifest,
): CapabilityPack {
  if (pack.manifestHash !== manifestHash(manifest)) {
    return fail("manifest_mismatch");
  }

  const byPath = new Map(pack.files.map((file) => [file.path, file.bytes]));
  const headerBytes = byPath.get(PACK_HEADER_PATH);

  if (!headerBytes || byPath.size !== pack.files.length || pack.files.length > MAX_FILES) {
    return fail("header_missing");
  }

  let header: { manifestHash?: unknown; files?: { path: string; sha256: string }[] };

  try {
    header = JSON.parse(headerBytes.toString("utf8"));
  } catch {
    return fail("header_invalid");
  }

  const body = pack.files.filter((file) => file.path !== PACK_HEADER_PATH);

  if (
    header.manifestHash !== pack.manifestHash ||
    !Array.isArray(header.files) ||
    header.files.length !== body.length ||
    !byPath.has(PACK_MANIFEST_PATH) ||
    !byPath.has(PACK_TYPES_PATH)
  ) {
    return fail("header_mismatch");
  }

  let total = 0;

  for (const entry of header.files) {
    const bytes = byPath.get(entry.path);

    if (!bytes || sha256(bytes) !== entry.sha256 || bytes.length > MAX_FILE_BYTES) {
      return fail("file_mismatch");
    }

    total += bytes.length;
  }

  if (total > MAX_TOTAL_BYTES) {
    return fail("too_large");
  }

  // The embedded manifest must be the very one the hash was taken from.
  if (
    manifestHash(JSON.parse(byPath.get(PACK_MANIFEST_PATH)!.toString("utf8"))) !== pack.manifestHash
  ) {
    return fail("manifest_copy_mismatch");
  }

  return pack;
}
