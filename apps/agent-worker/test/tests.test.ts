import assert from "node:assert/strict";
import { test } from "node:test";
import { parsePlan, type Plan } from "../src/plan.ts";
import {
  TestsValidationError,
  criteriaFromFiles,
  criteriaMet,
  notRunReport,
  parseTests,
  reportCounts,
  testsIntact,
} from "../src/tests.ts";

const plan: Plan = parsePlan(
  JSON.stringify({
    schemaVersion: 2,
    files: [{ path: "user-app/src/App.tsx", action: "modify" }],
    criteria: [
      { id: "AC1", text: "Shows a counter", testable: true },
      { id: "AC2", text: "Looks friendly", testable: false },
      { id: "AC3", text: "Button adds one", testable: true },
    ],
    packages: [],
    validation: { path: "static_and_runner" },
    uncertain: { flag: false, reasons: [] },
  }),
  [{ path: "src/App.tsx" }],
);

const body = `import React from "react";
import renderer from "react-test-renderer";
import App from "../src/App";
it("works", () => { const t = renderer.create(<App />); expect(t.toJSON()).toBeTruthy(); });`;

const good = () => ({
  schemaVersion: 1,
  testIds: ["counter", "add-button"],
  tests: [
    { path: "tests/AC1-counter.test.tsx", content: body },
    { path: "tests/AC3-add.test.tsx", content: body },
  ],
});

const reasonOf = (raw: string) => {
  try {
    parseTests(raw, plan);
  } catch (error) {
    assert.ok(error instanceof TestsValidationError);

    return error.reason;
  }

  return "accepted";
};

const withChange = (change: (value: ReturnType<typeof good>) => void) => {
  const value = good();
  change(value);

  return JSON.stringify(value);
};

test("a good test set is frozen with a hash and sorted files", () => {
  const frozen = parseTests("```json\n" + JSON.stringify(good()) + "\n```", plan);

  assert.deepEqual(
    frozen.files.map((file) => [file.path, file.criterion]),
    [
      ["tests/AC1-counter.test.tsx", "AC1"],
      ["tests/AC3-add.test.tsx", "AC3"],
    ],
  );

  assert.match(frozen.hash, /^[a-f0-9]{64}$/);
  assert.equal(testsIntact(frozen), true);
  assert.throws(() => ((frozen as { hash: string }).hash = "x"), TypeError);
});

test("not json, wrong shape and oversize are rejected with fixed words", () => {
  assert.equal(reasonOf("nope"), "not_json");
  assert.equal(reasonOf(withChange((v) => Object.assign(v, { extra: 1 }))), "schema");
  assert.equal(reasonOf(withChange((v) => Object.assign(v, { schemaVersion: 2 }))), "schema");
  assert.equal(reasonOf(withChange((v) => (v.tests = []))), "schema");
  assert.equal(reasonOf("{" + " ".repeat(80 * 1024) + "}"), "too_large");

  assert.equal(
    reasonOf(
      withChange((v) => {
        v.tests[0]!.content = body + "x".repeat(9 * 1024);
      }),
    ),
    "too_large",
  );
});

test("paths carry the criterion and must be unique tests/ACn files", () => {
  for (const path of [
    "src/AC1-a.test.tsx",
    "tests/AC1.test.tsx",
    "tests/AC13-a.test.tsx",
    "tests/../AC1-a.test.tsx",
    "tests/AC1-A.test.tsx",
  ]) {
    assert.equal(reasonOf(withChange((v) => (v.tests[0]!.path = path))), "path", path);
  }

  assert.equal(reasonOf(withChange((v) => (v.tests[1]!.path = v.tests[0]!.path))), "path");
});

test("every testable criterion needs a file and untestable ones get none", () => {
  assert.equal(reasonOf(withChange((v) => v.tests.pop())), "coverage");

  assert.equal(
    reasonOf(withChange((v) => v.tests.push({ path: "tests/AC2-look.test.tsx", content: body }))),
    "coverage",
  );

  assert.equal(
    reasonOf(withChange((v) => (v.tests[1]!.path = "tests/AC9-x.test.tsx"))),
    "coverage",
  );
});

