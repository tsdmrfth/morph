# Agent orchestration and tool integration: to-do list

Date: 7 November 2026
Status: Started (see the checkboxes below for progress).
Related document: [AGENT-TOOLING-PLAN.md](AGENT-TOOLING-PLAN.md) (the original plan; this document records the assessment made on top of it and the recommended direction).

## Decisions (conclusions from the discussion)

- What drives the flow must be a **deterministic state machine** in the worker; an LLM must not be the orchestrator.
- Instead of a Context7 runtime adapter, a **build-time capability pack** is preferred: for every native package in the shell binary, a version-locked, curated bundle of types, a short note and examples, bound to the same hash as the manifest and given to the agent read-only. Context7 is used only as a developer tool when producing packs. A runtime documentation service is considered only if the library set stops being closed.
- Instead of Spec Kit, a **structured JSON plan step** (honestly called a "plan step"). Return to Spec Kit only if eval data shows a gap.
- Ponytail: pinned-version skill and prompt content; the cheapest piece, done early.
- The validation layer (types, deprecation lint, runner, a versioned trusted test package, `passed/failed/not_run` per criterion, no publication if a mandatory check does not pass) and the manifest contract are kept as they are.
- No tool is turned on until its effect has been measured; **the eval set and a baseline are built first**.
- Clarification (asking the user a question on an ambiguous request) stands out as a product decision; it is planned as a mobile dependency.
- Best-of-N and per-file parallel coding are not the default; only if eval shows a need.
- Stages run as separate worker-level sessions, not with SDK subagents.

## Findings in the current code (apps/agent-worker)

1. `task.edit` errors (timeout, rate limit, execution) end the whole job with `agent_pipeline_failed`; only `RepairableValidationError` and static problems are retried.
2. The error class is distinguished by message string and regex (`claude.ts`, `runClaudeSession`); it is not typed.
3. `feedback` is a single string overwritten on every attempt; earlier errors and repeats are lost.
4. The Opus escalation is tied to a counter (`index < 2 ? "sonnet" : "opus"`).
5. There is no total budget; the worst case is 3 × 180 s plus 3 validations.
6. `TOOL_NAMES`, `SYSTEM_PROMPT` and `claudeOptions` are global with a single role; there is no per-stage allowlist.
7. On the positive side: the `Workspace` lives across attempts (repair builds on top of what was written earlier); `report` codes are tied to mobile progress; `edit` and `validate` can be injected.
8. There is no persistent stage state; if a job is claimed again it starts over (acceptable for now).

## To do

### 0. Evaluation (eval) set: before everything else
- [ ] 20-30 real requests, fixed parent snapshots, pass/fail criteria
- [ ] Measure completion success, preservation of existing behavior, duration, and token/cost
- [ ] Record baseline (current flow) results
- [ ] Set an upper-bound hypothesis for duration and cost
- [ ] Negative test set: a document containing prompt injection, arbitrary URLs, secret patterns, mix-ups between concurrent requests

### 1. Orchestration (apps/agent-worker)

#### PR 1: Typed results, no behavior change (code written, commit/merge pending: branch `refactor/agent-typed-failures`)
- [x] `AgentEditError` (kind: `rate_limit` | `timeout` | `authentication` | `execution`); the regex lives in one place
- [x] `Failure` union type: `policy` | `compile` | `transient` | `fatal`
- [x] `AttemptRecord` (attempt, model, stage, outcome); `attempts` is built from these records, and the `sealSnapshot` schema is extended backward-compatibly
- [x] Existing tests pass unchanged; unit tests for the classification

