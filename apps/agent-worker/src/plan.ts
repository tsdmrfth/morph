import { editablePath, type Source } from "@morph/validation";

export const PLAN_SCHEMA_VERSION = 3;

export const MAX_PLAN_BYTES = 32 * 1024;

export interface PlanFile {
  /** Path as written in the workspace, always `user-app/src/...`. */
  path: string;
  action: "create" | "modify";
}

export interface PlanCriterion {
  /** Stable ID, AC1..ACn in order, so later stages can refer to a criterion. */
  id: string;
  text: string;
  /** False for criteria a unit test cannot show (looks, animation). Only testable ones gate later checks. */
  testable: boolean;
}

export interface PlanPackage {
  name: string;
  reason: string;
}

/** An allowed library the planner chose for this change and why; the coder is told to use it. */
export interface PlanUse {
  name: string;
  reason: string;
}

/** Fixed words for why a plan is unsure; never free text, so they can be stored and shown. */
export const UNCERTAIN_REASONS = ["ambiguous_target", "missing_detail", "out_of_scope"] as const;

export type UncertainReason = (typeof UNCERTAIN_REASONS)[number];

export interface Plan {
  schemaVersion: 3;
  files: PlanFile[];
  criteria: PlanCriterion[];
  packages: PlanPackage[];
  /** Allowed imports the plan relies on. Unlike `packages`, these are never a new dependency. */
  uses: PlanUse[];
  validation: { path: "static_and_runner" };
  uncertain: { flag: boolean; reasons: UncertainReason[] };
}

/** Why a plan was rejected. A fixed word, never plan text, so it can be logged and traced. */
export type PlanInvalidReason =
  | "too_large"
  | "not_json"
  | "schema"
  | "files"
  | "path"
  | "action"
  | "criteria"
  | "packages"
  | "uses"
  | "navigation"
  | "uncertain";

/** The plan session produced something that is not a usable plan. Carries a fixed reason word only. */
export class PlanValidationError extends Error {
  readonly reason: PlanInvalidReason;

  constructor(reason: PlanInvalidReason) {
    super("agent_plan_invalid");
    this.name = "PlanValidationError";
    this.reason = reason;
  }
}

/** The plan is valid but the planner is unsure what the user wants. Carries fixed reason words only. */
export class PlanUncertainError extends Error {
  readonly reasons: readonly UncertainReason[];

  constructor(reasons: readonly UncertainReason[] = []) {
    super("agent_plan_uncertain");
    this.name = "PlanUncertainError";
    this.reasons = reasons;
  }
}

/** The plan needs a new dependency. The user cannot answer that away, so it is a failure, not a question. */
export class PlanDependencyError extends Error {
  constructor() {
    super("agent_plan_needs_dependency");
    this.name = "PlanDependencyError";
  }
}

const NAVIGATION = "@react-navigation/native";

const SCREEN_FILE = /(^|\/)(?:screens?|pages|views)\/[^/]+\.tsx$|screen\.tsx$/i;

/**
 * A change that adds a screen to an app that has (or gains) a second one must use real navigation when the
 * runtime allows it; switching screens with local state is not what the user gets from a real app.
 */
function needsNavigation(
  files: readonly PlanFile[],
  parent: readonly Pick<Source, "path">[],
  uses: readonly PlanUse[],
  allowed?: ReadonlySet<string>,
): boolean {
  if (!allowed?.has(NAVIGATION) || uses.some((item) => item.name === NAVIGATION)) {
    return false;
  }

  const created = files.filter(
    (file) => file.action === "create" && SCREEN_FILE.test(file.path.slice("user-app/".length)),
  );

  const known = parent.filter((file) => SCREEN_FILE.test(file.path)).length;

  return created.length > 0 && created.length + known >= 2;
}

const NPM_NAME = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/;

const fail = (reason: PlanInvalidReason): never => {
  throw new PlanValidationError(reason);
};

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

function text(value: unknown, max: number, reason: PlanInvalidReason): string {
  if (typeof value !== "string" || !value.trim() || value.length > max) {
    return fail(reason);
  }

  return value;
}

function list(value: unknown, min: number, max: number, reason: PlanInvalidReason): unknown[] {
  if (!Array.isArray(value) || value.length < min || value.length > max) {
    return fail(reason);
  }

  return value;
}

/** Strips at most one surrounding code fence; the rest must be a bare JSON object. */
function extractJson(raw: string): string {
  let body = raw.trim();
  const fence = /^```(?:json)?\s*\n([\s\S]*?)\n```$/.exec(body);

  if (fence) {
    body = fence[1]!.trim();
  }

  return body.startsWith("{") && body.endsWith("}") ? body : fail("not_json");
}

/**
 * Parses and checks the planner's final message. Strict on purpose: unknown keys, wrong types, bad IDs
 * or paths all reject, because the plan is model output shaped by the request and the source. `parent`
 * is the parent snapshot's sources (paths relative to `user-app/`), used to check create/modify.
 */
