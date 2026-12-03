import { createHash } from "node:crypto";
import {
  MAX_STAGE_RETRIES,
  MIN_SESSION_MS,
  MAX_TRANSIENT_RETRIES,
  TRANSIENT_WAITS_MS,
} from "./budget.ts";
import { PLAN_PROFILE, TEST_PROFILE, type StageProfile } from "./profiles.ts";
import { MAX_TEST_FILES, MAX_TEST_FILE_BYTES, MAX_TESTS_TOTAL_BYTES } from "./tests.ts";
import { MODELS } from "./routing.ts";

/** Stages that may run. Later stages ship dark: a flag flips here, never mid-run. */
export interface StageFlags {
  plan: boolean;
  testWriter: boolean;
  /**
   * Hands the agent the read-only capability pack of its runtime. It is a prompt aid only: the import and
   * native policy comes from the manifest and is enforced whether this is on or off. Absent means off, and an
   * absent flag leaves the run config (and its hash) exactly as it was before the flag existed.
   */
  capabilityPack?: boolean;
  /** Adds the pinned Ponytail skill to the coding prompt. Same rule: absent means off and changes nothing. */
  ponytail?: boolean;
}

export const DEFAULT_STAGE_FLAGS: Readonly<StageFlags> = Object.freeze({
  plan: false,
  testWriter: false,
});

export interface RunConfig {
  schemaVersion: 1;
  /** The stage whose profile and prompt this run used. */
  profile: string;
  /** Readable prompt identity: profile name plus the start of the prompt hash. */
  promptVersion: string;
  /** sha256 of the profile's system prompt, so a changed prompt is a different config. */
  promptHash: string;
  stages: StageFlags;
  budget: {
    totalMs: number;
    sessionCapMs: number;
    minSessionMs: number;
    maxTransientRetries: number;
    transientWaitsMs: readonly number[];
    maxRepairAttempts: number;
  };
  models: { initial: string; escalated: string };
  /** What the session may do: turn limit and tool list (order kept). */
  session: { maxTurns: number; tools: readonly string[] };
  /** Present only when the plan stage is on, so a flag-off config (and its hash) is unchanged. */
  plan?: {
    profile: string;
    promptHash: string;
    model: string;
    maxTurns: number;
    tools: readonly string[];
    timeoutMs: number;
    /** How many times an invalid plan is asked for again before the run ends. */
    maxRetries: number;
  };
  /** Present only when the test writer is on, for the same reason. */
  testWriter?: {
    profile: string;
    promptHash: string;
    model: string;
    maxTurns: number;
    timeoutMs: number;
    maxRetries: number;
    limits: { files: number; fileBytes: number; totalBytes: number };
  };
  /** sha256 of the canonical JSON of every field above. */
  configHash: string;
}

export interface RunConfigInput {
  profile: StageProfile;
  totalMs: number;
  maxRepairAttempts: number;
  stages?: Partial<StageFlags>;
}

const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");

function deepFreeze<T>(value: T): T {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);

    for (const child of Object.values(value)) {
      deepFreeze(child);
    }
  }

  return value;
}

/**
 * Pins everything that decides how a run behaves. Built once when the request is accepted and deeply
 * frozen, so repair attempts cannot change the prompt, budget, stages or models mid-run. Holds only
 * names, numbers, flags and hashes: no request text, source or credentials.
 */
export function createRunConfig(input: RunConfigInput): Readonly<RunConfig> {
  const promptHash = sha256(input.profile.systemPrompt);

  const body = {
    schemaVersion: 1 as const,
    profile: input.profile.name,
    promptVersion: `${input.profile.name}-${promptHash.slice(0, 12)}`,
    promptHash,
    stages: {
      plan: input.stages?.plan ?? DEFAULT_STAGE_FLAGS.plan,
      testWriter: input.stages?.testWriter ?? DEFAULT_STAGE_FLAGS.testWriter,
      ...(input.stages?.capabilityPack ? { capabilityPack: true } : {}),
      ...(input.stages?.ponytail ? { ponytail: true } : {}),
    },
    budget: {
      totalMs: input.totalMs,
      sessionCapMs: input.profile.timeoutMs,
      minSessionMs: MIN_SESSION_MS,
      maxTransientRetries: MAX_TRANSIENT_RETRIES,
      transientWaitsMs: [...TRANSIENT_WAITS_MS],
      maxRepairAttempts: input.maxRepairAttempts,
    },
    models: { initial: MODELS.initial, escalated: MODELS.escalated },
    session: { maxTurns: input.profile.maxTurns, tools: [...input.profile.tools] },
    ...(input.stages?.plan
      ? {
          plan: {
            profile: PLAN_PROFILE.name,
            promptHash: sha256(PLAN_PROFILE.systemPrompt),
            model: MODELS.initial,
            maxTurns: PLAN_PROFILE.maxTurns,
            tools: [...PLAN_PROFILE.tools],
            timeoutMs: PLAN_PROFILE.timeoutMs,
            maxRetries: MAX_STAGE_RETRIES,
          },
        }
      : {}),
    ...(input.stages?.testWriter
      ? {
          testWriter: {
            profile: TEST_PROFILE.name,
            promptHash: sha256(TEST_PROFILE.systemPrompt),
            model: MODELS.initial,
            maxTurns: TEST_PROFILE.maxTurns,
            timeoutMs: TEST_PROFILE.timeoutMs,
            maxRetries: MAX_STAGE_RETRIES,
            limits: {
              files: MAX_TEST_FILES,
              fileBytes: MAX_TEST_FILE_BYTES,
              totalBytes: MAX_TESTS_TOTAL_BYTES,
            },
          },
        }
      : {}),
  };

  // Keys are inserted in a fixed order above, so this JSON is canonical for hashing.
  return deepFreeze({ ...body, configHash: sha256(JSON.stringify(body)) });
}
