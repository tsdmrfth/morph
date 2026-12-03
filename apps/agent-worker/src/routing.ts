import { createHash } from "node:crypto";
import type { Attempt } from "./workflow.ts";

/** Content-free fingerprint of a compiler message: its TS error codes, else a hash with digits ignored. */
export function compileSignature(message: string): string {
  const codes = [...new Set(message.match(/\bTS\d{3,6}\b/g) ?? [])].sort();

  if (codes.length) {
    return codes.join(",");
  }

  const normalized = message.replace(/\d+/g, "#").replace(/\s+/g, " ").trim().slice(0, 500);

  return createHash("sha256").update(normalized).digest("hex").slice(0, 12);
}

/** The two models a run may use, in one place so the run config records exactly what routing can pick. */
export const MODELS = Object.freeze({ initial: "sonnet", escalated: "opus" } as const);

const key = (attempt: Attempt) => `${attempt.stage}:${attempt.signature}`;

/**
 * Chooses the model for the next repair attempt from what already failed. Sonnet first; Opus once the
 * same failure (same stage and signature) has come back a second time, and always on the final repair
 * attempt (the pre-routing behaviour, so a run is never exhausted without trying Opus). Once Opus has been
 * used it stays. Transient edit failures say nothing
 * about the model's ability and are ignored.
 */
export function escalate(
  history: readonly Attempt[],
  finalAttempt = false,
): typeof MODELS.initial | typeof MODELS.escalated {
  const repairs = history.filter(
    (attempt) =>
      (attempt.failure === "policy" || attempt.failure === "compile") && attempt.signature,
  );

  if (finalAttempt || history.some((attempt) => attempt.model === MODELS.escalated)) {
    return MODELS.escalated;
  }

  const seen = new Set<string>();

  for (const attempt of repairs) {
    if (seen.has(key(attempt))) {
      return MODELS.escalated;
    }

    seen.add(key(attempt));
  }

  return MODELS.initial;
}
