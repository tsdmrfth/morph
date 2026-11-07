import assert from "node:assert/strict";
import { test } from "node:test";
import { AgentEditError, classifyAgentDetail, failureKindOf } from "../src/failures.ts";

test("provider failure text is classified, authentication before rate limit", () => {
  assert.equal(classifyAgentDetail("Please log in again"), "authentication");
  assert.equal(classifyAgentDetail("invalid credentials"), "authentication");
  assert.equal(classifyAgentDetail("429 rate limit exceeded"), "rate_limit");
  assert.equal(classifyAgentDetail("Usage limit reached"), "rate_limit");
  assert.equal(classifyAgentDetail("rate limit: bad token"), "authentication");
  assert.equal(classifyAgentDetail("max turns reached"), "execution");
  assert.equal(classifyAgentDetail(""), "execution");
});

test("edit errors map to failure classes; unknown errors are fatal", () => {
  assert.equal(failureKindOf(new AgentEditError("rate_limit", "x")), "transient");
  assert.equal(failureKindOf(new AgentEditError("timeout", "x")), "transient");
  assert.equal(failureKindOf(new AgentEditError("authentication", "x")), "fatal");
  assert.equal(failureKindOf(new AgentEditError("execution", "x")), "fatal");
  assert.equal(failureKindOf(new Error("boom")), "fatal");
  assert.equal(failureKindOf("string"), "fatal");
});

test("AgentEditError keeps its message and cause", () => {
  const cause = new Error("abort");
  const error = new AgentEditError("timeout", "agent_timeout_failed", { cause });

  assert.equal(error.message, "agent_timeout_failed");
  assert.equal(error.cause, cause);
  assert.ok(error instanceof Error);
});