export function parsePlan(
  raw: string,
  parent: readonly Pick<Source, "path">[],
  /** The runtime's allowed imports. When given, every `uses` entry must be one of them. */
  allowed?: ReadonlySet<string>,
): Plan {
  if (Buffer.byteLength(raw) > MAX_PLAN_BYTES) {
    fail("too_large");
  }

  let data: unknown;

  try {
    data = JSON.parse(extractJson(raw));
  } catch (error) {
    throw error instanceof PlanValidationError ? error : new PlanValidationError("not_json");
  }

  const root = exactKeys(data, [
    "schemaVersion",
    "files",
    "criteria",
    "packages",
    "uses",
    "validation",
    "uncertain",
  ]);

  if (root.schemaVersion !== PLAN_SCHEMA_VERSION) {
    fail("schema");
  }

  const existing = new Set(parent.map((file) => file.path));
  const seen = new Set<string>();

  const files = list(root.files, 1, 20, "files").map((item): PlanFile => {
    const entry = exactKeys(item, ["path", "action"]);
    const path = text(entry.path, 240, "path");
    const relative = path.startsWith("user-app/") ? path.slice("user-app/".length) : "";

    const folded = path.toLowerCase();

    if (!relative || !editablePath(relative) || seen.has(folded)) {
      return fail("path");
    }

    seen.add(folded);

    // A new file cannot live under a path that is already a file in the parent.
    if ([...existing].some((file) => relative.startsWith(`${file}/`))) {
      return fail("path");
    }

    if (entry.action !== "create" && entry.action !== "modify") {
      return fail("action");
    }

    // modify must name a file that exists in the parent; create must not.
    if ((entry.action === "modify") !== existing.has(relative)) {
      return fail("action");
    }

    return { path, action: entry.action };
  });

  const criteria = list(root.criteria, 1, 12, "criteria").map((item, index): PlanCriterion => {
    const entry = exactKeys(item, ["id", "text", "testable"]);

    if (entry.id !== `AC${index + 1}`) {
      return fail("criteria");
    }

    if (typeof entry.testable !== "boolean") {
      return fail("criteria");
    }

    return {
      id: entry.id as string,
      text: text(entry.text, 300, "criteria"),
      testable: entry.testable,
    };
  });

  const packages = list(root.packages, 0, 10, "packages").map((item): PlanPackage => {
    const entry = exactKeys(item, ["name", "reason"]);
    const name = text(entry.name, 214, "packages");

    if (!NPM_NAME.test(name)) {
      return fail("packages");
    }

    return { name, reason: text(entry.reason, 200, "packages") };
  });

  const usedNames = new Set<string>();

  const uses = list(root.uses, 0, 10, "uses").map((item): PlanUse => {
    const entry = exactKeys(item, ["name", "reason"]);
    const name = text(entry.name, 214, "uses");

    // A library that is not allowed is a new dependency and belongs in `packages`, never here.
    if (!NPM_NAME.test(name) || usedNames.has(name) || (allowed && !allowed.has(name))) {
      return fail("uses");
    }

    usedNames.add(name);

    return { name, reason: text(entry.reason, 200, "uses") };
  });

  if (needsNavigation(files, parent, uses, allowed)) {
    fail("navigation");
  }

  const validation = exactKeys(root.validation, ["path"]);

  if (validation.path !== "static_and_runner") {
    fail("schema");
  }

  const uncertain = exactKeys(root.uncertain, ["flag", "reasons"]);

  if (typeof uncertain.flag !== "boolean") {
    fail("uncertain");
  }

  const reasons = list(uncertain.reasons, uncertain.flag ? 1 : 0, 3, "uncertain").map((reason) => {
    if (!UNCERTAIN_REASONS.includes(reason as UncertainReason)) {
      return fail("uncertain");
    }

    return reason as UncertainReason;
  });

  if (new Set(reasons).size !== reasons.length) {
    fail("uncertain");
  }

  return {
    schemaVersion: PLAN_SCHEMA_VERSION,
    files,
    criteria,
    packages,
    uses,
    validation: { path: "static_and_runner" },
    uncertain: { flag: uncertain.flag as boolean, reasons },
  };
}

/** Packages the plan lists that the runtime does not already allow; an allowed one is not a new dependency. */
export function newPackages(plan: Plan, allowed?: ReadonlySet<string>): PlanPackage[] {
  return allowed ? plan.packages.filter((item) => !allowed.has(item.name)) : plan.packages;
}

/** What stops a run from coding off this plan, if anything. Unsure comes first: a question beats a refusal. */
export function planBlock(
  plan: Plan,
  allowed?: ReadonlySet<string>,
): "uncertain" | "dependency" | undefined {
  if (plan.uncertain.flag) {
    return "uncertain";
  }

  return newPackages(plan, allowed).length > 0 ? "dependency" : undefined;
}

/** The run may code from a plan only when the planner is sure and wants no new dependency. */
export function planBlocksCoding(plan: Plan, allowed?: ReadonlySet<string>): boolean {
  return planBlock(plan, allowed) !== undefined;
}

/** Counts only: what a stored record or trace may say about a plan. */
export function planSummary(plan: Plan) {
  return {
    schemaVersion: plan.schemaVersion,
    files: plan.files.length,
    criteria: plan.criteria.length,
    testable: plan.criteria.filter((criterion) => criterion.testable).length,
    uses: plan.uses.length,
  };
}
