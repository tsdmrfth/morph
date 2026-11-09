import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  buildCapabilityPack,
  deriveManifest,
  manifestHash,
  validateSources,
  verifyCapabilityPack,
  type CapabilityPack,
  type ReadCommitted,
} from "../src/index.ts";

const root = fileURLToPath(new URL("../../../", import.meta.url));

// The working tree stands in for a commit; the shipped manifest and pack are derived from the same files.
const read: ReadCommitted = (path) => readFileSync(root + path);
const manifest = deriveManifest("e".repeat(40), read);
const pack = () => buildCapabilityPack(manifest, read);

const text = (pack: CapabilityPack, path: string) =>
  pack.files.find((f) => f.path === path)!.bytes.toString();

test("the pack has types, a note, examples and the manifest, under the manifest's own hash", () => {
  const built = pack();
  const paths = built.files.map((file) => file.path);

  assert.equal(built.manifestHash, manifestHash(manifest));
  assert.ok(paths.includes("NOTES.md") && paths.includes("types/shell-api.d.ts"));
  assert.ok(paths.includes("runtime.json") && paths.includes("pack.json"));
  assert.ok(paths.filter((path) => path.startsWith("examples/")).length >= 2);
  assert.equal(JSON.parse(text(built, "pack.json")).manifestHash, manifestHash(manifest));
  assert.deepEqual(JSON.parse(text(built, "runtime.json")), manifest);
});

test("every example passes the same source policy the agent's code will face", () => {
  const baseline = [
    { path: "package.json", bytes: Buffer.from("{}") },
    { path: "src/App.tsx", bytes: Buffer.from("export default function App() { return null; }") },
  ];

  for (const file of pack().files.filter((f) => f.path.startsWith("examples/"))) {
    const issues = validateSources(
      [baseline[0]!, { path: "src/App.tsx", bytes: file.bytes }],
      baseline,
      false,
      manifest,
    );

    assert.deepEqual(issues, [], file.path);
  }
});

test("a pack is rejected for another runtime, an edited file, an extra file or a stale header", () => {
  const good = pack();

  const code = (change: (p: CapabilityPack) => CapabilityPack, against = manifest) => {
    try {
      verifyCapabilityPack(
        change({
          ...good,
          files: good.files.map((f) => ({ path: f.path, bytes: Buffer.from(f.bytes) })),
        }),
        against,
      );
    } catch (error) {
      return (error as Error).message;
    }

    return "ok";
  };

  assert.equal(
    code((p) => p),
    "ok",
  );

  assert.match(
    code((p) => p, { ...manifest, runtimeVersion: "other" }),
    /manifest_mismatch/,
  );

  assert.match(
    code((p) => ({ ...p, manifestHash: "0".repeat(64) })),
    /manifest_mismatch/,
  );

  assert.match(
    code((p) => {
      p.files.find((f) => f.path === "NOTES.md")!.bytes = Buffer.from("changed");

      return p;
    }),
    /file_mismatch/,
  );

  assert.match(
    code((p) => ({ ...p, files: [...p.files, { path: "extra.md", bytes: Buffer.from("x") }] })),
    /header_mismatch/,
  );

  assert.match(
    code((p) => ({ ...p, files: p.files.filter((f) => f.path !== "pack.json") })),
    /header_missing/,
  );
});

test("the index cannot name unsafe, reserved or missing files", () => {
  const withIndex =
    (index: unknown): ReadCommitted =>
    (path) =>
      path === "apps/shell/capability-pack/index.json"
        ? Buffer.from(JSON.stringify(index))
        : read(path);

  const code = (index: unknown) => {
    try {
      buildCapabilityPack(manifest, withIndex(index));
    } catch (error) {
      return (error as Error).message;
    }

    return "ok";
  };

  assert.match(code({ schemaVersion: 2, files: ["NOTES.md"] }), /index_invalid/);
  assert.match(code({ schemaVersion: 1, files: [] }), /index_invalid/);
  assert.match(code({ schemaVersion: 1, files: ["../secret.md"] }), /index_invalid/);
  assert.match(code({ schemaVersion: 1, files: ["/etc/passwd.md"] }), /index_invalid/);
  assert.match(code({ schemaVersion: 1, files: ["NOTES.md", "NOTES.md"] }), /index_invalid/);
  assert.match(code({ schemaVersion: 1, files: ["runtime.json"] }), /index_reserved_path/);

  assert.throws(
    () =>
      code({ schemaVersion: 1, files: ["missing.md"] }) &&
      buildCapabilityPack(manifest, withIndex({ schemaVersion: 1, files: ["missing.md"] })),
  );
});
