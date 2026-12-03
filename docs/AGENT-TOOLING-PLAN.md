# Morph agent tooling integration plan

Date: 7 November 2026
Status: Planned; the integration is not implemented yet.

## Goal

Add Context7, Ponytail and Spec Kit support to the agent that runs inside the worker and generates the user app's code. The aim is to understand the user's request correctly, use installed libraries correctly, and improve the existing app without unnecessary changes.

These tools run on the server. The tools themselves are never installed in the mobile app. They reduce the chance of errors; the proof that code is correct is automated checks and suitable on-device tests.

## Agreed approach

| Tool | Responsibility | How it connects to the worker |
| --- | --- | --- |
| Context7 | Find documentation and examples for the package and version in use | A worker documentation adapter that controls the queries |
| Ponytail | Make the smallest complete change that satisfies the request | Loading pinned skill instructions into the agent context |
| Spec Kit | Prepare requirements, acceptance criteria, a technical plan and tasks | The worker runs the pinned upstream flow |

The agent may import supported native libraries directly. This plan does not require putting every library behind an API such as `useMorphCapabilities`. The current import policy must, however, be extended separately for this use. The agent context and the validator use the same runtime compatibility manifest produced by the build; a package being present in the lockfile is not proof of native support.

## Current state

- `apps/agent-worker/src/claude.ts`: only the workspace `list_dir`, `read_file` and `write_file` tools are enabled; `settingSources: []` disables loading of environment settings. Tool permissions and the tool check at session start reject additional tools.
- The agent cannot change shell settings or dependencies. In the user app it can edit only the permitted source files under `src/`.
- `apps/agent-worker/src/workflow.ts`: a new session is opened for every attempt. There are three attempts in total: two Sonnet, then Opus. Static validation and isolated runner feedback are used.
- The existing per-session limits are 16 turns and 180 seconds. The budget of the new flow must be measured separately; there must be no unbounded restarting between attempts.
- `packages/validation/src/index.ts`: external package imports are currently limited to React and React Native. The tool integration alone does not open the use of native packages.
- `ParentSnapshot` carries the lockfile and the runtime identity; there is no inventory of native modules and build permissions yet.
- The workspace lets the agent read only application files and `shell-api/index.d.ts`. There is no general access to installed package types or to `node_modules`.

## Target flow

1. The user request and the parent snapshot are received.
2. Depending on the scope of the request, a short task or a detailed Spec Kit flow is prepared.
3. The required packages are compared with the target snapshot's locked dependencies and the verified runtime compatibility manifest. A missing native capability is not implemented.
4. If a library API is going to be used, documentation matching the version is fetched through the worker adapter; when needed it falls back to verified local sources.
5. The agent edits the source code with the Ponytail instructions and the prepared plan.
6. Static policy, type, lint/deprecation, behavior and export checks are run.
7. A fixable error goes back to the agent as controlled feedback. When the attempt limit is reached the request fails and no publication starts.
8. A successful snapshot is handed to the existing build and publish flow.

## Implementation steps

### 1. Pin the sources and the integration contract

- Verify the Context7 tool schemas against the service version in use.
- Record version or commit, source, license and file digests for Ponytail and Spec Kit. The Ponytail setup in Revpact can serve as the starting reference.
- Verify, in a small isolated trial, how Spec Kit installs into an existing project and how it runs in the Claude Agent SDK environment. Do not assume it is supported yet.
- Use the real Spec Kit components. Do not write only a custom planning prompt and call it a Spec Kit integration. Record which upstream steps were adapted or not used.
- Verify installing the tools in the development environment separately from the runtime agent integration.

#### Runtime compatibility contract

- The trusted build process should produce a versioned compatibility manifest together with the shell binary. The manifest contains `baseShellCommit`, `runtimeVersion`, `dependencyLockHash`, the platform, the exact versions of packages, the available native modules, the build permissions and the allowed import paths.
- Bind the manifest's hash to the trusted build and snapshot record. The worker verifies that it matches the parent; the agent can neither produce nor change the manifest.
- The package information given to the agent, the static import policy and the runner use the same manifest. Typecheck dependencies also match these versions.
- Derive the import and native-module rules of `SYSTEM_PROMPT` in `claude.ts` from the manifest. When opening native support, do not settle for changing only the validator.
- For a legacy parent without a manifest, keep the current React and React Native policy and reject new native imports. Do not open native support from a missing, modified or parent-incompatible manifest.

### 2. Connect Context7 to the agent session

