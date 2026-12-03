import assert from "node:assert/strict";
import { test } from "node:test";
import { AgentEditError, classifyAgentDetail, failureKindOf } from "../src/failures.ts";

test("provider failure text is classified, rate limit before authentication", () => {
  assert.equal(classifyAgentDetail("Please log in again"), "authentication");
  assert.equal(classifyAgentDetail("invalid credentials"), "authentication");
  assert.equal(classifyAgentDetail("429 rate limit exceeded"), "rate_limit");
  assert.equal(classifyAgentDetail("Usage limit reached"), "execution");
  assert.equal(classifyAgentDetail("rate limit: bad token"), "rate_limit");

  assert.equal(
    classifyAgentDetail("rate limit exceeded for output tokens per minute"),
    "rate_limit",
  );

  assert.equal(classifyAgentDetail("529 overloaded_error"), "rate_limit");
  assert.equal(classifyAgentDetail("max_tokens exceeded"), "execution");
  assert.equal(classifyAgentDetail("prompt is too long: 250000 tokens"), "execution");
  assert.equal(classifyAgentDetail("401 unauthorized"), "authentication");
  assert.equal(classifyAgentDetail("Invalid API key"), "authentication");
  assert.equal(classifyAgentDetail("OAuth token has expired"), "authentication");
  assert.equal(classifyAgentDetail("authentication_error"), "authentication");
  // Real CLI / API forms.
  assert.equal(classifyAgentDetail("Invalid API key · Please run /login"), "authentication");

  assert.equal(
    classifyAgentDetail("Authentication required · Sign in again to continue"),
    "authentication",
  );

  assert.equal(classifyAgentDetail("Not logged in"), "authentication");
  assert.equal(classifyAgentDetail("ANTHROPIC_API_KEY is not set"), "authentication");
  assert.equal(classifyAgentDetail("error: invalid_token"), "authentication");
  assert.equal(classifyAgentDetail("Your access token has expired"), "authentication");
  assert.equal(classifyAgentDetail("UNAUTHENTICATED"), "authentication");
  assert.equal(classifyAgentDetail("Please log into your account"), "authentication");

  assert.equal(
    classifyAgentDetail('API Error: 529 {"type":"error","error":{"type":"overloaded_error"}}'),
    "rate_limit",
  );

  assert.equal(classifyAgentDetail("Repeated 529 Overloaded errors"), "rate_limit");

  assert.equal(
    classifyAgentDetail("Opus is experiencing high load, please use /model"),
    "rate_limit",
  );

  assert.equal(classifyAgentDetail("API Error: 500 api_error Internal server error"), "rate_limit");
  assert.equal(classifyAgentDetail("Connection error."), "rate_limit");
  assert.equal(classifyAgentDetail("Request timed out."), "rate_limit");

  assert.equal(
    classifyAgentDetail("Server is temporarily limiting requests (not your usage limit)"),
    "rate_limit",
  );

  // Quota exhaustion does not clear within a run, so both wordings are fatal.
  assert.equal(classifyAgentDetail("Claude AI usage limit reached|1731000000"), "execution");
  assert.equal(classifyAgentDetail("You've hit your limit · resets 3pm"), "execution");
  assert.equal(classifyAgentDetail("5-hour limit reached ∙ resets 3am"), "execution");
  // Numbers and paths must not be mistaken for status codes or auth.
  assert.equal(classifyAgentDetail("prompt is too long: 429 tokens"), "execution");
  assert.equal(classifyAgentDetail("TypeError at App.tsx:429:12"), "execution");
  assert.equal(classifyAgentDetail("205429 tokens used"), "execution");
  assert.equal(classifyAgentDetail("Error editing src/screens/Login.tsx"), "execution");
  assert.equal(classifyAgentDetail("LoginScreen.tsx failed to compile"), "execution");
  assert.equal(classifyAgentDetail("invalid token count in usage"), "execution");
  assert.equal(classifyAgentDetail("SyntaxError: Invalid or unexpected token"), "execution");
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

test("plan problems are their own failure class", async () => {
  const { PlanUncertainError, PlanValidationError } = await import("../src/plan.ts");
  assert.equal(failureKindOf(new PlanValidationError("schema")), "plan");
  assert.equal(failureKindOf(new PlanUncertainError()), "plan");
});
