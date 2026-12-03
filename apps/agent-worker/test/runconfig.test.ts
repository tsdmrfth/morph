import assert from "node:assert/strict";
import { test } from "node:test";
import { CODE_PROFILE, PLAN_PROFILE } from "../src/profiles.ts";
import { createRunConfig } from "../src/runconfig.ts";
import { MODELS } from "../src/routing.ts";

const input = { profile: CODE_PROFILE, totalMs: 900_000, maxRepairAttempts: 3 };

test("a run config pins prompt identity, stages, budget and models", () => {
  const config = createRunConfig(input);
  assert.equal(config.profile, "code");
  assert.match(config.promptHash, /^[a-f0-9]{64}$/);
  assert.equal(config.promptVersion, `code-${config.promptHash.slice(0, 12)}`);
  assert.deepEqual(config.stages, { plan: false, testWriter: false });
  assert.equal(config.budget.totalMs, 900_000);
  assert.equal(config.budget.maxRepairAttempts, 3);
  assert.deepEqual(config.models, { initial: MODELS.initial, escalated: MODELS.escalated });
  assert.match(config.configHash, /^[a-f0-9]{64}$/);
});

test("the same inputs give the same hash and any change gives another", () => {
  const base = createRunConfig(input).configHash;
  assert.equal(createRunConfig({ ...input }).configHash, base);
  assert.notEqual(createRunConfig({ ...input, totalMs: 1 }).configHash, base);
  assert.notEqual(createRunConfig({ ...input, maxRepairAttempts: 2 }).configHash, base);
  assert.notEqual(createRunConfig({ ...input, stages: { plan: true } }).configHash, base);
  assert.notEqual(createRunConfig({ ...input, profile: PLAN_PROFILE }).configHash, base);

  assert.notEqual(
    createRunConfig({ ...input, profile: { ...CODE_PROFILE, maxTurns: 1 } }).configHash,
    base,
  );

  assert.notEqual(
    createRunConfig({ ...input, profile: { ...CODE_PROFILE, tools: ["read_file"] } }).configHash,
    base,
  );

  assert.notEqual(
    createRunConfig({ ...input, profile: { ...CODE_PROFILE, timeoutMs: 1000 } }).configHash,
    base,
  );

  const edited = { ...CODE_PROFILE, systemPrompt: CODE_PROFILE.systemPrompt + " " };
  const changed = createRunConfig({ ...input, profile: edited });
  assert.notEqual(changed.promptHash, createRunConfig(input).promptHash);
  assert.notEqual(changed.configHash, base);
});

test("a run config is deeply frozen", () => {
  const config = createRunConfig(input) as unknown as {
    profile: string;
    stages: { plan: boolean };
    budget: { totalMs: number; transientWaitsMs: number[] };
    models: { initial: string };
  };

  assert.throws(() => (config.profile = "plan"), TypeError);
  assert.throws(() => (config.stages.plan = true), TypeError);
  assert.throws(() => (config.budget.totalMs = 1), TypeError);
  assert.throws(() => config.budget.transientWaitsMs.push(1), TypeError);
  assert.throws(() => (config.models.initial = "opus"), TypeError);
});

test("a run config holds no request text or secrets, only names, numbers, flags and hashes", () => {
  const text = JSON.stringify(createRunConfig(input));
  assert(!text.includes(CODE_PROFILE.systemPrompt.slice(0, 40)));
});

test("session cap follows the profile and undefined stage flags fall back to off", () => {
  assert.equal(createRunConfig({ ...input, profile: PLAN_PROFILE }).budget.sessionCapMs, 120_000);
  const config = createRunConfig({ ...input, stages: { plan: undefined } });
  assert.equal(config.stages.plan, false);
  assert.equal(config.configHash, createRunConfig(input).configHash);
});

// Golden values: the flag-off config must stay byte-identical when later stages are added. If this fails
// after an intentional change to the code profile or budget constants, update the literal on purpose.
test("the flag-off run config hash is pinned", () => {
  const config = createRunConfig(input);

  assert.equal(
    config.configHash,
    "8822f14c106d39bce6e5959f4a98297b315685d249c14641b2ba4531b66c9ba5",
  );

  assert.deepEqual(Object.keys(config), [
    "schemaVersion",
    "profile",
    "promptVersion",
    "promptHash",
    "stages",
    "budget",
    "models",
    "session",
    "configHash",
  ]);
});

test("the plan block exists only when the plan stage is on, and covers the plan profile", () => {
  const off = createRunConfig(input);
  assert.equal("plan" in off, false);

  const on = createRunConfig({ ...input, stages: { plan: true } });
  assert.deepEqual(on.stages, { plan: true, testWriter: false });
  assert.equal(on.plan?.profile, "plan");
  assert.deepEqual(on.plan?.tools, ["list_dir", "read_file"]);
  assert.equal(on.plan?.model, MODELS.initial);

  assert.equal(
    on.plan?.promptHash,
    createRunConfig({ ...input, profile: PLAN_PROFILE }).promptHash,
  );

  assert.equal(on.profile, "code");
  assert.notEqual(on.configHash, off.configHash);
  assert.throws(() => ((on.plan as { maxTurns: number }).maxTurns = 1), TypeError);
});

test("the plan block records the plan retry limit", () => {
  const on = createRunConfig({ ...input, stages: { plan: true } });
  assert.equal(on.plan?.maxRetries, 1);
  assert.equal("maxRetries" in on.budget, false); // budget keeps the same shape under every flag
});

test("the test writer block exists only when that stage is on and is part of the hash", () => {
  const off = createRunConfig({ ...input, stages: { plan: true } });
  assert.equal("testWriter" in off, false);

  const on = createRunConfig({ ...input, stages: { plan: true, testWriter: true } });
  assert.deepEqual(on.stages, { plan: true, testWriter: true });
  assert.equal(on.testWriter?.profile, "test_writer");
  assert.equal(on.testWriter?.model, MODELS.initial);
  assert.deepEqual(on.testWriter?.limits, { files: 12, fileBytes: 8192, totalBytes: 65536 });
  assert.match(on.testWriter!.promptHash, /^[a-f0-9]{64}$/);
  assert.notEqual(on.configHash, off.configHash);
  assert.throws(() => ((on.testWriter as { maxTurns: number }).maxTurns = 9), TypeError);
});
