import test from "node:test";
import assert from "node:assert/strict";
import { editablePath, validateSources } from "../src/index.ts";

const source = (text: string) => ({ path: "src/App.tsx", bytes: Buffer.from(text) });

const baseline = [
  source("export default function App() { return null; }"),
  { path: "package.json", bytes: Buffer.from("{}") },
];

test("local React state and preserved S0 fixture pass", () => {
  assert.deepEqual(
    validateSources(
      [
        source(
          'import { useState } from "react"; export default function App() { const [n] = useState(0); if (process.env.EXPO_PUBLIC_MORPH_TEST_CRASH === "1") throw Error(); return n; }',
        ),
        baseline[1]!,
      ],
      baseline,
    ),
    [],
  );
});

test("source boundaries reject paths and protected config changes", () => {
  for (const path of [
    "../shell.ts",
    "/src/App.tsx",
    "src/../App.tsx",
    "src/.env",
    "src/a\\b.ts",
    "node_modules/a.ts",
    "src/a.d.ts",
  ]) {
    assert.equal(editablePath(path), false);
  }

  assert.ok(
    validateSources(
      [baseline[0]!, { path: "package.json", bytes: Buffer.from('{"scripts":{"x":"attack"}}') }],
      baseline,
    ).length,
  );

  assert.ok(
    validateSources([baseline[0]!], baseline).some((i) => i.code === "protected_file_missing"),
  );
});

test("AST checks reject native, remote, dynamic and runtime escapes", () => {
  for (const text of [
    'import "node:fs"',
    'export * from "../../shell"',
    'import("react")',
    'require("fs")',
    'import { NativeModules as n } from "react-native"',
    'globalThis["fetch"]("url")',
    "process.env.SUPABASE_SECRET_KEY",
    'fetch("url")',
    'new Function("code")',
    "// @ts-nocheck\nexport {}",
    'import type { FeatureProps } from "@morph/shell-api"',
  ]) {
    assert.ok(validateSources([source(text), baseline[1]!], baseline).length, text);
  }
});

test("reflection, computed access and module-scope control flow are rejected", () => {
  for (const text of [
    'export const x = ([] as unknown[]).constructor.constructor("return this")()',
    "export const x = function () {}.constructor",
    'import * as RN from "react-native"; export const x = RN["NativeModules"]',
    'import RN from "react-native"; export const x = RN',
    'export const k = "constructor"',
    'export const x = {}["con" + "structor"]',
    'throw new Error("boot")',
    "while (true) {}",
  ]) {
    assert.ok(validateSources([source(text), baseline[1]!], baseline).length, text);
  }

  assert.deepEqual(
    validateSources(
      [source("export default function App() { const a = [1]; return a[0]; }"), baseline[1]!],
      baseline,
    ),
    [],
  );
});

test("relative imports must resolve within the complete src tree", () => {
  const files = [
    source('import { value } from "./value"; export default () => value;'),
    baseline[1]!,
    { path: "src/value.ts", bytes: Buffer.from("export const value = 1") },
  ];

  assert.deepEqual(validateSources(files, baseline), []);
  assert.ok(validateSources(files.slice(0, 2), baseline).length);
});

test("size limits, duplicates and invalid JSON fail", () => {
  assert.ok(validateSources([...baseline, baseline[0]!], baseline).length);

  assert.ok(
    validateSources([...baseline, { path: "src/data.json", bytes: Buffer.from("{") }], baseline)
      .length,
  );

  assert.ok(validateSources([source(" ".repeat(512 * 1024 + 1)), baseline[1]!], baseline).length);
});

test("compiler and lint suppression, and inline lint configuration, are rejected", () => {
  const baseline = [
    { path: "src/App.tsx", bytes: Buffer.from("export default function App() { return null; }") },
  ];

  for (const comment of [
    "// @ts-ignore",
    "// @ts-expect-error",
    "// @ts-nocheck",
    "// eslint-disable-next-line",
    "/* eslint-disable */",
    "/* eslint no-undef: 0 */",
    "/* global window */",
  ]) {
    const files = [
      {
        path: "src/App.tsx",
        bytes: Buffer.from(`${comment}\nexport default function App() { return null; }`),
      },
    ];

    assert.deepEqual(
      validateSources(files, baseline).map((issue) => issue.code),
      ["compiler_escape"],
      comment,
    );
  }
});

test("the files that define the checks are not editable by the agent", () => {
  for (const path of [
    "eslint.config.js",
    "tsconfig.json",
    "package.json",
    "src/types.d.ts",
    "jest.config.cjs",
    "regression/smoke.test.tsx",
    "../packages/config-eslint/user-app-checks.js",
  ]) {
    assert.equal(editablePath(path), false, path);
  }

  assert.equal(editablePath("src/App.tsx"), true);
});
