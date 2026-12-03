import assert from "node:assert/strict";
import { test } from "node:test";
import { parsePlan, type Plan } from "../src/plan.ts";
import {
  TestsValidationError,
  assertionForWriter,
  checkTestSource,
  criteriaFromFiles,
  criteriaMet,
  failureSignatures,
  mergeRevision,
  notRunReport,
  parseTests,
  reportCounts,
  suspectCriteria,
  testsIntact,
  weakenedCriteria,
} from "../src/tests.ts";

const plan: Plan = parsePlan(
  JSON.stringify({
    schemaVersion: 3,
    files: [{ path: "user-app/src/App.tsx", action: "modify" }],
    criteria: [
      { id: "AC1", text: "Shows a counter", testable: true },
      { id: "AC2", text: "Looks friendly", testable: false },
      { id: "AC3", text: "Button adds one", testable: true },
    ],
    packages: [],
    uses: [],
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

test("the trusted helper module is an allowed import and nothing else relative is", () => {
  const body = (from: string) =>
    `import { mountApp } from "${from}";\nit("x", async () => { expect(await mountApp()).toBeTruthy(); });`;

  assert.doesNotThrow(() => checkTestSource(body("./morph-test-kit")));
  assert.throws(() => checkTestSource(body("./other")), /agent_tests_invalid/);
  assert.throws(() => checkTestSource(body("../src/theme")), /agent_tests_invalid/);
});

test("failure signatures ignore stack frames, and only a repeat counts as suspect", () => {
  const msg = (line: number, at: string) =>
    `Error: expect(received).toBe(expected)   Expected: "a"     at Object.toBe (/work/tests/AC1-x.test.tsx:${line}:3)  ${at}`;

  const run = (message: string) => ({
    report: { AC1: "failed" as const },
    messages: { AC1: message },
  });

  const first = failureSignatures(run(msg(9, "at foo")));

  assert.deepEqual(suspectCriteria(first, run(msg(9, "at bar"))), ["AC1"]);
  assert.deepEqual(suspectCriteria(first, run(msg(12, "at foo"))), []);
  assert.deepEqual(suspectCriteria(undefined, run(msg(9, "at foo"))), []);
  assert.deepEqual(suspectCriteria({}, run("")), []);
  assert.deepEqual(failureSignatures(run("")), {});
});

test("a revision replaces only the named criteria's files", () => {
  const plan = {
    criteria: [
      { id: "AC1", text: "a", testable: true },
      { id: "AC2", text: "b", testable: true },
    ],
  } as unknown as Plan;

  const body = (name: string) => `it("${name}", () => { expect(1).toBe(1); });`;

  const frozen = parseTests(
    JSON.stringify({
      schemaVersion: 1,
      testIds: ["one"],
      tests: [
        { path: "tests/AC1-a.test.tsx", content: body("old1") },
        { path: "tests/AC2-b.test.tsx", content: body("old2") },
      ],
    }),
    plan,
  );

  const raw = JSON.stringify({
    schemaVersion: 1,
    testIds: ["two"],
    tests: [
      { path: "tests/AC1-a.test.tsx", content: body("new1") },
      { path: "tests/AC2-b.test.tsx", content: body("sneaky") },
    ],
  });

  const merged = parseTests(mergeRevision(frozen, raw, ["AC1"]), plan);
  const byPath = Object.fromEntries(merged.files.map((file) => [file.path, file.content]));

  assert.equal(byPath["tests/AC1-a.test.tsx"], body("new1"));
  assert.equal(byPath["tests/AC2-b.test.tsx"], body("old2"));
  assert.deepEqual([...merged.testIds].sort(), ["one", "two"]);
  assert.throws(() => mergeRevision(frozen, "nope", ["AC1"]), /agent_tests_invalid/);

  // A file the writer did not send back stays as it was, so a revision cannot shrink a criterion's coverage.
  const kept = parseTests(
    mergeRevision(frozen, JSON.stringify({ testIds: [], tests: [] }), ["AC1"]),
    plan,
  );

  assert.equal(kept.hash, frozen.hash);
});

test("the writer sees the matcher and the expected side, never what the app produced or a stack frame", () => {
  const message =
    'Error: expect(received).toBe(expected) // Object.is equality  Expected: "Dark"  Received: "Light"     at Object.toBe (/work/tests/AC1-x.test.tsx:9:3) at next (/work/src/App.tsx:4:1)';

  assert.equal(
    assertionForWriter(message),
    'Error: expect(received).toBe(expected) // Object.is equality Expected: "Dark"',
  );

  assert.equal(assertionForWriter(""), "");
});

test("a revision may restate a check but not drop one", () => {
  const plan = {
    criteria: [{ id: "AC1", text: "a", testable: true }],
  } as unknown as Plan;

  const make = (content: string) =>
    parseTests(
      JSON.stringify({
        schemaVersion: 1,
        testIds: [],
        tests: [{ path: "tests/AC1-a.test.tsx", content }],
      }),
      plan,
    );

  const two = make(`it("a", () => { expect(1).toBe(1); expect(2).toBe(2); });`);
  const one = make(`it("a", () => { expect(1).toBe(1); });`);
  const commented = make(`it("a", () => { expect(1).toBe(1); // expect(2).toBe(2);\n });`);

  assert.deepEqual(weakenedCriteria(two, one), ["AC1"]);
  assert.deepEqual(weakenedCriteria(two, commented), ["AC1"]);
  assert.deepEqual(weakenedCriteria(one, two), []);
  assert.deepEqual(weakenedCriteria(two, two), []);
});
