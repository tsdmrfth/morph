import test from "node:test";
import assert from "node:assert/strict";
import {
  deriveManifest,
  lockedVersions,
  manifestHash,
  manifestMatchesParent,
  type ReadCommitted,
} from "../src/index.ts";

const COMMIT = "c".repeat(40);

const LOCK = `lockfileVersion: '9.0'

importers:

  .:
    devDependencies:
      typescript:
        specifier: 1.0.0
        version: 1.0.0

  apps/shell:
    dependencies:
      '@morph/user-app':
        specifier: workspace:*
        version: link:../../core/user-app
      react:
        specifier: 19.3.0
        version: 19.3.0
      react-native:
        specifier: 0.88.1
        version: 0.88.1(@babel/core@7.29.7)(react@19.3.0)
    devDependencies:
      jest:
        specifier: ^30.0.0
        version: 30.1.0

packages:

  react@19.3.0:
    resolution: {}
`;

const POLICY = {
  schemaVersion: 1,
  platforms: ["ios", "android"],
  dependencies: ["react", "react-native"],
  nativeModules: [],
  permissions: { ios: [], android: [] },
  allowedImports: ["react", "react-native", "react/jsx-runtime"],
  typeOnlyImports: [],
};

const CONFIG = `export default { runtimeVersion: "rt-1" };`;

const files = (over: Record<string, string | undefined> = {}): ReadCommitted => {
  const all: Record<string, string | undefined> = {
    "apps/shell/runtime-policy.json": JSON.stringify(POLICY),
    "apps/shell/app.config.ts": CONFIG,
    "pnpm-lock.yaml": LOCK,
    "core/user-app/package.json": JSON.stringify({
      peerDependencies: { react: "19.3.0", "react-native": "0.88.1" },
    }),
    ...over,
  };

  return (path) => {
    const value = all[path];

    if (value === undefined) {
      throw new Error("missing");
    }

    return Buffer.from(value);
  };
};

const code = (read: ReadCommitted) => {
  try {
    deriveManifest(COMMIT, read);
  } catch (error) {
    return (error as Error).message;
  }

  return "ok";
};

test("lockedVersions reads the shell importer only and cuts peer suffixes and workspace links", () => {
  assert.deepEqual(lockedVersions(LOCK), {
    react: "19.3.0",
    "react-native": "0.88.1",
    jest: "30.1.0",
  });

  assert.deepEqual(lockedVersions(LOCK, "."), { typescript: "1.0.0" });
});

test("the manifest is derived from policy, config and lock, with the commit added", () => {
  const manifest = deriveManifest(COMMIT, files());

  assert.equal(manifest.baseShellCommit, COMMIT);
  assert.equal(manifest.runtimeVersion, "rt-1");
  assert.deepEqual(manifest.dependencies, { react: "19.3.0", "react-native": "0.88.1" });
  assert.match(manifest.dependencyLockHash, /^[a-f0-9]{64}$/);
  assert.equal(manifestHash(manifest), manifestHash(deriveManifest(COMMIT, files())));
});

test("a changed lock, runtime or commit changes the hash", () => {
  const base = manifestHash(deriveManifest(COMMIT, files()));

  assert.notEqual(
    base,
    manifestHash(deriveManifest(COMMIT, files({ "pnpm-lock.yaml": LOCK + "\n# x" }))),
  );

  assert.notEqual(
    base,
    manifestHash(
      deriveManifest(COMMIT, files({ "apps/shell/app.config.ts": CONFIG.replace("rt-1", "rt-2") })),
    ),
  );

  assert.notEqual(base, manifestHash(deriveManifest("d".repeat(40), files())));
});

test("derivation fails closed with a fixed code", () => {
  const withPolicy = (change: (p: Record<string, unknown>) => void) => {
    const p = structuredClone(POLICY) as Record<string, unknown>;
    change(p);

    return files({ "apps/shell/runtime-policy.json": JSON.stringify(p) });
  };

  assert.match(code(files({ "apps/shell/runtime-policy.json": undefined })), /policy_unreadable/);
  assert.match(code(files({ "apps/shell/runtime-policy.json": "{" })), /policy_unreadable/);
  assert.match(code(files({ "apps/shell/runtime-policy.json": "[]" })), /policy_not_object/);
  assert.match(code(withPolicy((p) => (p.baseShellCommit = COMMIT))), /policy_unknown_key/);

  assert.match(
    code(withPolicy((p) => (p.dependencies = ["left-pad"]))),
    /dependency_not_locked:left-pad/,
  );

  assert.match(code(withPolicy((p) => (p.dependencies = "react"))), /policy_dependencies/);

  assert.match(
    code(files({ "apps/shell/app.config.ts": "export default {}" })),
    /runtime_version_missing/,
  );

  assert.match(code(files({ "pnpm-lock.yaml": "lockfileVersion: 9" })), /lock_importers_missing/);

  // An import the policy allows but that is not a dependency is caught by manifest validation.
  assert.match(
    code(
      withPolicy((p) => (p.allowedImports = ["react", "react-native", "react/jsx-runtime", "zod"])),
    ),
    /manifest_invalid:manifest_import_not_a_dependency/,
  );
});

test("manifestMatchesParent needs the recorded hash and the parent's own commit, runtime and lock", () => {
  const manifest = deriveManifest(COMMIT, files());

  const parent = {
    baseShellCommit: COMMIT,
    runtimeVersion: "rt-1",
    dependencyLockHash: manifest.dependencyLockHash,
    runtimeManifestHash: manifestHash(manifest),
  };

  assert.equal(manifestMatchesParent(manifest, parent), true);
  assert.equal(manifestMatchesParent(manifest, { ...parent, runtimeManifestHash: null }), false);

  assert.equal(
    manifestMatchesParent(manifest, { ...parent, runtimeManifestHash: "0".repeat(64) }),
    false,
  );

  assert.equal(manifestMatchesParent(manifest, { ...parent, runtimeVersion: "rt-2" }), false);

  assert.equal(
    manifestMatchesParent(manifest, { ...parent, dependencyLockHash: "0".repeat(64) }),
    false,
  );

  assert.equal(
    manifestMatchesParent(manifest, { ...parent, baseShellCommit: "d".repeat(40) }),
    false,
  );
});

test("a policy package the user app does not declare as a peer, or declares at another version, is refused", () => {
  const peers = (value: Record<string, string>) =>
    files({ "core/user-app/package.json": JSON.stringify({ peerDependencies: value }) });

  assert.equal(
    code(peers({ react: "19.3.0" })),
    "manifest_derive:user_app_peer_mismatch:react-native",
  );

  assert.equal(
    code(peers({ react: "19.3.0", "react-native": "0.88.0" })),
    "manifest_derive:user_app_peer_mismatch:react-native",
  );

  assert.equal(
    code(files({ "core/user-app/package.json": "{" })),
    "manifest_derive:user_app_package_unreadable",
  );

  assert.equal(
    code(files({ "core/user-app/package.json": undefined })),
    "manifest_derive:user_app_package_unreadable",
  );

  assert.equal(code(peers({ react: "19.3.0", "react-native": "0.88.1", extra: "1.0.0" })), "ok");
});
