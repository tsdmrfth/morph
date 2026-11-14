import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, existsSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { debugArtifacts } from "../src/debug-artifacts.ts";

const id = "916f1ebc-98e6-4d17-ab63-748e64acfd9c";

test("debug artifacts are off unless explicitly enabled", () => {
  const root = mkdtempSync(join(tmpdir(), "morph-debug-"));
  const off = debugArtifacts({}, id, root);
  off.write("a.txt", "x");
  assert.equal(off.enabled, false);
  assert.equal(existsSync(join(root, id)), false);
});

test("debug artifacts are refused in production and without a request id", () => {
  const root = mkdtempSync(join(tmpdir(), "morph-debug-"));
  const env = { MORPH_DEBUG_ARTIFACTS: "1" };
  assert.equal(debugArtifacts({ ...env, NODE_ENV: "production" }, id, root).enabled, false);
  assert.equal(debugArtifacts(env, undefined, root).enabled, false);
  assert.equal(debugArtifacts(env, "../escape", root).enabled, false);
});

test("debug artifacts write owner-only files and drop paths that escape the request directory", () => {
  const root = mkdtempSync(join(tmpdir(), "morph-debug-"));
  const debug = debugArtifacts({ MORPH_DEBUG_ARTIFACTS: "1" }, id, root);
  debug.write("attempt-1/files/src/App.tsx", "code");
  debug.write("../outside.txt", "no");
  debug.write("/abs.txt", "no");
  const file = join(root, id, "attempt-1/files/src/App.tsx");
  assert.equal(readFileSync(file, "utf8"), "code");
  assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.equal(existsSync(join(root, "outside.txt")), false);
  assert.equal(existsSync(join(root, id, "abs.txt")), false);
});
