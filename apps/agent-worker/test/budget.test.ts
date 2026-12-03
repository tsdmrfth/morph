import assert from "node:assert/strict";
import { test } from "node:test";
import { Budget, MIN_SESSION_MS, SESSION_CAP_MS } from "../src/budget.ts";

test("session timeout is min(cap, remaining) and never negative", () => {
  let clock = 1_000;
  const budget = new Budget(400_000, () => clock);

  assert.equal(budget.sessionTimeoutMs(), SESSION_CAP_MS);
  clock += 300_000;
  assert.equal(budget.remainingMs(), 100_000);
  assert.equal(budget.sessionTimeoutMs(), 100_000);
  clock += 900_000;
  assert.equal(budget.remainingMs(), 0);
  assert.equal(budget.sessionTimeoutMs(), 0);
});

test("canAfford requires the wait plus a minimal session", () => {
  let clock = 0;
  const budget = new Budget(100_000, () => clock);

  assert.equal(budget.canAfford(100_000 - MIN_SESSION_MS), true);
  assert.equal(budget.canAfford(100_000 - MIN_SESSION_MS + 1), false);
  clock = 100_000 - MIN_SESSION_MS;
  assert.equal(budget.canAfford(), true);
  clock += 1;
  assert.equal(budget.canAfford(), false);
});
