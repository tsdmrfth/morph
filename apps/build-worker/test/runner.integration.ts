// Explicit Docker acceptance test; never silently skipped when Docker is absent.
import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { docker, runnerImage, runnerTempRoot, runContainer } from "../src/runner.ts";

// The runner forwards the Expo identity, which has no built-in default; fixed test values.
process.env.EXPO_PROJECT_ID ??= "00000000-0000-4000-8000-000000000000";
process.env.EXPO_OWNER ??= "test-owner";

test("missing runner image fails closed without a host execution fallback", async () => {
  const before = process.env.MORPH_RUNNER_IMAGE;

  try {
    process.env.MORPH_RUNNER_IMAGE = `morph-missing-runner:${randomUUID()}`;
    await assert.rejects(runnerImage(), /command_failed:docker/);
  } finally {
    if (before === undefined) {
      delete process.env.MORPH_RUNNER_IMAGE;
    } else {
      process.env.MORPH_RUNNER_IMAGE = before;
    }
  }
});

test("hostile code cannot see controller env, files, sessions, processes or network; timeout kills container", async () => {
  const repo = fileURLToPath(new URL("../../../", import.meta.url));
  const root = await mkdtemp(join(await runnerTempRoot(repo), "morph-isolation-test-"));
  const input = join(root, "input");
  const secretFile = join(root, "controller-secret");
  const sentinel = randomUUID();

  const keys = [
    "SUPABASE_SECRET_KEY",
    "SUPABASE_SERVICE_ROLE_KEY",
    "EXPO_TOKEN",
    "ANTHROPIC_API_KEY",
  ];

  const saved = keys.map((key) => process.env[key]);
  const volume = `morph-work-${randomUUID()}`;
  let created = false;

  try {
    await mkdir(input);
    await writeFile(join(input, "readonly"), "original");
    await writeFile(secretFile, sentinel);

    for (const key of keys) {
      process.env[key] = sentinel;
    }

    const image = await runnerImage();
    await docker(["volume", "create", volume]);
    created = true;

    const probe = `
      const assert = require('node:assert/strict');
      const fs = require('node:fs');
      (async () => {
        assert.equal(process.getuid(), 1000);
        for (const key of ${JSON.stringify(keys)}) assert.equal(process.env[key], undefined);
        const status = fs.readFileSync('/proc/self/status', 'utf8');
        assert.match(status, /CapEff:\\s+0+\\n/);
        assert.match(status, /NoNewPrivs:\\s+1/);
        for (const path of ${JSON.stringify([secretFile, process.cwd(), `${process.env.HOME}/.expo/state.json`, `${process.env.HOME}/.config/supabase/access-token`, "/sources", "/worker", "/var/run/docker.sock", "/run/secrets"])}) {
          assert.throws(() => fs.readFileSync(path));
        }
        for (const pid of fs.readdirSync('/proc').filter(x => /^\\d+$/.test(x))) {
          let env;
          try { env = fs.readFileSync('/proc/' + pid + '/environ', 'utf8'); } catch { continue; }
          assert.ok(!/(?:SUPABASE_SECRET_KEY|SUPABASE_SERVICE_ROLE_KEY|EXPO_TOKEN|ANTHROPIC_API_KEY)=/.test(env));
        }
        assert.throws(() => fs.writeFileSync('/runner/execute.mjs', 'modified'));
        assert.throws(() => fs.writeFileSync('/input/readonly', 'modified'));
        assert.throws(() => fs.writeFileSync('/etc/probe', 'modified'));
        fs.writeFileSync('/work/allowed', 'yes');
        await assert.rejects(fetch('http://1.1.1.1', { signal: AbortSignal.timeout(500) }));
        console.log(JSON.stringify({ isolated: true }));
      })().catch(() => { console.error('probe_failed'); process.exit(1); });
    `;

    assert.deepEqual(
      JSON.parse(
        await runContainer(
          image,
          volume,
          "none",
          {},
          [{ source: input, target: "/input" }],
          ["-e", probe],
        ),
      ),
      { isolated: true },
    );

    assert.equal(await readFile(secretFile, "utf8"), sentinel);
    assert.equal(await readFile(join(input, "readonly"), "utf8"), "original");

    await assert.rejects(
      runContainer(
        image,
        volume,
        "none",
        {},
        [],
        [
          "-e",
          "require('node:child_process').spawn(process.execPath,['-e','setInterval(()=>{},1000)']);setInterval(()=>{},1000)",
        ],
        1000,
      ),
      /command_timeout/,
    );

    assert.equal(
      (await docker(["ps", "--all", "--quiet", "--filter", `volume=${volume}`])).trim(),
      "",
    );
  } finally {
    keys.forEach((key, index) => {
      if (saved[index] === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = saved[index];
      }
    });

    if (created) {
      await docker(["volume", "rm", volume]);
    }

    await rm(root, { recursive: true, force: true });
  }
});
