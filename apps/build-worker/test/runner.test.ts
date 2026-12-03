import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { containerArgs, decodeExport, dockerEnv, writeExport } from "../src/runner.ts";
import { decodeTestResults } from "../src/materialize.ts";
import { sha256 } from "../src/common.ts";

const PROJECT_ID = "11111111-2222-4333-8444-555555555555";
process.env.EXPO_PROJECT_ID = PROJECT_ID;
process.env.EXPO_OWNER = "test-owner";

const bundle = "_expo/static/js/ios/test.hbc";

function result(
  metadata: unknown = {
    version: 0,
    bundler: "metro",
    fileMetadata: { ios: { bundle, assets: [] } },
  },
) {
  return {
    nativeManifestHash: "a".repeat(64),
    runtimeVersion: "v2",
    projectId: PROJECT_ID,
    channel: "production",
    files: [
      { path: "metadata.json", data: Buffer.from(JSON.stringify(metadata)).toString("base64") },
      { path: bundle, data: Buffer.from("bundle-data").toString("base64") },
      {
        path: "app.config.js",
        data: Buffer.from("throw new Error('must not cross')").toString("base64"),
      },
    ],
  };
}

test("container config confines mounts, filesystem, privileges, env and resources", () => {
  const args = containerArgs(
    "morph-run-123",
    "sha256:" + "a".repeat(64),
    "morph-work-123",
    "none",
    {},
    [{ source: "/tmp/staging", target: "/snapshot" }],
    ["/runner/execute.mjs", "export", "ios"],
  );

  for (const flag of [
    "--read-only",
    "--cap-drop=ALL",
    "--security-opt=no-new-privileges:true",
    "--memory=4g",
    "--pids-limit=128",
  ]) {
    assert.ok(args.includes(flag));
  }

  assert.equal(args[args.indexOf("--network") + 1], "none");
  assert.ok(args.includes("HOME=/work/home"));
  assert.ok(args.includes("type=bind,source=/tmp/staging,target=/snapshot,readonly"));

  for (const forbidden of [
    "--privileged",
    "--pid=host",
    "--network=host",
    "docker.sock",
    process.env.HOME!,
  ]) {
    assert.ok(!args.some((arg) => arg.includes(forbidden)));
  }

  assert.throws(
    () =>
      containerArgs(
        "morph-run-123",
        "image",
        "morph-work-123",
        "none",
        { EXPO_TOKEN: "secret" },
        [],
        [],
      ),
    /private_env/,
  );

  assert.throws(() =>
    containerArgs(
      "morph-run-123",
      "image",
      "morph-work-123",
      "none",
      {},
      [{ source: "/tmp/x,readonly=false", target: "/snapshot" }],
      [],
    ),
  );

  assert.throws(() =>
    containerArgs(
      "morph-run-123",
      "image",
      "morph-work-123",
      "none",
      {},
      [{ source: "/", target: "/host" }],
      [],
    ),
  );

  assert.equal(dockerEnv().SUPABASE_SECRET_KEY, undefined);
  assert.equal(dockerEnv().EXPO_TOKEN, undefined);
});

test("artifact boundary rejects path escapes, wrong targets and malformed payloads", () => {
  const valid = result();

  for (const path of [
    "../outside",
    "/etc/passwd",
    "assets/../../home/token",
    "assets\\token",
    "assets//token",
  ]) {
    assert.throws(() =>
      decodeExport({ ...valid, files: [...valid.files, { path, data: "" }] }, "ios", "v2"),
    );

    assert.throws(() =>
      decodeExport(
        result({
          version: 0,
          bundler: "metro",
          fileMetadata: { ios: { bundle: path, assets: [] } },
        }),
        "ios",
        "v2",
      ),
    );

    assert.throws(() =>
      decodeExport(
        result({
          version: 0,
          bundler: "metro",
          fileMetadata: { ios: { bundle, assets: [{ path, ext: "png" }] } },
        }),
        "ios",
        "v2",
      ),
    );
  }

  for (const patch of [
    { runtimeVersion: "wrong" },
    { projectId: "other" },
    { channel: "preview" },
    { nativeManifestHash: "bad" },
  ]) {
    assert.throws(() => decodeExport({ ...valid, ...patch }, "ios", "v2"));
  }

  assert.throws(() =>
    decodeExport({ ...valid, files: [...valid.files, valid.files[0]] }, "ios", "v2"),
  );

  assert.throws(() =>
    decodeExport(
      { ...valid, files: [{ path: "metadata.json", data: "!not-base64" }] },
      "ios",
      "v2",
    ),
  );

  assert.throws(() =>
    decodeExport(
      result({
        version: 0,
        bundler: "metro",
        fileMetadata: { ios: { bundle, assets: [] }, android: {} },
      }),
      "ios",
      "v2",
    ),
  );
});

