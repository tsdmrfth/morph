import test from "node:test";
import assert from "node:assert/strict";
import {
  importRule,
  manifestHash,
  parseManifest,
  validateManifest,
  validateSources,
  type RuntimeManifest,
} from "../src/index.ts";

const legacy = (): RuntimeManifest => ({
  schemaVersion: 1,
  baseShellCommit: "a".repeat(40),
  runtimeVersion: "v2",
  dependencyLockHash: "b".repeat(64),
  platforms: ["ios", "android"],
  dependencies: { react: "19.1.0", "react-native": "0.81.4" },
  nativeModules: [],
  permissions: { ios: [], android: [] },
  allowedImports: ["react", "react-native", "react/jsx-runtime"],
  typeOnlyImports: [],
});

const camera = (): RuntimeManifest => ({
  ...legacy(),
  dependencies: { ...legacy().dependencies, "expo-camera": "17.0.8" },
  nativeModules: ["expo-camera"],
  permissions: { ios: ["NSCameraUsageDescription"], android: ["android.permission.CAMERA"] },
  allowedImports: [...legacy().allowedImports, "expo-camera"],
});

const codes = (value: unknown) => validateManifest(value).map((i) => i.code);

const app = (text: string) => ({ path: "src/App.tsx", bytes: Buffer.from(text) });

const baseline = [app("export default function App() { return null; }")];

test("positive fixtures: legacy and camera manifests are valid", () => {
  assert.deepEqual(validateManifest(legacy()), []);
  assert.deepEqual(validateManifest(camera()), []);
  assert.equal(parseManifest(camera()).nativeModules[0], "expo-camera");
});

test("negative fixtures: each broken manifest names its problem", () => {
  const bad = (change: (m: Record<string, unknown>) => void) => {
    const m = structuredClone(camera()) as unknown as Record<string, unknown>;
    change(m);

    return codes(m);
  };

  assert.deepEqual(codes(null), ["manifest_not_object"]);
  assert.ok(bad((m) => (m.extra = 1)).includes("manifest_unknown_key"));
  assert.ok(bad((m) => (m.schemaVersion = 2)).includes("manifest_schema_version"));
  assert.ok(bad((m) => (m.baseShellCommit = "abc")).includes("manifest_shell_commit"));
  assert.ok(bad((m) => (m.dependencyLockHash = "zz")).includes("manifest_lock_hash"));
  assert.ok(bad((m) => (m.platforms = [])).includes("manifest_platforms"));
  assert.ok(bad((m) => (m.platforms = ["web"])).includes("manifest_platforms"));

  assert.ok(
    bad((m) => ((m.dependencies as Record<string, string>)["expo-camera"] = "^17.0.0")).includes(
      "manifest_dependency_version",
    ),
  );

  assert.ok(
    bad((m) => ((m.dependencies as Record<string, string>)["../evil"] = "1.0.0")).includes(
      "manifest_dependency_name",
    ),
  );

  assert.ok(bad((m) => (m.nativeModules = ["ghost"])).includes("manifest_native_not_a_dependency"));

  assert.ok(
    bad(
      (m) => (m.allowedImports = ["react", "react-native", "react/jsx-runtime", "ghost"]),
    ).includes("manifest_import_not_a_dependency"),
  );

  assert.ok(
    bad((m) => (m.allowedImports = ["react", "react-native", "./local"])).some((c) =>
      c.startsWith("manifest_allowedImports"),
    ),
  );

  assert.ok(bad((m) => (m.allowedImports = ["react"])).includes("manifest_legacy_import_missing"));
  assert.ok(bad((m) => (m.typeOnlyImports = ["react"])).includes("manifest_import_both_kinds"));

  assert.ok(
    bad((m) => {
      m.nativeModules = [];
      m.allowedImports = ["react", "react-native", "react/jsx-runtime"];
    }).includes("manifest_permission_without_native_module"),
  );

  assert.throws(() => parseManifest({}), /manifest_invalid/);
});

test("hash ignores key and list order and changes with any policy value", () => {
  const a = camera();

  const b = {
    allowedImports: [...a.allowedImports].reverse(),
    typeOnlyImports: a.typeOnlyImports,
    permissions: { android: a.permissions.android, ios: a.permissions.ios },
    nativeModules: a.nativeModules,
    dependencies: Object.fromEntries(Object.entries(a.dependencies).reverse()),
    platforms: [...a.platforms].reverse(),
    dependencyLockHash: a.dependencyLockHash,
    runtimeVersion: a.runtimeVersion,
    baseShellCommit: a.baseShellCommit,
    schemaVersion: 1 as const,
  };

  assert.equal(manifestHash(a), manifestHash(b));
  assert.match(manifestHash(a), /^[a-f0-9]{64}$/);
  assert.notEqual(manifestHash(a), manifestHash({ ...a, runtimeVersion: "v3" }));
  assert.notEqual(manifestHash(a), manifestHash({ ...a, allowedImports: legacy().allowedImports }));
});

test("the validator and the prompt read the same import policy", () => {
  const cameraApp = [
    app(
      'import { CameraView } from "expo-camera"; export default function App() { return CameraView; }',
    ),
  ];

  // Legacy parent (no manifest): a new native import is rejected.
  assert.ok(validateSources(cameraApp, baseline).some((i) => i.code === "import_not_allowed"));
  // A manifest that lists the module accepts it; one that does not, rejects it.
  assert.deepEqual(validateSources(cameraApp, baseline, false, camera()), []);

  assert.ok(
    validateSources(cameraApp, baseline, false, legacy()).some(
      (i) => i.code === "import_not_allowed",
    ),
  );

  assert.equal(importRule(), "Imports: react, react-native, and relative files within src only.");

  assert.equal(
    importRule(camera()),
    "Imports: react, react-native, expo-camera, and relative files within src only.",
  );
});

test("type-only imports from the manifest cannot be used as values", () => {
  const m = {
    ...legacy(),
    dependencies: { ...legacy().dependencies, "expo-camera": "17.0.8" },
    typeOnlyImports: ["expo-camera"],
  };

  const value = [
    app(
      'import { CameraView } from "expo-camera"; export default function App() { return CameraView; }',
    ),
  ];

  const type = [
    app(
      'import type { CameraView } from "expo-camera"; export default function App() { return null; }',
    ),
  ];

  assert.ok(
    validateSources(value, baseline, false, m).some((i) => i.code === "import_not_allowed"),
  );

  assert.deepEqual(validateSources(type, baseline, false, m), []);
});
