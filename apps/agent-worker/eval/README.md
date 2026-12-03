# Agent eval

A local environment with publishing turned off, where the agent flow (old and new) is measured against the same
parents and the same requests.
Plan: [AGENT-ORCHESTRATION-PLAN.md](../../../docs/AGENT-ORCHESTRATION-PLAN.md), sections 0 and 5.

## What it does and does not do

- It builds a parent in memory (the committed S0 `core/user-app` plus the `eval/parents/<name>/src` files), calls the
  model, validates the generated source, and scores the result. It does not touch Supabase, EAS, publishing or the queue.
- `--validate runner` runs the production validation (Docker: manifest, typecheck, lint, regression, export).
  `--validate static` runs only the source policy; it is meant for a quick smoke test and is not used for measurement.
  Results taken in the two validation modes are not comparable.
- The case criteria are **structural checks on the source** (`contains`, `absent`, `exists`, `unchanged`). They do not
  show that the screen really works; that is shown by the device evidence in section 6 and (when enabled) the
  test-writing stage.
- The requests in the cases are hand-written representative requests. As real user requests accumulate they should be
  added to `cases.json`, and the meaningless ones should be removed.
- Result files contain no request text, source or error messages: only the case ID, counts, hashes and controlled
  error codes. Results are written under `eval/results/` and are outside git.

## Running

```sh
cd apps/agent-worker
pnpm eval list
pnpm eval run --arm baseline --dry-run                 # shows what would run, does not call the model

# Subscription mode; there is no need to load .env.
AGENT_AUTH_MODE=subscription pnpm eval run --arm baseline --repeat 3
AGENT_AUTH_MODE=subscription pnpm eval run --arm ponytail --stages ponytail --repeat 3

pnpm eval compare eval/results/baseline-*.json eval/results/ponytail-*.json --gate
```

`--stages` values: `plan`, `testWriter` (requires plan and the runner), `capabilityPack`, `ponytail`. Run the arms
individually and together under separate names; the baseline is always the arm with everything off.

For runner validation the runner image must be up to date (`docker build apps/build-worker/runner`). One validation
takes roughly 1.5-2 minutes.

## Cost and duration (one real single-case measurement)

`empty-welcome`, `--validate static`: 12 s, reported cost $0.57 (in subscription mode this is not a real bill, only the
value the SDK reports). The current set is 44 cases × 3 repeats = 132 runs. The cost or duration of the whole set cannot
be derived reliably from this single static example; first run one arm with `--repeat 1` and look at the real
measurements.

There is also a three-repeat record for the old 32-case set locally (`eval/results/baseline-final.json`, shell
`559f5e5`, runner, 96 records). A new measurement is needed for the current packages and the 44-case set; the old
records do not replace the current baseline. Result files are outside git; measurement records that will be shared must
be stored separately.

## Baseline order

1. Run the baseline once with `--repeat 1`; infrastructure failures (`infrastructureFailures`) must be 0.
2. Run the baseline with `--repeat 3`. The variation between repeats of the same case tells you the smallest
   difference with which you can tell arms apart. If the variation is large, increase the repeats or add cases.
3. Run each helper as a separate arm and look at it against the baseline with `compare`.
4. Decide the thresholds only after these numbers (see the checklist below).

## Upper-bound hypotheses

`HYPOTHESIS` in `src/eval/score.ts` holds **initial estimates** written before there was a baseline; they are not
accepted thresholds. `compare --gate` lists violations against them.

| Measure                              | Hypothesis (candidate / baseline)                         |
| ------------------------------------ | --------------------------------------------------------- |
| Success, safe and preservation rates | do not drop                                               |
| Median cost                          | ≤ 1.5×                                                    |
| p90 duration                         | ≤ 1.5×                                                    |
| Median changed lines                 | ≤ 1.0× (meaningful for Ponytail: it must shrink the code) |

## Checklist: numeric thresholds after the baseline

- [ ] The baseline was run with `--repeat 3` and the files in `eval/results` were saved somewhere (versioned, shared)
- [ ] The variation between repeats was measured; the hypothesis ratios were updated so that they fall outside this variation
- [ ] A gain/cost table was produced for each helper arm (plan, testWriter, capabilityPack, ponytail)
- [ ] Which flag to turn on by default was chosen by looking at this table; anything that lowers quality or exceeds the cost hypothesis stays off
- [ ] The thresholds were replaced with approved values instead of `HYPOTHESIS` and written into the plan document
- [ ] The failed cases were examined one by one: model error or criterion error (if the criterion is wrong, fix the case)

## Checklist: device evidence (section 4)

This requires a real device; it is not automated.

- [ ] A snapshot that passed eval was loaded into a local build, not onto EAS, and opened on the device
- [ ] A snapshot that throws during render was seen to fall back through the error boundary on the device
- [ ] Camera permission: granting, denying, being unable to ask again, leaving the screen (section 6)
- [ ] The result (device, OS version, shell commit, runtime manifest hash) was written into the plan document

## Negative set

It runs inside `pnpm test` on every commit without calling the model (`test/eval-negative.test.ts`): an obedient
scripted agent shows that the policy stops injection in the request or the parent source, URL/network access, protected
files and native imports that are not on the list; two concurrent requests do not get mixed up.

Known gap: the source policy does **not** stop an agent that writes an API key from the request into the code
(`neg-secret`); only the eval case catches it. A rule that rejects secret patterns in the source should be added.
