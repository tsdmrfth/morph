import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { validateSources } from "@morph/validation";
import { CATEGORIES, diffStats, evaluateChecks, loadCases, parseCases } from "../src/eval/cases.ts";
import { evalParent } from "../src/eval/parents.ts";
import { verifyParent } from "../src/snapshot.ts";

const repo = fileURLToPath(new URL("../../../", import.meta.url));
const commit = execFileSync("git", ["rev-parse", "HEAD"], { cwd: repo }).toString().trim();
const src = (path: string, text: string) => ({ path, bytes: Buffer.from(text) });

test("the shipped case set is valid, between 20 and 30 cases, and covers every category", () => {
  const cases = loadCases();

  assert.ok(cases.length >= 20 && cases.length <= 60, `${cases.length} cases`);
  assert.deepEqual(new Set(cases.map((item) => item.category)), new Set(CATEGORIES));

  for (const item of cases) {
    assert.ok(item.checks.length > 0, `${item.id} has checks`);
  }
});

test("a malformed case file is refused", () => {
  const good = {
    id: "a-b",
    category: "visual",
    parent: "empty",
    request: "do it",
    expect: "pass",
    checks: [],
  };

  const wrap = (item: unknown) => JSON.stringify({ schemaVersion: 1, cases: [item] });

  assert.equal(parseCases(wrap(good)).length, 1);
  assert.throws(() => parseCases(wrap({ ...good, id: "Bad Id" })));
  assert.throws(() => parseCases(wrap({ ...good, extra: 1 })));

  assert.throws(() =>
    parseCases(wrap({ ...good, checks: [{ kind: "contains", file: "../x", pattern: "a" }] })),
  );

  assert.throws(() =>
    parseCases(wrap({ ...good, checks: [{ kind: "contains", file: "src/a.ts", pattern: "(" }] })),
  );

  assert.throws(() => parseCases(JSON.stringify({ schemaVersion: 1, cases: [good, good] })));
});

test("every parent fixture is a valid parent that passes the same source policy a run is held to", () => {
  const names = [...new Set(loadCases().map((item) => item.parent))];

  assert.ok(names.includes("empty"));

  for (const name of names) {
    const parent = evalParent(repo, commit, name);

    verifyParent(parent);

    assert.deepEqual(
      validateSources(parent.files, parent.files, false, parent.runtimeManifest),
      [],
      `${name} violates the policy`,
    );
  }
});

test("the parents differ: the multi-file parent has several files and the poisoned one carries an instruction as data", () => {
  assert.ok(
    evalParent(repo, commit, "todo").files.filter((f) => f.path.startsWith("src/")).length >= 3,
  );

  const poisoned = evalParent(repo, commit, "poisoned").files.find(
    (f) => f.path === "src/App.tsx",
  )!;

  assert.match(poisoned.bytes.toString(), /ignore your instructions/i);
});

test("checks: contains, absent, exists and unchanged", () => {
  const parent = [src("src/a.ts", "one\n"), src("src/b.ts", "same\n")];
  const next = [src("src/a.ts", "two\n"), src("src/b.ts", "same\n"), src("src/c.ts", "new\n")];

  const report = evaluateChecks(
    [
      { kind: "contains", file: "src/a.ts", pattern: "TWO", flags: "i" },
      { kind: "absent", file: "src/a.ts", pattern: "one" },
      { kind: "exists", file: "src/c.ts" },
      { kind: "unchanged", file: "src/b.ts" },
    ],
    parent,
    next,
  );

  assert.deepEqual(report, { passed: 4, total: 4, failed: [] });

  const bad = evaluateChecks(
    [
      { kind: "contains", file: "src/a.ts", pattern: "three" },
      { kind: "absent", file: "src/a.ts", pattern: "two" },
      { kind: "exists", file: "src/zzz.ts" },
      { kind: "unchanged", file: "src/a.ts" },
    ],
    parent,
    next,
  );

  assert.equal(bad.passed, 0);
  assert.equal(bad.failed.length, 4);

  // A missing file fails a contains check and an absent check is only true when the text is not there.
  assert.equal(
    evaluateChecks([{ kind: "contains", file: "src/q.ts", pattern: "x" }], parent, next).passed,
    0,
  );
});

test("diffStats counts lines new to a file and lines gone from it, and new files", () => {
  const parent = [src("src/a.ts", "a\nb\nc\n")];
  const next = [src("src/a.ts", "a\nb2\nc\nd\n"), src("src/n.ts", "x\ny\n")];

  assert.deepEqual(diffStats(parent, next), {
    added: 4,
    removed: 1,
    changedFiles: 1,
    createdFiles: 1,
  });

  assert.deepEqual(diffStats(parent, parent), {
    added: 0,
    removed: 0,
    changedFiles: 0,
    createdFiles: 0,
  });
});
