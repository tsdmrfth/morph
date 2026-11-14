import assert from "node:assert/strict";
import test from "node:test";
import { missingPlannedFiles, unusedPlannedLibraries } from "../src/workflow.ts";
import { parsePlan, PlanValidationError, type Plan } from "../src/plan.ts";

const plan = {
  schemaVersion: 3,
  files: [
    { path: "user-app/src/App.tsx", action: "modify" },
    { path: "user-app/src/screens/NotesScreen.tsx", action: "create" },
    { path: "user-app/src/notesStorage.ts", action: "create" },
  ],
  criteria: [],
  packages: [],
  uses: [],
  validation: { path: "static_and_runner" },
  uncertain: { flag: false, reasons: [] },
} as Plan;

const file = (path: string) => ({ path, bytes: Buffer.from("x") });

test("planned new files that were not written are reported", () => {
  assert.deepEqual(missingPlannedFiles(plan, [file("src/App.tsx")]), [
    "user-app/src/screens/NotesScreen.tsx",
    "user-app/src/notesStorage.ts",
  ]);
});

test("nothing is missing once every planned new file exists; modify entries are never demanded", () => {
  assert.deepEqual(
    missingPlannedFiles(plan, [file("src/screens/NotesScreen.tsx"), file("src/notesStorage.ts")]),
    [],
  );
});

const allowed = new Set(["react", "react-native", "@react-navigation/native", "expo-secure-store"]);
const parent = [{ path: "src/App.tsx" }];

const raw = (uses: unknown) =>
  JSON.stringify({
    schemaVersion: 3,
    files: [{ path: "user-app/src/App.tsx", action: "modify" }],
    criteria: [{ id: "AC1", text: "Shows it", testable: true }],
    packages: [],
    uses,
    validation: { path: "static_and_runner" },
    uncertain: { flag: false, reasons: [] },
  });

test("uses must be allowed imports, unique and well formed", () => {
  const ok = parsePlan(raw([{ name: "expo-secure-store", reason: "keep notes" }]), parent, allowed);
  assert.deepEqual(ok.uses, [{ name: "expo-secure-store", reason: "keep notes" }]);
  assert.deepEqual(parsePlan(raw([]), parent, allowed).uses, []);

  for (const bad of [
    [{ name: "left-pad", reason: "x" }],
    [
      { name: "react", reason: "x" },
      { name: "react", reason: "y" },
    ],
    "react",
  ]) {
    assert.throws(
      () => parsePlan(raw(bad), parent, allowed),
      (error) => error instanceof PlanValidationError && error.reason === "uses",
    );
  }
});

test("a uses entry with an unknown key is rejected as a schema error", () => {
  assert.throws(
    () => parsePlan(raw([{ name: "react", reason: "x", extra: 1 }]), parent, allowed),
    (error) => error instanceof PlanValidationError && error.reason === "schema",
  );
});

test("a plan without the uses key is rejected", () => {
  const value = JSON.parse(raw([]));
  delete value.uses;

  assert.throws(
    () => parsePlan(JSON.stringify(value), parent, allowed),
    (error) => error instanceof PlanValidationError && error.reason === "schema",
  );
});

test("planned libraries that no source imports are reported", () => {
  const withUses = parsePlan(
    raw([
      { name: "@react-navigation/native", reason: "move between screens" },
      { name: "expo-secure-store", reason: "keep notes" },
    ]),
    parent,
    allowed,
  );

  const source = (path: string, text: string) => ({ path, bytes: Buffer.from(text) });

  assert.deepEqual(
    unusedPlannedLibraries(withUses, [
      source(
        "src/App.tsx",
        `import { useState } from "react";\nimport * as S from "expo-secure-store";`,
      ),
    ]),
    ["@react-navigation/native"],
  );

  assert.deepEqual(
    unusedPlannedLibraries(withUses, [
      source("src/App.tsx", `import { NavigationContainer } from "@react-navigation/native";`),
      source("src/store.ts", `export { getItemAsync } from "expo-secure-store";`),
    ]),
    [],
  );
});

