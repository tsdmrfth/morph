import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { deriveManifest, manifestHash, type Source } from "@morph/validation";
import { gitBlob } from "../../../build-worker/src/snapshots.ts";
import { hash, inventory, type ParentSnapshot } from "../snapshot.ts";

export const PARENTS_DIR = new URL("../../eval/parents/", import.meta.url);

const SEED = "core/user-app/";

function overlay(name: string): Source[] {
  const root = new URL(`${name}/`, PARENTS_DIR).pathname;
  const out: Source[] = [];

  const walk = (dir: string) => {
    for (const entry of readdirSync(dir)) {
      const path = join(dir, entry);

      if (statSync(path).isDirectory()) {
        walk(path);
      } else {
        out.push({ path: path.slice(root.length), bytes: readFileSync(path) });
      }
    }
  };

  walk(root);

  return out;
}

/**
 * Fixed parent snapshots for the eval. Every parent is the committed S0 user app with a fixture's `src/`
 * files laid over it, on one shell commit, so a run differs between arms only in the agent flow. `empty` is
 * S0 itself and `legacy` is S0 on a parent without a runtime manifest (the old React / React Native policy).
 * Nothing is stored: this is an in-memory parent, so an eval can never publish or write to a database.
 */
export function evalParent(repo: string, commit: string, name: string): ParentSnapshot {
  const tracked = execFileSync("git", ["ls-tree", "-rz", "--name-only", commit, "--", SEED], {
    cwd: repo,
  })
    .toString()
    .split("\0")
    .filter(Boolean);

  const files = new Map<string, Source>(
    tracked.map((path) => [
      path.slice(SEED.length),
      { path: path.slice(SEED.length), bytes: gitBlob(repo, commit, path) },
    ]),
  );

  if (name !== "empty" && name !== "legacy") {
    for (const file of overlay(name)) {
      files.set(file.path, file);
    }
  }

  const sources = [...files.values()].sort((a, b) => (a.path < b.path ? -1 : 1));
  const lock = gitBlob(repo, commit, "pnpm-lock.yaml");
  const runtimeManifest = deriveManifest(commit, (path) => gitBlob(repo, commit, path));
  const modern = name !== "legacy";

  return {
    snapshotId: "00000000-0000-4000-8000-0000000e7a10",
    userId: "00000000-0000-4000-8000-0000000e7a11",
    baseShellCommit: commit,
    runtimeVersion: runtimeManifest.runtimeVersion,
    dependencyLockHash: hash(lock),
    sourceManifestHash: hash(JSON.stringify(inventory(sources))),
    files: sources,
    lock,
    runtimeManifestHash: modern ? manifestHash(runtimeManifest) : null,
    runtimeManifest: modern ? runtimeManifest : null,
  };
}
