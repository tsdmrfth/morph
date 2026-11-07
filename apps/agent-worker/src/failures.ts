/** How an agent edit session failed. Classified once, here, instead of by callers matching strings. */
export type AgentEditErrorKind = "authentication" | "rate_limit" | "timeout" | "execution";

/** Failure classes the workflow can reason about. */
export type FailureKind = "policy" | "compile" | "transient" | "fatal";

export class AgentEditError extends Error {
  readonly kind: AgentEditErrorKind;

  constructor(kind: AgentEditErrorKind, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "AgentEditError";
    this.kind = kind;
  }
}

/** Classifies provider failure text. Order matters: authentication wins over rate limit. */
export function classifyAgentDetail(detail: string): Exclude<AgentEditErrorKind, "timeout"> {
  if (/log.?in|auth|credential|token/i.test(detail)) {
    return "authentication";
  }

  if (/rate.?limit|usage limit/i.test(detail)) {
    return "rate_limit";
  }

  return "execution";
}

/** Maps an error thrown by the edit step to a failure class. Unknown errors are fatal. */
export function failureKindOf(error: unknown): FailureKind {
  if (error instanceof AgentEditError) {
    return error.kind === "rate_limit" || error.kind === "timeout" ? "transient" : "fatal";
  }

  return "fatal";
}
