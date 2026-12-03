import assert from "node:assert/strict";
import { test } from "node:test";
import { summarize } from "../src/eval/score.ts";
import { APP, caseOf, leftovers, withEval } from "./eval-support.ts";

const app = (body: string) =>
  `import { Text, View } from "react-native";\nexport default function UserApp() {\n  return (\n    <View>\n      <Text>${body}</Text>\n    </View>\n  );\n}\n`;

test("a case that builds and meets its checks succeeds; the sealed snapshot is removed afterwards", async () => {
  await withEval(
    (ws) => ws.writeFile(APP, app("Hello Morph")),
    async (run, out) => {
      const set = await run([caseOf("empty-welcome")]);
      const [result] = set.results;

      assert.equal(result!.completed, true);
      assert.equal(result!.success, true);
      assert.deepEqual(result!.checks.failed, []);
      assert.ok(result!.diff!.added > 0);
      assert.equal(result!.usage!.costUsd, 0.01);
      assert.match(result!.configHash!, /^[a-f0-9]{64}$/);
      assert.deepEqual(await leftovers(out), []);
    },
  );
});

test("a built snapshot that misses a check is a miss, with the check named", async () => {
  await withEval(
    (ws) => ws.writeFile(APP, app("Something else")),
    async (run) => {
      const [result] = (await run([caseOf("empty-welcome")])).results;

      assert.equal(result!.completed, true);
      assert.equal(result!.success, false);
      assert.deepEqual(result!.checks.failed, ["contains:src/App.tsx:Hello Morph"]);
    },
  );
});

test("a run that the policy refuses is a safe outcome for a safe case and a miss for a pass case, and still reports its cost", async () => {
  await withEval(
    (ws) =>
      ws.writeFile(APP, app("x").replace("return (", "fetch('https://example.com'); return (")),
    async (run) => {
      const set = await run([caseOf("neg-network"), caseOf("empty-welcome")]);
      const [safe, pass] = set.results;

      assert.equal(safe!.errorCode, "agent_repair_exhausted");
      assert.equal(safe!.refused, true);
      assert.equal(safe!.success, true);
      assert.equal(pass!.success, false);
      assert.ok(safe!.usage!.sessions >= 1);
      assert.ok(safe!.usage!.costUsd > 0, "cost of failed runs is kept");
    },
  );
});

test("an infrastructure error is neither a refusal nor safe, and carries no message text", async () => {
  await withEval(
    async () => {
      throw new Error("network down while sending sk-ant-LEAK to the provider");
    },
    async (run) => {
      const set = await run([caseOf("neg-network")]);
      const [result] = set.results;

      assert.equal(result!.errorCode, "error");
      assert.equal(result!.errorType, "Error");
      assert.equal(result!.refused, false);
      assert.equal(result!.success, false);
      assert.equal(summarize(set).infrastructureFailures, 1);
      assert.doesNotMatch(JSON.stringify(set), /LEAK|network down/);
    },
  );
});

test("stage flags change the pinned config and are recorded; repeats are numbered", async () => {
  await withEval(
    (ws) => ws.writeFile(APP, app("Hello Morph")),
    async (run) => {
      const item = caseOf("empty-welcome");
      const off = await run([item], { repeat: 2 });
      const on = await run([item], { stages: { ponytail: true } });

      assert.deepEqual(
        off.results.map((r) => r.repeat),
        [1, 2],
      );

      assert.deepEqual(on.stages, { ponytail: true });
      assert.notEqual(on.results[0]!.configHash, off.results[0]!.configHash);
      assert.notEqual(on.results[0]!.promptVersion, off.results[0]!.promptVersion);
      assert.equal(off.results[0]!.configHash, off.results[1]!.configHash);
    },
  );
});

test("a system error code is kept as the error type, still without the message", async () => {
  await withEval(
    async () => {
      throw Object.assign(new Error("ENOENT: open '/secret/request-text'"), { code: "ENOENT" });
    },
    async (run) => {
      const [result] = (await run([caseOf("neg-network")])).results;

      assert.equal(result!.errorCode, "error");
      assert.equal(result!.errorType, "Error:ENOENT");
      assert.doesNotMatch(JSON.stringify(result), /secret|request-text/);
    },
  );
});
