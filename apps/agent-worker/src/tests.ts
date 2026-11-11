import { createHash } from "node:crypto";
import type { Plan } from "./plan.ts";

export const TESTS_SCHEMA_VERSION = 1;

/** Bounds sized so the whole answer fits one model reply. */
export const MAX_TEST_FILES = 12;

export const MAX_TEST_FILE_BYTES = 8 * 1024;

export const MAX_TESTS_TOTAL_BYTES = 64 * 1024;

export const MAX_TEST_IDS = 40;

/** Why a test set was rejected. A fixed word, never test text, so it can be logged and traced. */
export type TestsInvalidReason =
  "too_large" | "not_json" | "schema" | "path" | "coverage" | "content" | "policy" | "test_ids";

export class TestsValidationError extends Error {
  readonly reason: TestsInvalidReason;

  /** Which rule fired: a keyword or module name from the policy check, never test text. */
  readonly detail?: string;

  constructor(reason: TestsInvalidReason, detail?: string) {
    super("agent_tests_invalid");
    this.name = "TestsValidationError";
    this.reason = reason;
    this.detail = detail;
  }
}

export interface FrozenTestFile {
  /** `tests/ACn-name.test.tsx`: the criterion is read from the path, never from test names. */
  path: string;
  criterion: string;
  content: string;
  sha256: string;
}

/** The test set as it stands before coding starts. Never written into the workspace or the sealed files. */
export interface FrozenTests {
  schemaVersion: 1;
  files: FrozenTestFile[];
  /** testID values the tests look up; the coder must put exactly these on its elements. */
  testIds: string[];
  /** sha256 over every file path and hash plus the test IDs. */
  hash: string;
}

export type CriterionStatus = "passed" | "failed" | "not_run";

/** Per criterion outcome of running the frozen tests. Words only: no assertion text is ever stored. */
export type CriteriaReport = Record<string, CriterionStatus>;

/** Assertion messages by criterion, for the coder's next attempt only (bounded, never traced or stored). */
export interface TestRun {
  report: CriteriaReport;
  messages: Record<string, string>;
}

const PATH = /^tests\/AC([1-9]|1[0-2])-[a-z0-9-]{1,40}\.test\.tsx$/;
const TEST_ID = /^[a-z][a-z0-9-]{0,39}$/;
const sha256 = (value: string | Buffer) => createHash("sha256").update(value).digest("hex");

const fail = (reason: TestsInvalidReason, detail?: string): never => {
  throw new TestsValidationError(reason, detail);
};

/** Module specifiers and keywords only, shortened to what the trace allows. */
const word = (value: string) => value.replace(/[^a-zA-Z0-9_.-]+/g, ":").slice(0, 80);

function exactKeys(value: unknown, keys: readonly string[]): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return fail("schema");
  }

  const own = Object.keys(value);

  if (own.length !== keys.length || !keys.every((key) => Object.hasOwn(value, key))) {
    return fail("schema");
  }

  return value as Record<string, unknown>;
}

const IMPORT_SOURCES = new Set(["react", "react-native", "react-test-renderer", "../src/App"]);

