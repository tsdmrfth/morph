import assert from "node:assert/strict";
import { test } from "node:test";
import {
  MAX_PLAN_BYTES,
  PlanValidationError,
  parsePlan,
  planBlock,
  planBlocksCoding,
  planSummary,
} from "../src/plan.ts";

const parent = [{ path: "src/App.tsx" }, { path: "src/util.ts" }, { path: "package.json" }];

const good = () => ({
  schemaVersion: 3,
  files: [
    { path: "user-app/src/App.tsx", action: "modify" },
    { path: "user-app/src/Counter.tsx", action: "create" },
  ],
  criteria: [
    { id: "AC1", text: "A counter is shown", testable: true },
    { id: "AC2", text: "Tapping the button adds one", testable: false },
  ],
  packages: [],
  uses: [],
  validation: { path: "static_and_runner" },
  uncertain: { flag: false, reasons: [] },
});

const reasonOf = (raw: string) => {
  try {
    parsePlan(raw, parent);
  } catch (error) {
    assert.ok(error instanceof PlanValidationError);
    assert.equal(error.message, "agent_plan_invalid");

    return error.reason;
  }

  assert.fail("plan was accepted");
};

const withChange = (change: (plan: ReturnType<typeof good>) => void) => {
  const plan = good();
  change(plan);

  return JSON.stringify(plan);
};

test("a well-formed plan is accepted and summarised by counts only", () => {
  const plan = parsePlan(JSON.stringify(good()), parent);
  assert.equal(plan.files.length, 2);

  assert.deepEqual(planSummary(plan), {
    schemaVersion: 3,
    files: 2,
    criteria: 2,
    testable: 1,
    uses: 0,
  });

  assert.equal(planBlocksCoding(plan), false);
});

test("one json code fence is stripped, prose around the object is not", () => {
  const body = JSON.stringify(good());
  assert.equal(parsePlan("```json\n" + body + "\n```", parent).criteria.length, 2);
  assert.equal(reasonOf("Here is the plan: " + body), "not_json");
  assert.equal(reasonOf(body + " done"), "not_json");
  assert.equal(reasonOf("not json {"), "not_json");
  assert.equal(reasonOf(""), "not_json");
});

test("oversized output is rejected before parsing", () => {
  assert.equal(reasonOf("{" + " ".repeat(MAX_PLAN_BYTES) + "}"), "too_large");
});

test("unknown keys, missing keys and wrong versions are schema errors", () => {
  assert.equal(reasonOf(withChange((p) => Object.assign(p, { extra: 1 }))), "schema");
  assert.equal(reasonOf(withChange((p) => Object.assign(p, { schemaVersion: 1 }))), "schema");

  assert.equal(
    reasonOf(withChange((p) => Object.assign(p, { validation: { path: "x" } }))),
    "schema",
  );

  assert.equal(reasonOf('{"schemaVersion":1,"__proto__":{"a":1}}'), "schema");
  assert.equal(reasonOf("[]"), "not_json");
  assert.equal(reasonOf("{}"), "schema");
});

test("file paths must be editable user-app sources", () => {
  for (const path of [
    "src/App.tsx",
    "user-app/package.json",
    "user-app/src/../App.tsx",
    "user-app/src/.hidden.ts",
    "user-app/src/types.d.ts",
    "user-app/src/a.png",
    "/etc/passwd",
  ]) {
    const raw = withChange((p) => {
      p.files = [{ path, action: "create" }];
    });

    assert.equal(reasonOf(raw), "path", path);
  }

  assert.equal(
    reasonOf(
      withChange((p) => {
        p.files = [p.files[0]!, p.files[0]!];
      }),
    ),
    "path",
  );
});

test("modify must name an existing file and create must not", () => {
  const modifyMissing = withChange((p) => {
    p.files = [{ path: "user-app/src/New.tsx", action: "modify" }];
  });

  const createExisting = withChange((p) => {
    p.files = [{ path: "user-app/src/App.tsx", action: "create" }];
  });

  const badAction = withChange((p) => {
    p.files = [{ path: "user-app/src/App.tsx", action: "delete" as "create" }];
  });

  assert.equal(reasonOf(modifyMissing), "action");
  assert.equal(reasonOf(createExisting), "action");
  assert.equal(reasonOf(badAction), "action");
});