- Add a controlled documentation adapter to the worker. Upstream, the adapter uses only `resolve-library-id` and `query-docs`; do not expose the raw free-text query interface of these tools to the agent. The agent may call only the bounded adapter tool. Update the allowlist, the hook and the session-start tool check together.
- The adapter input consists of permitted package, API symbol and topic identifiers. The package and version come from the manifest; for a legacy parent they come from the existing allowlist and the verified lockfile. Symbols and topics are verified against a trusted catalog or package types. The worker builds the outbound query from fixed templates; never include the agent's free text, source code or request in the query. Reject unknown inputs.
- Take the package name and exact version from the trusted parent snapshot and build record; do not rely on the agent's guess or on a documentation `latest` version alone.
- Have the worker flow verify that the required documentation was fetched before the relevant API is coded. Do not query the same documentation on every turn.
- Record the library ID, the requested version, the version scope of the documentation found, and its source. A query returning an answer is not proof of version compatibility.
- If documentation for the exact version is not found, use the installed package's type definitions and official sources matching the version. If there is not enough information, produce a controlled error.
- For this fallback, add a preparation step that extracts types and documentation from the locked dependencies. Keep the outputs, with the source hash and version, in a read-only documentation store; the adapter returns only bounded sections that belong to a permitted package. Do not open general `node_modules`, filesystem or shell access to the workspace.
- The cache key contains the package name, the exact version, the source hash and the query topic. The worker decides the addresses of official sources; do not request arbitrary URLs given by the agent. If types are not enough to explain behavior, do not continue with an unverified assumption.
- Set timeout, response-size and call-count limits. During a service outage, a local source or cache with a verified version match may be used.
- Do not send user code, the whole user request, personal data or secrets in external queries. Enforce this limit with adapter inputs and query-construction rules, not only with a prompt instruction. Treat documentation responses as untrusted data.

### 3. Add Ponytail to the working context

- Load the pinned skill content in a controlled way at session start. It must not require opening global settings or all project settings.
- Apply the principles of reusing the existing solution, keeping scope and not adding unnecessary abstraction together with the user request and the Morph rules.
- For the sake of shorter code, the permission flow, error handling, accessibility, verification or the behavior the user asked for must not be dropped.
- Repeated repair sessions also receive the same instruction version.

### 4. Adapt the Spec Kit flow to the worker

- For small visual changes use a short task and acceptance criteria; for multi-screen or native-capability changes use the requirements → plan → tasks flow. Record the classification criteria and the path taken.
- Spec outputs should cover the existing app, the behavior to change, the required packages and permissions, error states and verification tasks.
- Give each acceptance criterion a fixed identifier and map it to an automated check, a behavior test or a device test. The verification plan carries the test source, its runner and whether it is mandatory for publication. The worker verifies this mapping before coding; missing verification is never silently counted as success.
- Do not silently code an assumption when an ambiguity needs a user decision. For such a request, design the awaiting-clarification state and the mobile follow-up flow; until that support is complete, stop an ambiguous request with an explanatory result.
- Associate spec, plan and task outputs with the request and the parent snapshot ID. Do not add them to the user app's OTA sources.
- Run the upstream scripts in the worker-managed isolated workspace, without giving the agent unrestricted shell access. Restrict the needed commands one by one.
- On retries, keep the same plan and the completed work. A new session must not lose the plan; concurrent requests must not share a common active feature file.

### 5. Extend the validation and repair loop

- The existing static policy and the isolated runner stay. Type checking runs with the locked package versions.
- Add type-aware lint that turns deprecated API use into an error, and any version-specific rules needed. A TypeScript compile alone does not block deprecations.
- Verify the build configuration of native permissions separately from the runtime permission flow. Exercise cases such as granting and denying permissions with behavior tests.
- Do not claim that static checks prove all permission flows or device behavior. Supported native usage examples must be verified on a real device.
- Do not let the agent change the validation rules, the test infrastructure or the publication decision. If tests are run for generated code, run them inside the isolated runner.
- The worker owns the test infrastructure. Keep trusted regression and native-permission tests in a versioned test package that the agent cannot modify. Generate request-specific behavior tests during planning and store them as a separate test artifact; do not add them to the OTA sources. Generated tests must not replace the trusted tests.
- For each check the runner reports the criterion or test ID, the test package version, and a `passed`, `failed` or `not_run` result. If a mandatory check fails or did not run, publication is blocked. Device evidence is associated with the relevant platform, runtime and the snapshot or scenario tested; an old device result is not automatically valid for changed behavior.
- Bound the total request budget, stage budgets, documentation calls and repair attempts together. Initially keep the existing three-attempt limit; decide changes to time and turn limits from measurements.