#### PR 2: Budget and class-based routing
- [x] A `Budget` class; the `runClaudeSession` duration becomes `min(180_000, remaining)`
- [x] Routing table: policy/compile → repair (spends an attempt); same code a 2nd time → Opus; transient → wait and retry the same stage (at most 2, spends no attempt); fatal → end; budget exhausted → `agent_budget_exhausted`
- [x] Cumulative, de-duplicated feedback (within the 8000-character limit)
- [x] The Opus decision moves into an `escalate(history)` function
- [x] Tests: transient spends no attempt, budget exhaustion is a controlled error, escalation on a repeated error
- [x] **Classification fix (Opus review finding, required before PR 2; commits `2570e77`, `e274e6b`):** in `classifyAgentDetail`, `token` is too broad; "rate limit ... output tokens per minute", "max_tokens exceeded" and "prompt is too long: N tokens" currently come out as `authentication` (fatal). Check rate_limit/overloaded (HTTP 529 → transient) first; narrow auth to: `/\b(log.?in|unauthori[sz]ed|credential|api.?key|(invalid|expired|missing)\W+(\w+\W+)?token|oauth)\b/i`. The `"rate limit: bad token"` → authentication expectation in `failures.test.ts` must be updated accordingly
- [x] The timeout conversion (`claude.ts`) cannot currently be tested; make it testable through `Budget` and an injectable `query`
- [x] Waits and upper bounds are conservative (must not increase the rate-limit load)

