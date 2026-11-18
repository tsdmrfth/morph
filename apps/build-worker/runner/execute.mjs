// This image contains no controller, repository, CLI sessions or credentials.
// Only the seed installation has a network. Snapshot code is introduced offline.
import { spawnSync } from "node:child_process";
import process from "node:process";
import console from "node:console";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { cp, lstat, mkdir, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

const root = "/work";
const cwd = join(root, "apps/shell");
const SEED_MARKER_NAME = ".morph-seed-complete";
const SEED_MARKER = join(root, SEED_MARKER_NAME);
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

function check(value, code) {
  if (!value) {
    throw new Error(code);
  }
}

function run(command, args, directory = cwd) {
  const child = spawnSync(command, args, {
    cwd: directory,
    env: process.env,
    timeout: 10 * 60_000,
    maxBuffer: 16 * 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"],
  });

  // Subprocess output can contain attacker data. Only the final artifact protocol
  // goes to stdout, and only fixed stage/error codes go to stderr.
  check(!child.error && child.status === 0, "runner_command_failed");

  return child.stdout.toString();
}

async function nativeScan(platform) {
  const cli = join(cwd, "node_modules/expo/bin/autolinking");

  const expo = JSON.parse(
    run(process.execPath, [
      cli,
      "resolve",
      "--platform",
      platform === "ios" ? "apple" : "android",
      "--json",
    ]),
  );

  const rn = JSON.parse(
    run(process.execPath, [cli, "react-native-config", "--platform", platform, "--json"]),
  );

  const modules = expo.modules.map((module) => [module.packageName, module.packageVersion]);

  const dependencies = await Promise.all(
    Object.entries(rn.dependencies).map(async ([name, value]) => [
      name,
      JSON.parse(await readFile(join(value.root, "package.json"), "utf8")).version,
    ]),
  );

  return JSON.stringify(
    [...modules, ...dependencies].sort((a, b) => String(a[0]).localeCompare(String(b[0]))),
  );
}

async function artifacts(directory) {
  const files = [];
  let size = 0;

  async function visit(path) {
    const entries = await readdir(join(directory, path), { withFileTypes: true });

    for (const entry of entries) {
      const relative = join(path, entry.name);
      const stat = await lstat(join(directory, relative));
      check(!stat.isSymbolicLink(), "unsupported_export_entry");

      if (stat.isDirectory()) {
        await visit(relative);
      } else {
        check(stat.isFile() && stat.nlink === 1, "unsupported_export_entry");
        size += stat.size;

        check(
          stat.size <= 32 * 1024 * 1024 && size <= 64 * 1024 * 1024 && files.length < 2000,
          "export_size_limit",
        );

        files.push({
          path: relative,
          data: (await readFile(join(directory, relative))).toString("base64"),
        });
      }
    }
  }

  check((await lstat(directory)).isDirectory(), "unsupported_export_entry");
  await visit("");

  return files;
}

async function replaceUserApp() {
  await rename("/work/core/user-app/node_modules", "/work/user-app-node-modules");
  await rm("/work/core/user-app", { recursive: true });
  await cp("/snapshot", "/work/core/user-app", { recursive: true });
  await rename("/work/user-app-node-modules", "/work/core/user-app/node_modules");
}

// Jest output is untrusted (it can quote source text), so it never reaches stdout. Only a fixed
// per-file record leaves: the path the controller mounted, a status word and one bounded message.
// Jest colours its messages; turn control characters into spaces and drop the colour codes that remain.
function plain(text) {
  let out = "";

  for (const char of String(text)) {
    const code = char.codePointAt(0);
    out += code < 32 || code === 127 ? " " : char;
  }

  return out.replace(/\[[0-9;]{1,8}m/g, "").trim();
}

const TEST_FILE = /^AC([1-9]|1[0-2])-[a-z0-9-]{1,40}\.test\.tsx$/;

function testRecord(result) {
  const name = String(result.name ?? "")
    .split("/")
    .pop();

  const assertions = Array.isArray(result.assertionResults) ? result.assertionResults : [];
  const failing = assertions.filter((item) => item.status === "failed");
  const passing = assertions.filter((item) => item.status === "passed");

  // A suite that did not execute, or ran no passing test, or skipped anything, is not a pass.
  const passed =
    result.status === "passed" &&
    failing.length === 0 &&
    passing.length > 0 &&
    passing.length === assertions.length;

  const raw = failing[0]?.failureMessages?.[0] ?? result.message ?? "";

  return {
    path: `tests/${name}`,
    status: passed ? "passed" : "failed",
    message: passed ? "" : plain(raw).slice(0, 400),
  };
}

// The controller derives the runtime manifest from the shell commit and puts it next to the lock. The typecheck
// below only means something if the installed packages are exactly the ones the manifest names, so check that
// before any user code is introduced. A legacy snapshot has no manifest file and keeps the old behaviour.
async function checkRuntimeManifest(lockHash) {
  let manifest;

  try {
    manifest = JSON.parse(await readFile("/work/runtime-manifest.json", "utf8"));
  } catch (error) {
    check(error?.code === "ENOENT", "runtime_manifest_mismatch");

    return null;
  }

  check(manifest.dependencyLockHash === lockHash, "runtime_manifest_mismatch");
  const names = Object.keys(manifest.dependencies ?? {});
  check(names.length > 0, "runtime_manifest_mismatch");

  for (const name of names) {
    const installed = JSON.parse(
      await readFile(join(cwd, "node_modules", name, "package.json"), "utf8"),
    ).version;

    check(installed === manifest.dependencies[name], "runtime_manifest_mismatch");
  }

  return manifest;
}

// The test environment has no keychain: jest-expo's stand-in for expo-secure-store keeps nothing, so a screen that
// saves and reloads data could never pass a test about persistence. This trusted in-memory store behaves like the
// real module (string keys of letters, digits, ".", "-" and "_", string values) and lives for one test file; the
// after-env hook empties it before every test so tests cannot depend on each other. A test file that mocks the
// module itself (the shell's regression suite) keeps its own mock.
const SECURE_STORE_MOCK = `
const store = new Map();
const key = (value) => {
  if (typeof value !== "string" || !/^[\\w.-]+$/.test(value)) {
    throw new Error("Invalid key provided to SecureStore.");
  }
  return value;
};
const text = (value) => {
  if (typeof value !== "string") {
    throw new Error("Invalid value provided to SecureStore. Values must be strings.");
  }
  return value;
};
module.exports = {
  __esModule: true,
  AFTER_FIRST_UNLOCK: 0,
  AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY: 1,
  ALWAYS: 2,
  WHEN_PASSCODE_SET_THIS_DEVICE_ONLY: 3,
  ALWAYS_THIS_DEVICE_ONLY: 4,
  WHEN_UNLOCKED: 5,
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: 6,
  isAvailableAsync: async () => true,
  canUseBiometricAuthentication: () => false,
  getItemAsync: async (k) => (store.has(key(k)) ? store.get(k) : null),
  setItemAsync: async (k, v) => { store.set(key(k), text(v)); },
  deleteItemAsync: async (k) => { store.delete(key(k)); },
  getItem: (k) => (store.has(key(k)) ? store.get(k) : null),
  setItem: (k, v) => { store.set(key(k), text(v)); },
  __reset: () => store.clear(),
};
`;

// Trusted helpers for the agent's acceptance tests, written next to them by the runner (never part of the frozen
// set, so a test cannot change them). They exist because the same mistakes kept recurring when each test wrote its own
// versions: jest.spyOn on Appearance does not reach useColorScheme, handlers were looked up on host nodes that have
// none, and async loads were not awaited. The module mocks useColorScheme itself, so every test file that imports it
// controls the system color scheme through setColorScheme.
const TEST_KIT = `
import React from "react";
import { StyleSheet } from "react-native";
import { act, create } from "react-test-renderer";
import App from "../src/App";

let mockScheme = "light";
const mockListeners = new Set();
jest.mock("react-native/Libraries/Utilities/useColorScheme", () => ({
  __esModule: true,
  default: () =>
    require("react").useSyncExternalStore(
      (listener) => {
        mockListeners.add(listener);
        return () => mockListeners.delete(listener);
      },
      () => mockScheme,
    ),
}));

beforeEach(() => { mockScheme = "light"; });

// Works before mounting and while the app is mounted: a mounted app re-renders with the new scheme.
export function setColorScheme(scheme) {
  mockScheme = scheme;
  act(() => { mockListeners.forEach((listener) => listener()); });
}

export async function flush(ticks = 4) {
  for (let i = 0; i < ticks; i++) await act(async () => { await Promise.resolve(); });
}

export async function mountApp() {
  let renderer;
  await act(async () => { renderer = create(<App />); });
  await flush();
  return renderer;
}

const byId = (r, id) => r.root.findAll((n) => n.props.testID === id);

export function has(r, id) { return byId(r, id).length > 0; }

export async function press(r, id) {
  const node = byId(r, id).find((n) => typeof n.props.onPress === "function");
  if (!node) throw new Error("press: no pressable element with testID " + id);
  // A disabled control ignores a press, as it does on a device.
  if (!node.props.disabled && !(node.props.accessibilityState && node.props.accessibilityState.disabled)) {
    await act(async () => { node.props.onPress({ nativeEvent: {} }); });
  }
  await flush();
}

export async function typeText(r, id, text) {
  const node = byId(r, id).find((n) => typeof n.props.onChangeText === "function");
  if (!node) throw new Error("typeText: no text input with testID " + id);
  await act(async () => { node.props.onChangeText(text); });
  await flush();
}

const collect = (n) => (typeof n === "string" ? n : (n.children || []).map(collect).join(""));

export function textOf(r, id) {
  const node = byId(r, id)[0];
  return node ? collect(node) : "";
}

export function backgroundOf(r, id) {
  for (const node of byId(r, id)) {
    const style = StyleSheet.flatten(node.props.style);
    if (style && style.backgroundColor) return String(style.backgroundColor);
  }
  return "";
}

export function colorOf(r, id) {
  for (const node of byId(r, id)) {
    const style = StyleSheet.flatten(node.props.style);
    if (style && style.color) return String(style.color);
  }
  return "";
}
`;

const AFTER_ENV = `
beforeEach(() => {
  // A test file may mock the module itself (the shell's own suite does); then there is nothing of ours to empty.
  const store = require("expo-secure-store");

  if (store && typeof store.__reset === "function") {
    store.__reset();
  }
});
`;

// Run from the shell project so its jest-expo preset and dependencies resolve; the given directory is the only
// root, and the few packages the candidate's imports reach are mapped to the shell's installed copies.
async function runJest(rootDirectory, testMatch) {
  const shell = join(root, "apps/shell/node_modules");
  const setup = join(root, "apps/shell/jest.setup.js");

  const mocks = "/work/runner-mocks";
  await mkdir(mocks, { recursive: true });
  await writeFile(join(mocks, "expo-secure-store.cjs"), SECURE_STORE_MOCK);
  await writeFile(join(mocks, "after-env.cjs"), AFTER_ENV);

  const config = {
    watchman: false,
    rootDir: join(root, "apps/shell"),
    roots: [rootDirectory],
    preset: "jest-expo",
    // Trusted shell setup belongs to the pinned commit; older shells may not have one.
    setupFiles: existsSync(setup) ? [setup] : [],
    setupFilesAfterEnv: [join(mocks, "after-env.cjs")],
    testMatch,
    moduleNameMapper: {
      "^react$": join(shell, "react"),
      "^react-native$": join(shell, "react-native"),
      "^react-test-renderer$": join(shell, "react-test-renderer"),
      "^@babel/runtime/(.*)$": join(shell, "@babel/runtime/$1"),
      "^expo/(.*)$": join(shell, "expo/$1"),
      // The user-app peer can resolve a second pnpm copy; it must share the trusted handler mock.
      "^expo-secure-store$": join(mocks, "expo-secure-store.cjs"),
      "^expo-notifications$": join(shell, "expo-notifications"),
      "^expo-notifications/(.*)$": join(shell, "expo-notifications/$1"),
    },
  };

  await writeFile("/work/jest.config.json", JSON.stringify(config));
  const output = "/work/jest-result.json";
  await rm(output, { force: true });

  // Output is discarded; the --json file is the only channel and is reduced to fixed records by the callers.
  spawnSync(
    process.execPath,
    [
      join(shell, "jest/bin/jest.js"),
      "--config",
      "/work/jest.config.json",
      "--runInBand",
      "--ci",
      "--json",
      `--outputFile=${output}`,
    ],
    {
      cwd: join(root, "apps/shell"),
      env: process.env,
      timeout: 150_000,
      stdio: ["ignore", "ignore", "ignore"],
    },
  );

  try {
    const parsed = JSON.parse(await readFile(output, "utf8"));

    return Array.isArray(parsed.testResults) ? parsed.testResults : [];
  } catch {
    return null;
  }
}

async function testPhase() {
  await replaceUserApp();
  const target = "/work/core/user-app/tests";
  await mkdir(target, { recursive: true });

  for (const entry of await readdir("/tests")) {
    check(TEST_FILE.test(entry), "invalid_test_file");
    await cp(join("/tests", entry), join(target, entry));
  }

  await writeFile(join(target, "morph-test-kit.tsx"), TEST_KIT);

  const results = await runJest(join(root, "core/user-app/tests"), ["**/tests/*.test.tsx"]);

  if (!results) {
    return { error: "tests_not_run" };
  }

  return { files: results.map(testRecord).filter((item) => TEST_FILE.test(item.path.slice(6))) };
}

// Type-aware lint with the shell's own config (never the candidate's). Messages can quote source, so like the
// compiler output they are bounded diagnostics for the repair loop and nothing else.
function lintCandidate() {
  const cwdUserApp = join(root, "core/user-app");

  const lint = spawnSync(
    process.execPath,
    [
      join(cwdUserApp, "node_modules/eslint/bin/eslint.js"),
      "--config",
      join(root, "packages/config-eslint/user-app-checks.js"),
      "--format",
      "json",
      "src",
    ],
    {
      cwd: cwdUserApp,
      env: process.env,
      timeout: 120_000,
      maxBuffer: 4 * 1024 * 1024,
      stdio: ["ignore", "pipe", "pipe"],
    },
  );

  check(!lint.error && (lint.status === 0 || lint.status === 1), "lint_process_failed");
  const files = JSON.parse(lint.stdout.toString());
  check(Array.isArray(files), "lint_process_failed");
  const lines = [];

  for (const file of files) {
    for (const message of file.messages ?? []) {
      if (message.severity === 2) {
        lines.push(
          `${String(file.filePath).replace(cwdUserApp + "/", "")}:${message.line}:${message.column} ${message.ruleId} ${plain(message.message).slice(0, 300)}`,
        );
      }
    }
  }

  return lines.length ? lines.join("\n").slice(0, 8000) : null;
}

// The versioned regression suite from the shell commit. A suite that did not run, ran nothing, or skipped
// anything is a failure, exactly as for the agent's own tests.
async function regressionSuite() {
  const results = await runJest(join(root, "apps/shell/regression"), [
    "**/regression/*.test.{ts,tsx}",
  ]);

  if (!results || results.length === 0) {
    return "regression suite did not run";
  }

  const failed = results.map(testRecord).filter((item) => item.status !== "passed");

  return failed.length
    ? failed
        .map((item) => `${item.path.slice(6)}: ${item.message}`)
        .join("\n")
        .slice(0, 8000)
    : null;
}

try {
  check(process.versions.node === "24.22.2", "node_pin_mismatch");
  const [phase, platform] = process.argv.slice(2);
  check(["ios", "android"].includes(platform), "invalid_platform");

  if (phase === "install") {
    await cp("/input", root, { recursive: true });
    await mkdir("/work/home", { recursive: true });
    run("pnpm", ["install", "--frozen-lockfile", "--ignore-scripts"], root);
    // Written last: a seed without it was interrupted and must not be copied.
    await writeFile(SEED_MARKER, "1");
    console.log(JSON.stringify({ installed: true }));
  } else if (phase === "clone") {
    // Offline: the controller mounts a finished install (see ensureSeed) read-only at /seed. -a keeps the relative
    // symlinks and hard links pnpm's node_modules depends on.
    check(existsSync(join("/seed", SEED_MARKER_NAME)), "seed_incomplete");
    run("cp", ["-a", "/seed/.", "/work/"], "/");
    await mkdir("/work/home", { recursive: true });
    console.log(JSON.stringify({ installed: true }));
  } else if (phase === "export") {
    const baseline = await nativeScan(platform);
    const lockHash = sha256(await readFile("/work/pnpm-lock.yaml"));
    const runtimeManifest = await checkRuntimeManifest(lockHash);
    await replaceUserApp();
    check((await nativeScan(platform)) === baseline, "native_binary_required");
    let typecheckFailed = false;

    for (const workspace of ["core/user-app", "core/shell", "apps/shell"]) {
      const checkResult = spawnSync(
        process.execPath,
        [join(root, workspace, "node_modules/typescript/bin/tsc"), "--noEmit", "--pretty", "false"],
        {
          cwd: join(root, workspace),
          env: process.env,
          timeout: 60_000,
          maxBuffer: 1024 * 1024,
          stdio: ["ignore", "pipe", "pipe"],
        },
      );

      check(!checkResult.error, "typecheck_process_failed");

      if (checkResult.status !== 0) {
        // Source-origin diagnostics are untrusted feedback, bounded and never logged by the controller.
        console.log(
          JSON.stringify({
            error: "typecheck_failed",
            diagnostics: checkResult.stdout.toString().slice(0, 8000),
          }),
        );

        typecheckFailed = true;
        break;
      }
    }

    if (typecheckFailed) {
      process.exit(0);
    }

    // Cheapest first: a lint failure should not wait for the jest run.
    const lintFailure = lintCandidate();

    if (lintFailure) {
      console.log(JSON.stringify({ error: "lint_failed", diagnostics: lintFailure }));
      process.exit(0);
    }

    const regressionFailure = await regressionSuite();

    if (regressionFailure) {
      console.log(JSON.stringify({ error: "regression_failed", diagnostics: regressionFailure }));
      process.exit(0);
    }

    const config = JSON.parse(
      run(process.execPath, [
        join(cwd, "node_modules/expo/bin/cli"),
        "config",
        "--type",
        "public",
        "--json",
      ]),
    );

    run(process.execPath, [
      join(cwd, "node_modules/expo/bin/cli"),
      "export",
      "--platform",
      platform,
      "--output-dir",
      "dist",
      "--clear",
    ]);

    check(sha256(await readFile("/work/pnpm-lock.yaml")) === lockHash, "lock_changed_during_build");

    check(
      !runtimeManifest || runtimeManifest.runtimeVersion === config.runtimeVersion,
      "runtime_manifest_mismatch",
    );

    console.log(
      JSON.stringify({
        nativeManifestHash: sha256(baseline),
        runtimeVersion: config.runtimeVersion,
        projectId: config.extra?.eas?.projectId,
        channel: config.updates?.requestHeaders?.["expo-channel-name"],
        files: await artifacts(join(cwd, "dist")),
      }),
    );
  } else if (phase === "test") {
    console.log(JSON.stringify(await testPhase()));
  } else {
    throw new Error("invalid_runner_phase");
  }
} catch {
  // Do not relay errors originating in source files/config to controller logs.
  console.error("isolated_runner_failed");
  process.exitCode = 1;
}