### 6. Observability and controlled rollout

- Record the skill and Spec Kit versions used, the plan ID, documentation sources, check results, duration, and cost and token usage from the existing provider measurements.
- Do not put secrets or unnecessary user content in logs.
- Connect progress events for the new stages to the existing mobile request status; describe the work being done instead of technical tool names.
- First run it in an evaluation environment where publication is off. Compare the old and new flows with the same parent snapshots and requests; then roll it out in a controlled way.
- Use separate feature flags for the Context7 adapter, Ponytail and Spec Kit. Pin the selected flags and instruction versions at the start of the request; do not change them during repair. Turning a tool off must not loosen mandatory verification or the native import policy. A rollback selects the previously verified flow for new requests.

## Delivery stages

### A. Worker integration on the current runtime

The documentation adapter and local fallback, the Ponytail context, handing over the Spec Kit plan, verification reports and feature flags are completed. With the current React and React Native policy, simple visual changes and multi-screen features that need no new package are evaluated. The validator for the native compatibility manifest is tested with positive and negative fixtures; this stage opens no new native imports.

This delivery is complete when the common acceptance criteria below are met. Preparing a camera binary is not a prerequisite of this delivery.

### B. Native verification on a camera-enabled runtime

The mobile infrastructure work provides the camera package, the platform permissions, the shell binary and the compatibility manifest bound to that build. Once these dependencies are verified, the imports covered by the manifest are opened, and camera behavior is verified with isolated tests and real-device checks. Camera support is not opened before this delivery is complete.

## Acceptance criteria

### Common criteria (delivery A)

- In a real worker session, Context7 calls can be made through the adapter; the raw upstream tools and other unpermitted tools cannot be used by the agent.
- Negative tests verify that adapter inputs containing user code, personal data, secrets and arbitrary URLs do not turn into outbound requests. Instructions in a documentation response cannot widen tool permissions.
- It is tested that the Ponytail content is loaded with the right version into every coding and repair session.
- Plans and tasks produced from the real Spec Kit components are used in the following coding stage; no data gets mixed up between concurrent requests.
- When documentation for the exact version is not found, or Context7 is unreachable, the defined fallback or error behavior works in a real worker session; version compatibility is not assumed. A cache entry with the wrong version or source hash is not used.
- A missing or incompatible manifest does not open native imports. If a package is in the lockfile but not in the target binary's manifest, a request cannot produce a native feature.
- Negative tests show that examples of wrong API use, deprecated use, unsupported imports and incompatible runtimes are rejected by the relevant checks.
- The verification mapping of acceptance criteria and test reports are stored. A failed or unrun mandatory check blocks publication; generated tests cannot replace the trusted regression tests.
- Code that reaches the repair limit is not published. An error in the documentation or planning stage also does not fall into the publication flow uncontrolled.
- On the evaluation set of simple visual changes and multi-screen features with existing packages, completion success, preservation of existing behavior, duration and cost are recorded and compared. Numeric thresholds are decided after the initial measurement and before controlled rollout.
- Each tool can be turned on and off separately; it is tested that after a rollback the validation and import limits are preserved and the selected configuration of an in-flight request does not change.

### Native criteria (delivery B)

- The manifest of the real camera-enabled build matches the parent snapshot, the lockfile and the platform; the agent context, the validator and the runner use the same compatibility information.
- In the camera-enabled test shell, the scenarios of granting a permission, denying it, being unable to ask again and leaving the screen are verified; real-device checks are reported separately.
- The camera feature is added to the evaluation set; preservation of behavior, completion success, duration and cost are measured. The common publication blockers apply in this flow as well.

## Scope and dependencies

This plan covers the worker tools and the generation process. Installing the navigation library, choosing native packages, the required native permissions and a new shell binary are separate mobile infrastructure work. End-to-end acceptance scenarios such as the camera depend on that work.

Context7 or Spec Kit cannot add native code that is not on the device over the air. Existing correctness and security findings that come out of code review are prioritized separately; adding these tools does not mean those findings are resolved.

## References

- Context7: https://github.com/upstash/context7
- Ponytail: https://github.com/DietrichGebert/ponytail
- Spec Kit: https://github.com/github/spec-kit
- Local reference: Revpact `tools/agent-tooling/README.md` and `.agents/skills/ponytail/`.

The reference addresses are not version pins; the versions to apply will be chosen and recorded in step 1.
