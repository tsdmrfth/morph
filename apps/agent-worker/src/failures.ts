import { TestsValidationError } from "./tests.ts";
import { PlanDependencyError, PlanUncertainError, PlanValidationError } from "./plan.ts";

/** How an agent edit session failed. Classified once, here, instead of by callers matching strings. */
export type AgentEditErrorKind = "authentication" | "rate_limit" | "timeout" | "execution";

/** Failure classes the workflow can reason about. */
export type FailureKind = "policy" | "compile" | "transient" | "plan" | "tests" | "fatal";

export class AgentEditError extends Error {
  readonly kind: AgentEditErrorKind;

  constructor(kind: AgentEditErrorKind, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "AgentEditError";
    this.kind = kind;
  }
}

// Source paths (e.g. `screens/Login.tsx:42:7`) are not provider text; drop them before matching.
const FILE_REFERENCE = /\S+\.[cm]?[jt]sx?\b(?::\d+)*/gi;

// Quota exhaustion that will not clear within a run: retrying only burns the budget, so it is fatal.
const USAGE_EXHAUSTED =
  /usage limit reached|hit your limit|\b\d+-(?:hour|day|week) limit reached|limit reached\W+resets/i;

// Provider-side, short-lived conditions worth retrying. Bare status numbers are only trusted next to
// an API/HTTP/status cue so that token counts or `File.tsx:429:12` are not mistaken for them.
const RETRYABLE =
  /rate.?limit|overloaded|high load|(?:api error|status|http)\W*(?:429|500|502|503|504|529)\b|internal server error|api_error|connection error|request timed out|temporarily (?:unavailable|limiting)/i;

const AUTHENTICATION =
  /(?<![a-z])(?:log.?in(?:to)?|logged\W+in|unauthori[sz]ed|unauthenticated|authenticat\w*|credential\w*|api.?key|(?:invalid|expired|missing)[_\W]+(?:\w+[_\W]+)?token(?!\W+count)|token\W+(?:has\W+)?expired|oauth)(?![a-z])/i;

/**
 * Classifies provider failure text. Order matters: quota exhaustion is fatal, then retryable
 * conditions are checked before authentication so that messages mentioning "tokens" (output tokens
 * per minute, max_tokens, prompt too long) are not mistaken for authentication failures.
 * `rate_limit` doubles as the "retryable provider condition" kind (overload, 5xx, connection).
 */
export function classifyAgentDetail(detail: string): Exclude<AgentEditErrorKind, "timeout"> {
  const text = detail.replace(FILE_REFERENCE, " ");

  if (USAGE_EXHAUSTED.test(text)) {
    return "execution";
  }

  if (RETRYABLE.test(text)) {
    return "rate_limit";
  }

  if (AUTHENTICATION.test(text)) {
    return "authentication";
  }

  return "execution";
}

/** Maps an error thrown by the edit step to a failure class. Unknown errors are fatal. */
export function failureKindOf(error: unknown): FailureKind {
  if (
    error instanceof PlanValidationError ||
    error instanceof PlanUncertainError ||
    error instanceof PlanDependencyError
  ) {
    return "plan";
  }

  if (error instanceof TestsValidationError) {
    return "tests";
  }

  if (error instanceof AgentEditError) {
    return error.kind === "rate_limit" || error.kind === "timeout" ? "transient" : "fatal";
  }

  return "fatal";
}