test("a case-only difference in a planned file name is not missing", () => {
  assert.deepEqual(
    missingPlannedFiles(plan, [file("src/screens/notesscreen.tsx"), file("src/NotesStorage.ts")]),
    [],
  );
});

test("type-only imports count, and imports inside comments or strings are not relied on", () => {
  const used = parsePlan(
    raw([{ name: "@react-navigation/native", reason: "screens" }]),
    parent,
    allowed,
  );

  const source = (text: string) => [{ path: "src/App.tsx", bytes: Buffer.from(text) }];

  assert.deepEqual(
    unusedPlannedLibraries(used, source(`import type { X } from "@react-navigation/native";`)),
    [],
  );

  assert.deepEqual(
    unusedPlannedLibraries(
      used,
      source(`import {\n  A,\n  B,\n} from "@react-navigation/native/lib";`),
    ),
    [],
  );

  assert.deepEqual(unusedPlannedLibraries(used, source(`const x = 1;`)), [
    "@react-navigation/native",
  ]);
});

test("without an allowed set no name is rejected for being unknown, and a bad name always is", () => {
  assert.equal(parsePlan(raw([{ name: "left-pad", reason: "x" }]), parent).uses.length, 1);

  assert.throws(
    () => parsePlan(raw([{ name: "Not A Package", reason: "x" }]), parent),
    (error) => error instanceof PlanValidationError && error.reason === "uses",
  );

  assert.throws(
    () => parsePlan(raw([{ name: "react/jsx-runtime", reason: "x" }]), parent, allowed),
    (error) => error instanceof PlanValidationError && error.reason === "uses",
  );
});

test("a new screen in an app with another screen must use navigation when the runtime allows it", () => {
  const withScreen = (uses: unknown[], files: { path: string; action: string }[]) =>
    JSON.stringify({
      schemaVersion: 3,
      files,
      criteria: [{ id: "AC1", text: "Shows it", testable: true }],
      packages: [],
      uses,
      validation: { path: "static_and_runner" },
      uncertain: { flag: false, reasons: [] },
    });

  const files = [
    { path: "user-app/src/App.tsx", action: "modify" },
    { path: "user-app/src/screens/NotesScreen.tsx", action: "create" },
  ];

  const twoScreens = [{ path: "src/App.tsx" }, { path: "src/screens/HomeScreen.tsx" }];

  assert.throws(
    () => parsePlan(withScreen([], files), twoScreens, allowed),
    (error) => error instanceof PlanValidationError && error.reason === "navigation",
  );

  // One screen only, no navigation allowed, or navigation chosen: all fine.
  assert.ok(parsePlan(withScreen([], files), parent, allowed));
  assert.ok(parsePlan(withScreen([], files), twoScreens, new Set(["react"])));

  assert.ok(
    parsePlan(
      withScreen([{ name: "@react-navigation/native", reason: "screens" }], files),
      twoScreens,
      allowed,
    ),
  );
});

test("only screen components count as screens, not helpers beside them", () => {
  const body = (extra: string) =>
    JSON.stringify({
      schemaVersion: 3,
      files: [{ path: `user-app/src/screens/${extra}`, action: "create" }],
      criteria: [{ id: "AC1", text: "Shows it", testable: true }],
      packages: [],
      uses: [],
      validation: { path: "static_and_runner" },
      uncertain: { flag: false, reasons: [] },
    });

  const oneScreen = [{ path: "src/screens/HomeScreen.tsx" }];

  assert.ok(parsePlan(body("notesStyles.ts"), oneScreen, allowed));
  assert.ok(parsePlan(body("index.ts"), oneScreen, allowed));

  assert.throws(
    () => parsePlan(body("NotesScreen.tsx"), oneScreen, allowed),
    (error) => error instanceof PlanValidationError && error.reason === "navigation",
  );
});