#### PR 3: Per-stage capability profile
- [ ] `StageProfile` (name, tools, systemPrompt, maxTurns, timeoutMs)
- [ ] `claudeOptions`, the hook and the session-start tool check are all fed from the same `profile.tools` list
- [ ] A `code` profile (exactly today's behavior) and a `plan` profile (only `list_dir`, `read_file`)
- [ ] Test: `write_file` is rejected under the `plan` profile (hook and start-up check)

#### PR 4: Run config record
- [ ] An immutable `RunConfig` (prompt version/hash, stage flags, budget, models) is pinned at the start of the request
- [ ] It is written to the `sealSnapshot` metadata and to trace events; it does not change during repair

#### Afterwards
- [ ] Plan stage: with the `plan` profile, structured JSON (files to change, acceptance criteria with fixed IDs, required packages, verification path, an ambiguity flag); a controlled error if it cannot be validated
- [ ] Test-writer stage: a session separate from the coder that does not see the code; tests are frozen before coding and never enter the OTA
- [ ] Criterion ↔ test mapping and a per-criterion `passed/failed/not_run` report; no publication if a mandatory check does not pass
- [ ] An `awaiting_user` state (DB schema and the mobile follow-up flow); until then an ambiguous request stops with an explanatory result
- [ ] Persistent stage state (an `agent_requests` column or a table) and resuming after a re-claim
- [ ] Stage transition events: internal log and mobile request status (no technical tool names)
- [ ] Error class: a plan error → only the plan stage is re-run

### 2. Runtime compatibility manifest and capability pack
- [ ] The build produces a versioned manifest (`baseShellCommit`, `runtimeVersion`, `dependencyLockHash`, platform, exact versions, native modules, build permissions, allowed import paths); the hash is bound to the build and snapshot record
- [ ] The worker verifies the match with the parent; the agent cannot change the manifest
- [ ] Legacy parent (no manifest): the current React and React Native policy; new native imports are rejected
- [ ] The import and native rules of `SYSTEM_PROMPT` are derived from the manifest
- [ ] The validator and the runner use the same manifest; typecheck dependencies match the versions
- [ ] Capability pack production (types + a short note + 2-3 working examples, version-locked, same hash as the manifest)
- [ ] Giving the pack to the agent read-only (without widening the workspace read limits)
- [ ] Positive and negative fixtures for the manifest validator

### 3. Ponytail
- [ ] Record the source, version/commit, license and file digests (the Revpact setup is the starting reference)
- [ ] The pinned content is added to the `code` profile's prompt with a version record; repair sessions receive the same version
- [ ] The permission flow, error handling, accessibility and verification cannot be dropped for brevity
- [ ] Verify the content hash at runtime
- [ ] Measure its effect in eval

### 4. Validation extension
- [ ] Type-aware lint plus deprecation rules (a TS compile alone is not enough)
- [ ] Verify the native-permission build configuration separately from the runtime permission flow
- [ ] A versioned trusted regression and native-permission test package that the agent cannot modify
- [ ] Device evidence: tied to the platform, runtime and snapshot/scenario; an old result is not valid for changed behavior
- [ ] The agent cannot change code and validation rules or the test infrastructure

### 5. Observability and rollout
- [ ] Record the skill/plan version, plan ID, check results, duration and cost/token usage; no secrets or unnecessary content in logs
- [ ] First an evaluation environment with publication off; compare the old and new flows with the same parent and requests
- [ ] A separate feature flag per tool; pin it at the start of the request; turning one off must not loosen the validation/import policy; on rollback, new requests use the previous verified flow
- [ ] Set numeric thresholds after the baseline, before controlled rollout

### 6. Delivery B: camera-enabled runtime (tied to the mobile infrastructure work)
- [ ] The camera package, platform permissions, the shell binary and the manifest bound to this build
- [ ] Scenarios of granting, denying, being unable to ask again, and leaving the screen; real-device checks
- [ ] The camera feature is added to the eval set

### 7. Open questions / later
- [ ] Should Best-of-N be tried only on the hard/Opus tier (according to eval)
- [ ] A cheaper model for planning and classification (if quality does not drop in eval)
- [ ] Per-file parallel coding for multi-screen features (according to eval)
- [ ] Small corrections to the original plan: splitting delivery A into sub-stages, adding minimum negative-test coverage to the acceptance criteria, a runtime integrity check of pinned content
- [ ] Spec Kit only if eval clearly shows a need: first a go/no-go criterion and an isolated spike

## Progress log

- 2026-11-07: The plan was recorded. PR 1 was started.
- 2026-11-07: PR 1 code completed (`src/failures.ts`, `claude.ts`, `workflow.ts`, `test/failures.test.ts`); tests 14/14, typecheck, lint and prettier clean. Note: the `Failure` union type was implemented as `FailureKind`, and `AttemptRecord` as an extension of the existing `Attempt` interface with `stage`/`failure` fields; the `outcome` strings are the same for backward compatibility. `task.edit` errors still end the job (only an `agent_edit_failed` trace was added); routing is in PR 2. Not yet committed. Next: PR 2.
- 2026-11-07: PR 1 commit `b283f9e`; fix commit after the Opus review: the `failure` trace was added to the allowlist, `agent_timeout_failed` was added to knownErrors, attempts and agent_edit_failed tests were added, and a comment was fixed. The classification regex findings were moved to PR 2 (see above). Not yet merged.
- 2026-11-07: PR 1 was merged into main with `--no-ff` (`8faca02`). The PR 2 branch is `refactor/agent-budget-routing`. The `classifyAgentDetail` fix was completed and reviewed with Opus (`2570e77`, `e274e6b`). Decisions: quota exhaustion ("usage limit reached", "hit your limit", "N-hour limit reached ... resets") is fatal (`execution`); the `rate_limit` kind now means "a retryable provider condition" (overloaded, high load, 5xx, connection error, including timeout text); a separate transient kind was not added so that the `apps/build-worker/src/trace.ts` allowlist stays unchanged; a bare 429/529 counts only with an API Error/status/HTTP hint. Next: Budget, the routing table, cumulative feedback, `escalate(history)`, tests.
- 2026-11-07: PR 2 code completed (`8647c7e`..`8966740`) and fixed after the Opus review; tests 34/34. Constants: a total budget of 15 minutes (it bounds starting sessions and waits, and does not interrupt validation in progress), a 180 s session cap, no new session when less than 30 s remains, at most 2 transient retries per run (waits of 30 s and 90 s). Opus: when the same error signature (static code cluster / TS code cluster) appears a second time, and on the last repair attempt (keeping the old behavior). An error result arriving after an abort now counts as a timeout. Only numeric fields (`remainingMs`, `retry`, `waitMs`) and `agent_budget_exhausted` were added to the trace allowlist. Known limits: feedback is measured before being embedded in the prompt, within 8000 characters; no mobile progress code is sent during a transient wait. Not yet merged.