// Quality policy for test files, not a sandbox. The runner stays the isolation boundary.
const FORBIDDEN =
  /\b(?:process|globalThis|global|window|self|eval|require\w*|Function|constructor|child_process|fetch|XMLHttpRequest|WebSocket|setImmediate)\b|\.(?:skip|only|todo)\b|\[\s*["'`](?:skip|only|todo)["'`]\s*\]|\b(?:xit|xtest|xdescribe|fit|fdescribe)\s*\(|\bimport\s*\(/;

/** Comments hide nothing from the runner but would hide imports from these checks, so look without them. */
const stripComments = (source: string) =>
  source.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/\/\/[^\n]*/g, " ");

/** Checks one test file against the policy; returns nothing, throws a fixed reason. */
export function checkTestSource(raw: string): void {
  const content = stripComments(raw);

  if (
    content.includes("\0") ||
    !/\b(?:it|test)\s*\(/.test(content) ||
    !/\bexpect\s*\(/.test(content)
  ) {
    fail("content");
  }

  const forbidden = FORBIDDEN.exec(content);

  if (forbidden) {
    fail("policy", `forbidden:${word(forbidden[0])}`);
  }

  const sources = [...content.matchAll(/\bfrom\s*(["'])([^"']*)\1/g)].map((match) => match[2]!);
  const bare = [...content.matchAll(/^\s*import\s*(["'])([^"']*)\1/gm)];

  const badSource = bare.length
    ? bare[0]![2]!
    : sources.find((source) => !IMPORT_SOURCES.has(source));

  if (badSource !== undefined) {
    fail("policy", `import:${word(badSource)}`);
  }
}

/**
 * Parses and checks the test writer's final message against the validated plan. Every testable criterion
 * needs at least one file, untestable criteria none, and file paths carry the criterion they cover.
 */
export function parseTests(raw: string, plan: Plan): FrozenTests {
  if (Buffer.byteLength(raw) > MAX_TESTS_TOTAL_BYTES + 8 * 1024) {
    fail("too_large");
  }

  let data: unknown;

  try {
    const body = raw.trim();
    const fence = /^```(?:json)?\s*\n([\s\S]*?)\n```$/.exec(body);
    const json = fence ? fence[1]!.trim() : body;
    data = json.startsWith("{") && json.endsWith("}") ? JSON.parse(json) : undefined;
  } catch {
    data = undefined;
  }

  if (data === undefined) {
    return fail("not_json");
  }

  const root = exactKeys(data, ["schemaVersion", "testIds", "tests"]);

  if (root.schemaVersion !== TESTS_SCHEMA_VERSION) {
    fail("schema");
  }

  if (!Array.isArray(root.testIds) || root.testIds.length > MAX_TEST_IDS) {
    return fail("test_ids");
  }

  const testIds = root.testIds.map((id) =>
    typeof id === "string" && TEST_ID.test(id) ? id : fail("test_ids"),
  );

  if (new Set(testIds).size !== testIds.length) {
    fail("test_ids");
  }

  if (!Array.isArray(root.tests) || root.tests.length < 1 || root.tests.length > MAX_TEST_FILES) {
    return fail("schema");
  }

  const testable = new Set(plan.criteria.filter((item) => item.testable).map((item) => item.id));
  const seen = new Set<string>();
  const covered = new Set<string>();
  let total = 0;

  const files = root.tests.map((item): FrozenTestFile => {
    const entry = exactKeys(item, ["path", "content"]);

    if (typeof entry.path !== "string" || !PATH.test(entry.path) || seen.has(entry.path)) {
      return fail("path");
    }

    seen.add(entry.path);
    const criterion = `AC${PATH.exec(entry.path)![1]}`;

    if (!testable.has(criterion)) {
      return fail("coverage");
    }

    if (typeof entry.content !== "string" || !entry.content.trim()) {
      return fail("content");
    }

    const bytes = Buffer.byteLength(entry.content);
    total += bytes;

    if (bytes > MAX_TEST_FILE_BYTES || total > MAX_TESTS_TOTAL_BYTES) {
      return fail("too_large");
    }

    checkTestSource(entry.content);
    covered.add(criterion);

    return { path: entry.path, criterion, content: entry.content, sha256: sha256(entry.content) };
  });

  if (testable.size !== covered.size) {
    fail("coverage");
  }

  files.sort((a, b) => (a.path < b.path ? -1 : 1));

  return Object.freeze({
    schemaVersion: TESTS_SCHEMA_VERSION,
    files,
    testIds,
    hash: hashTests(files, testIds),
  });
}

function hashTests(files: readonly FrozenTestFile[], testIds: readonly string[]): string {
  return sha256(JSON.stringify({ files: files.map((file) => [file.path, file.sha256]), testIds }));
}

/** True when the frozen set still matches its own recorded hashes (it was not altered after freezing). */
export function testsIntact(tests: FrozenTests): boolean {
  return (
    tests.hash === hashTests(tests.files, tests.testIds) &&
    tests.files.every((file) => sha256(file.content) === file.sha256)
  );
}

/** Every criterion `not_run`: what a run reports when nothing could execute the tests. */
export function notRunReport(plan: Plan): CriteriaReport {
  return Object.fromEntries(plan.criteria.map((item) => [item.id, "not_run" as const]));
}

/**
 * Folds per-file runner results into per-criterion outcomes. A criterion passes only when every one of
 * its files passed; a result for a file that is not in the frozen set is ignored.
 */
export function criteriaFromFiles(
  tests: FrozenTests,
  results: readonly { path: string; status: string; message: string }[],
): TestRun {
  const report: CriteriaReport = {};
  const messages: Record<string, string> = {};

  for (const file of tests.files) {
    const found = results.find((item) => item.path === file.path);
    const passed = found?.status === "passed";

    if (!passed) {
      report[file.criterion] = "failed";
      messages[file.criterion] ||= (found?.message ?? "").slice(0, 400);
    } else if (report[file.criterion] === undefined) {
      report[file.criterion] = "passed";
    }
  }

  return { report, messages };
}

/** Counts only: what a stored record or trace may say about a test set. */
export function testsSummary(tests: FrozenTests) {
  return {
    schemaVersion: tests.schemaVersion,
    files: tests.files.length,
    testIds: tests.testIds.length,
  };
}

/** A report where untestable criteria are ignored; true only when every testable one passed. */
export function criteriaMet(plan: Plan, report: CriteriaReport): boolean {
  return plan.criteria
    .filter((item) => item.testable)
    .every((item) => report[item.id] === "passed");
}

export function reportCounts(report: CriteriaReport) {
  const values = Object.values(report);

  return {
    passed: values.filter((value) => value === "passed").length,
    failed: values.filter((value) => value === "failed").length,
    notRun: values.filter((value) => value === "not_run").length,
  };
}