test("file and criteria counts are bounded", () => {
  assert.equal(
    reasonOf(
      withChange((p) => {
        p.files = [];
      }),
    ),
    "files",
  );

  assert.equal(
    reasonOf(
      withChange((p) => {
        p.files = Array.from({ length: 21 }, (_, i) => ({
          path: `user-app/src/f${i}.ts`,
          action: "create" as const,
        }));
      }),
    ),
    "files",
  );

  assert.equal(
    reasonOf(
      withChange((p) => {
        p.criteria = [];
      }),
    ),
    "criteria",
  );
});

test("criteria IDs are AC1..ACn in order and text is bounded", () => {
  const ids = (list: string[]) =>
    withChange((p) => {
      p.criteria = list.map((id) => ({ id, text: "x", testable: true }));
    });

  assert.equal(reasonOf(ids(["AC2"])), "criteria");
  assert.equal(reasonOf(ids(["AC1", "AC1"])), "criteria");
  assert.equal(reasonOf(ids(["AC2", "AC1"])), "criteria");

  assert.equal(
    reasonOf(
      withChange((p) => {
        p.criteria = [{ id: "AC1", text: "x".repeat(301), testable: true }];
      }),
    ),
    "criteria",
  );
});

test("package names must be npm names, and any package blocks coding", () => {
  const withPackage = (name: string) =>
    withChange((p) => {
      Object.assign(p, { packages: [{ name, reason: "needed" }] });
    });

  assert.equal(reasonOf(withPackage("Bad Name; rm -rf")), "packages");
  const plan = parsePlan(withPackage("@scope/pkg"), parent);
  assert.equal(planBlocksCoding(plan), true);
});

test("an uncertain plan needs a reason and blocks coding", () => {
  const flagged = (reasons: string[]) =>
    withChange((p) => {
      p.uncertain = { flag: true, reasons };
    });

  assert.equal(reasonOf(flagged([])), "uncertain");

  assert.equal(
    reasonOf(flagged(["ambiguous_target", "missing_detail", "out_of_scope", "x"])),
    "uncertain",
  );

  assert.equal(reasonOf(flagged(["ambiguous_target", "ambiguous_target"])), "uncertain");
  assert.equal(reasonOf(flagged(["the button colour is unclear"])), "uncertain");
  const plan = parsePlan(flagged(["ambiguous_target", "missing_detail"]), parent);
  assert.equal(planBlocksCoding(plan), true);
  assert.equal(planBlock(plan), "uncertain");
});

test("criteria must say whether they are testable", () => {
  assert.equal(
    reasonOf(
      withChange((p) => {
        p.criteria = [{ id: "AC1", text: "x" }];
      }),
    ),
    "schema",
  );

  assert.equal(
    reasonOf(
      withChange((p) => {
        p.criteria = [{ id: "AC1", text: "x", testable: "yes" }];
      }),
    ),
    "criteria",
  );
});

test("a needed package is a dependency block, and unsure wins over it", () => {
  const plan = (change: Record<string, unknown>) =>
    parsePlan(
      withChange((p) => Object.assign(p, change)),
      parent,
    );

  const pkg = { packages: [{ name: "left-pad", reason: "pad" }] };
  assert.equal(planBlock(plan(pkg)), "dependency");

  assert.equal(
    planBlock(plan({ ...pkg, uncertain: { flag: true, reasons: ["missing_detail"] } })),
    "uncertain",
  );

  assert.equal(planBlock(plan({})), undefined);
});

test("paths are unique ignoring case and new files cannot sit under an existing file", () => {
  const dup = withChange((p) => {
    p.files = [
      { path: "user-app/src/New.tsx", action: "create" },
      { path: "user-app/src/new.tsx", action: "create" },
    ];
  });

  const underFile = withChange((p) => {
    p.files = [{ path: "user-app/src/App.tsx/x.tsx", action: "create" }];
  });

  assert.equal(reasonOf(dup), "path");
  assert.equal(reasonOf(underFile), "path");
});