test("publisher receives reconstructed metadata and regular referenced bytes only", async () => {
  const root = await mkdtemp(join(tmpdir(), "morph-artifacts-test-"));

  try {
    const decoded = decodeExport(
      result({
        version: 0,
        bundler: "metro",
        evil: "ignored",
        fileMetadata: { ios: { bundle, assets: [], config: "/etc/passwd" } },
      }),
      "ios",
      "v2",
    );

    assert.deepEqual([...decoded.files.keys()], [bundle, "metadata.json"]);
    const manifest = await writeExport(root, decoded.files);
    assert.equal(manifest.find((file) => file.path === bundle)?.sha256, sha256("bundle-data"));
    const metadata = JSON.parse(await readFile(join(root, "metadata.json"), "utf8"));

    assert.deepEqual(metadata, {
      version: 0,
      bundler: "metro",
      fileMetadata: { ios: { bundle, assets: [] } },
    });

    await assert.rejects(readFile(join(root, "app.config.js")));
    await assert.rejects(writeExport(root, decoded.files), /EEXIST/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("the tests mount is read-only and only /input, /snapshot and /tests exist", () => {
  const args = containerArgs(
    "morph-run-123",
    "sha256:" + "a".repeat(64),
    "morph-work-123",
    "none",
    {},
    [
      { source: "/tmp/src", target: "/snapshot" },
      { source: "/tmp/tests", target: "/tests" },
    ],
    ["/runner/execute.mjs", "test", "ios"],
  );

  assert.ok(args.includes("type=bind,source=/tmp/tests,target=/tests,readonly"));
  assert.equal(args[args.indexOf("--network") + 1], "none");
});

test("test results: only mounted files report, bad records and strangers are failures or dropped", () => {
  const tests = [
    { path: "tests/AC1-a.test.tsx", content: "x" },
    { path: "tests/AC2-b.test.tsx", content: "y" },
  ];

  const raw = JSON.stringify({
    files: [
      { path: "tests/AC1-a.test.tsx", status: "passed", message: "" },
      { path: "tests/AC9-z.test.tsx", status: "passed", message: "" },
      { path: "tests/AC2-b.test.tsx", status: "skipped", message: "n" },
    ],
  });

  assert.deepEqual(
    decodeTestResults(raw, tests).map((item) => [item.path, item.status]),
    [
      ["tests/AC1-a.test.tsx", "passed"],
      ["tests/AC2-b.test.tsx", "failed"],
    ],
  );

  for (const garbage of ["not json", "{}", '{"error":"tests_not_run"}', '{"files":"x"}']) {
    assert.ok(decodeTestResults(garbage, tests).every((item) => item.status === "failed"));
  }

  const long = JSON.stringify({
    files: [{ path: tests[0]!.path, status: "failed", message: "m".repeat(900) }],
  });

  assert.equal(decodeTestResults(long, tests)[0]!.message.length, 400);
});

test("a seed volume is mounted read-only at /seed and only under its own name shape", () => {
  const seed = `morph-seed-${"a".repeat(32)}`;
  const args = containerArgs("morph-run-123", "image", "morph-work-123", "none", {}, [], [], seed);

  assert.ok(args.includes(`type=volume,source=${seed},target=/seed,volume-driver=local,readonly`));
  assert.equal(args[args.indexOf("--network") + 1], "none");

  assert.throws(
    () => containerArgs("morph-run-123", "image", "morph-work-123", "none", {}, [], [], "other"),
    /invalid_runner_resource/,
  );
});
