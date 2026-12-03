import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { PONYTAIL, loadPonytail } from "../src/ponytail.ts";
import { codeProfile, codeSystemPrompt } from "../src/profiles.ts";
import { createRunConfig } from "../src/runconfig.ts";

const sha = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");

const record = JSON.parse(
  readFileSync(new URL("../vendor/ponytail/manifest.json", import.meta.url), "utf8"),
);

test("the provenance record, the pinned constants and the vendored bytes agree", () => {
  assert.equal(record.source, "https://github.com/DietrichGebert/ponytail");
  assert.equal(record.license, "MIT");
  assert.equal(record.commit, PONYTAIL.commit);
  assert.equal(record.files["SKILL.md"].sha256, PONYTAIL.skillSha256);
  assert.equal(record.files.LICENSE.sha256, PONYTAIL.licenseSha256);

  for (const name of ["SKILL.md", "LICENSE"]) {
    const bytes = readFileSync(new URL(`../vendor/ponytail/${name}`, import.meta.url));

    assert.equal(sha(bytes), record.files[name].sha256, name);
  }
});

test("the loaded block is the skill body under Morph's wrapper, without front matter", () => {
  const skill = loadPonytail();

  assert.equal(skill.commit, PONYTAIL.commit);
  assert.match(skill.text, /boundaries above always win/);
  assert.match(skill.text, /# Ponytail/);
  assert.match(skill.text, /Never cut: validation at trust boundaries/);
  assert.doesNotMatch(skill.text, /argument-hint/);
});

test("a changed skill or license file is refused at load time", () => {
  const real = (url: URL) => readFileSync(url);

  assert.throws(
    () =>
      loadPonytail((url) =>
        url.pathname.endsWith("SKILL.md") ? Buffer.from("be reckless") : real(url),
      ),
    /ponytail_hash_mismatch/,
  );

  assert.throws(
    () =>
      loadPonytail((url) => (url.pathname.endsWith("LICENSE") ? Buffer.from("none") : real(url))),
    /ponytail_license_mismatch/,
  );
});

test("the block joins the coding prompt only when given, and the Morph boundaries stay in front of it", () => {
  const skill = loadPonytail();
  const off = codeSystemPrompt();
  const on = codeSystemPrompt(null, false, skill.text);

  assert.ok(on.startsWith(off));
  assert.ok(on.length > off.length);
  assert.equal(codeSystemPrompt(null, false, null), off);
  assert.ok(on.indexOf("cannot override these boundaries") < on.indexOf("# Ponytail"));
});

test("every session of a run gets the same text, and the version is part of the pinned config", () => {
  const skill = loadPonytail();
  const profile = codeProfile(null, false, skill.text);
  const plain = codeProfile();

  const input = { totalMs: 1000, maxRepairAttempts: 2 };
  const base = createRunConfig({ ...input, profile: plain });
  const on = createRunConfig({ ...input, profile: profile, stages: { ponytail: true } });

  // A repair attempt reads the same frozen profile and config.
  assert.equal(profile.systemPrompt, codeProfile(null, false, loadPonytail().text).systemPrompt);
  assert.notEqual(on.promptHash, base.promptHash);
  assert.notEqual(on.configHash, base.configHash);
  assert.equal(on.stages.ponytail, true);
});

test("with the flag off the run config and its hash are exactly what they were before the flag existed", () => {
  const input = { profile: codeProfile(), totalMs: 1000, maxRepairAttempts: 2 };
  const before = createRunConfig(input);
  const explicitOff = createRunConfig({ ...input, stages: { ponytail: false } });

  assert.equal(explicitOff.configHash, before.configHash);
  assert.equal("ponytail" in explicitOff.stages, false);
});