test("test sources follow the import and call policy", () => {
  const bad: [string, string][] = [
    ["import fs from 'fs';\n" + body, "policy"],
    ["import 'react-native';\n" + body, "policy"],
    [body + "\nprocess.exit(1);", "policy"],
    [body + "\nrequire('fs');", "policy"],
    [body + "\nit.skip('x', () => {});", "policy"],
    [body + "\ndescribe.only('x', () => {});", "policy"],
    [body + "\nawait import('x');", "policy"],
    [body + "\nglobalThis.x = 1;", "policy"],
    [body + "\nfetch('http://x');", "policy"],
    ["import App from '../src/App';\nit('x', () => {});", "content"],
    ["import App from '../src/App';\nexpect(1).toBe(1);", "content"],
    ["   ", "content"],
    [body.replace('import renderer from "react-test-renderer";', 'import/**/"fs";'), "policy"],
    [body.replace("import renderer", 'import fs from/**/"fs";\nimport renderer'), "policy"],
    [body + '\njest.requireActual("fs");', "policy"],
    [body + '\n(() => 0).constructor.constructor("x")();', "policy"],
    [body + '\nit["only"]("x", () => {});', "policy"],
    [body + '\nwindow["fe" + "tch"];', "policy"],
  ];

  for (const [content, reason] of bad) {
    assert.equal(reasonOf(withChange((v) => (v.tests[0]!.content = content))), reason, content);
  }
});

test("comments neither hide a violation nor cause one", () => {
  const commented = body + "\n// process is mentioned here\n/* require('fs') */";
  assert.equal(reasonOf(withChange((v) => (v.tests[0]!.content = commented))), "accepted");
});

test("test IDs are unique lowercase words and bounded", () => {
  assert.equal(reasonOf(withChange((v) => (v.testIds = ["Bad Id"]))), "test_ids");
  assert.equal(reasonOf(withChange((v) => (v.testIds = ["a", "a"]))), "test_ids");

  assert.equal(
    reasonOf(withChange((v) => (v.testIds = Array.from({ length: 41 }, (_, i) => `id-${i}`)))),
    "test_ids",
  );

  assert.equal(reasonOf(withChange((v) => (v.testIds = []))), "accepted");
});

test("a tampered frozen set is no longer intact", () => {
  const frozen = parseTests(JSON.stringify(good()), plan);
  const copy = { ...frozen, files: frozen.files.map((file) => ({ ...file })) };
  copy.files[0]!.content += "//";
  assert.equal(testsIntact(copy), false);
});

test("reports: only passed testable criteria meet the bar; not_run never counts as passed", () => {
  assert.deepEqual(notRunReport(plan), { AC1: "not_run", AC2: "not_run", AC3: "not_run" });
  assert.equal(criteriaMet(plan, notRunReport(plan)), false);
  assert.equal(criteriaMet(plan, { AC1: "passed", AC2: "not_run", AC3: "passed" }), true);
  assert.equal(criteriaMet(plan, { AC1: "passed", AC2: "not_run", AC3: "failed" }), false);

  assert.deepEqual(reportCounts({ AC1: "passed", AC2: "not_run", AC3: "failed" }), {
    passed: 1,
    failed: 1,
    notRun: 1,
  });
});

test("file results fold into criteria: every file of a criterion must pass, strangers are ignored", () => {
  const frozen = parseTests(JSON.stringify(good()), plan);
  const [first, second] = frozen.files;
  assert.ok(first && second);

  const both = criteriaFromFiles(frozen, [
    { path: first.path, status: "passed", message: "" },
    { path: second.path, status: "passed", message: "" },
    { path: "tests/AC9-other.test.tsx", status: "failed", message: "ignored" },
  ]);

  assert.equal(both.report[first.criterion], "passed");
  assert.equal(both.report[second.criterion], "passed");
  assert.equal(Object.keys(both.report).length, new Set(frozen.files.map((f) => f.criterion)).size);

  const oneFailed = criteriaFromFiles(frozen, [
    { path: first.path, status: "failed", message: "x".repeat(900) },
  ]);

  assert.equal(oneFailed.report[first.criterion], "failed");
  assert.equal(oneFailed.messages[first.criterion]!.length, 400);
  assert.equal(oneFailed.report[second.criterion], "failed");

  const unknown = criteriaFromFiles(frozen, [{ path: first.path, status: "weird", message: "" }]);
  assert.equal(unknown.report[first.criterion], "failed");
});
