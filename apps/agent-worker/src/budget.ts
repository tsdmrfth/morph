/**
 * Conservative run limits. Worst case before this existed was 3 x 180 s sessions plus three validations
 * with no overall bound; the numbers below keep that shape but cap the whole run.
 */
export const TOTAL_BUDGET_MS = 15 * 60_000; // wall clock gating new sessions and waits; validation in flight is not interrupted

export const SESSION_CAP_MS = 180_000; // unchanged per-session ceiling

export const MIN_SESSION_MS = 30_000; // do not start a session that cannot plausibly finish

export const MAX_TRANSIENT_RETRIES = 2; // per run, not per attempt: never multiplies provider load

export const MAX_STAGE_RETRIES = 1; // an invalid plan or test set is asked for once more, then the run ends

export const TRANSIENT_WAITS_MS = Object.freeze([30_000, 90_000] as const); // longer than a quick retry, shorter than the cap

/** Wall-clock budget for one agent run. The clock is injectable so routing can be tested without waiting. */
export class Budget {
  readonly totalMs: number;

  private readonly now: () => number;

  private readonly startedAt: number;

  constructor(totalMs: number = TOTAL_BUDGET_MS, now: () => number = Date.now) {
    this.totalMs = totalMs;
    this.now = now;
    this.startedAt = now();
  }

  remainingMs(): number {
    return Math.max(0, this.totalMs - (this.now() - this.startedAt));
  }

  /** Timeout for the next SDK session: min(cap, remaining). */
  sessionTimeoutMs(cap: number = SESSION_CAP_MS): number {
    return Math.min(cap, this.remainingMs());
  }

  /** True when `waitMs` plus a minimally useful session still fits. */
  canAfford(waitMs: number = 0): boolean {
    return this.remainingMs() >= waitMs + MIN_SESSION_MS;
  }
}
