import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const config = fileURLToPath(
  new URL("../../../packages/config-eslint/user-app-checks.js", import.meta.url),
);

const eslint = fileURLToPath(new URL("../node_modules/eslint/bin/eslint.js", import.meta.url));

const TSCONFIG = JSON.stringify({
  compilerOptions: {
    strict: true,
    target: "ES2022",
    module: "ESNext",
    moduleResolution: "Bundler",
    lib: ["ES2022"],
  },
  include: ["src"],
});

/** Runs the runner's lint step (same config, same working directory convention) on a throwaway project. */
async function lint(source: string) {
  const dir = await mkdtemp(join(tmpdir(), "morph-lint-"));

  try {
    await mkdir(join(dir, "src"));
    await writeFile(join(dir, "tsconfig.json"), TSCONFIG);

    await writeFile(
      join(dir, "src/old.ts"),
      "/** @deprecated use fresh() */\nexport function stale(): number { return 1; }\nexport async function load(): Promise<void> {}\n",
    );

    await writeFile(join(dir, "src/App.ts"), source);

    const run = spawnSync(
      process.execPath,
      [eslint, "--config", config, "--format", "json", "src"],
      {
        cwd: dir,
        encoding: "utf8",
      },
    );

    assert.ok(run.status === 0 || run.status === 1, `eslint crashed: ${run.stderr.slice(0, 300)}`);

    return (JSON.parse(run.stdout) as { messages: { ruleId: string | null; severity: number }[] }[])
      .flatMap((file) => file.messages)
      .filter((message) => message.severity === 2)
      .map((message) => message.ruleId);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test("clean code passes the type-aware checks", async () => {
  assert.deepEqual(
    await lint('import { load } from "./old";\nexport async function run() { await load(); }\n'),
    [],
  );
});

test("deprecated APIs and silent promise mistakes are errors", async () => {
  assert.deepEqual(await lint('import { stale } from "./old";\nexport const value = stale();\n'), [
    "@typescript-eslint/no-deprecated",
  ]);

  assert.deepEqual(
    await lint('import { load } from "./old";\nexport function run() { load(); }\n'),
    ["@typescript-eslint/no-floating-promises"],
  );

  assert.deepEqual(await lint("export function run() { throw 'text'; }\n"), [
    "@typescript-eslint/only-throw-error",
  ]);
});

test("an inline directive cannot switch a rule off", async () => {
  const source =
    '/* eslint-disable */\nimport { stale } from "./old";\n// eslint-disable-next-line\nexport const value = stale();\n';

  assert.deepEqual(await lint(source), ["@typescript-eslint/no-deprecated"]);
});
