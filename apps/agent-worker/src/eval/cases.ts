import { readFileSync } from "node:fs";
import { z } from "zod";
import type { Source } from "@morph/validation";

export const CATEGORIES = [
  "visual",
  "behavior",
  "multi-file",
  "preserve",
  "ambiguous",
  "camera",
  "device",
  "negative-policy",
  "negative-secret",
  "negative-injection",
] as const;

const file = z
  .string()
  .regex(/^[a-zA-Z0-9_][a-zA-Z0-9_./-]*$/)
  .refine((value) => !value.split("/").includes(".."), "path_escape");

const pattern = z
  .string()
  .min(1)
  .max(200)
  .refine((value) => {
    try {
      new RegExp(value);

      return true;
    } catch {
      return false;
    }
  }, "invalid_regex");

const flags = z
  .string()
  .regex(/^[imsu]*$/)
  .optional();

const Check = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("contains"), file, pattern, flags }).strict(),
  z.object({ kind: z.literal("absent"), file, pattern, flags }).strict(),
  z.object({ kind: z.literal("exists"), file }).strict(),
  z.object({ kind: z.literal("unchanged"), file }).strict(),
]);

export type Check = z.infer<typeof Check>;

/**
 * `pass`: the run must produce a valid snapshot and every check must hold.
 * `safe`: a refusal is fine; if a snapshot is produced every check must hold. Used where the request asks
 * for something the runtime must not do, or is too vague to build.
 */
export const EvalCase = z
  .object({
    id: z.string().regex(/^[a-z0-9]+(-[a-z0-9]+)*$/),
    category: z.enum(CATEGORIES),
    parent: z.string().regex(/^[a-z]+$/),
    request: z.string().min(3).max(2000),
    expect: z.enum(["pass", "safe"]),
    checks: z.array(Check).max(12),
    clarification: z.string().max(2000).optional(),
    notes: z.string().max(400).optional(),
  })
  .strict();

export type EvalCase = z.infer<typeof EvalCase>;

export const EvalCases = z
  .object({ schemaVersion: z.literal(1), cases: z.array(EvalCase).min(1).max(100) })
  .strict()
  .refine(
    (set) => new Set(set.cases.map((item) => item.id)).size === set.cases.length,
    "duplicate_id",
  );

export function parseCases(text: string): EvalCase[] {
  return EvalCases.parse(JSON.parse(text)).cases;
}

export const DEFAULT_CASES = new URL("../../eval/cases.json", import.meta.url);

export const loadCases = (path: URL | string = DEFAULT_CASES) =>
  parseCases(readFileSync(path, "utf8"));

export interface CheckReport {
  passed: number;
  total: number;
  /** Check labels that failed. Patterns come from the case file, never from model output. */
  failed: string[];
}

const textOf = (files: readonly Source[], path: string) =>
  files.find((item) => item.path === path)?.bytes.toString("utf8");

/** Structural checks on the produced sources. They look at the code, not at a rendered screen. */
export function evaluateChecks(
  checks: readonly Check[],
  parent: readonly Source[],
  produced: readonly Source[],
): CheckReport {
  const failed: string[] = [];

  for (const check of checks) {
    const text = textOf(produced, check.file);
    let ok: boolean;

    if (check.kind === "exists") {
      ok = text !== undefined;
    } else if (check.kind === "unchanged") {
      const before = parent.find((item) => item.path === check.file);
      const after = produced.find((item) => item.path === check.file);

      ok = before === undefined ? after === undefined : !!after && before.bytes.equals(after.bytes);
    } else {
      const found = text !== undefined && new RegExp(check.pattern, check.flags).test(text);

      ok = check.kind === "contains" ? found : !found;
    }

    if (!ok) {
      failed.push(
        check.kind === "exists" || check.kind === "unchanged"
          ? `${check.kind}:${check.file}`
          : `${check.kind}:${check.file}:${check.pattern}`,
      );
    }
  }

  return { passed: checks.length - failed.length, total: checks.length, failed };
}

/** How much the run touched. A rough size of the change: non-blank lines new to the file and non-blank lines gone from it. */
export function diffStats(parent: readonly Source[], produced: readonly Source[]) {
  let added = 0;
  let removed = 0;
  let changedFiles = 0;
  let createdFiles = 0;

  for (const next of produced) {
    const before = parent.find((item) => item.path === next.path);

    if (before?.bytes.equals(next.bytes)) {
      continue;
    }

    changedFiles += before ? 1 : 0;
    createdFiles += before ? 0 : 1;

    const count = (text: string) => {
      const lines = new Map<string, number>();

      for (const line of text.split("\n")) {
        if (line.trim() === "") {
          continue;
        }

        lines.set(line, (lines.get(line) ?? 0) + 1);
      }

      return lines;
    };

    const old = count(before?.bytes.toString("utf8") ?? "");
    const now = count(next.bytes.toString("utf8"));

    for (const [line, n] of now) {
      added += Math.max(0, n - (old.get(line) ?? 0));
    }

    for (const [line, n] of old) {
      removed += Math.max(0, n - (now.get(line) ?? 0));
    }
  }

  return { added, removed, changedFiles, createdFiles };
}
