import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { Tables } from "@morph/db";
import { assert, buildEnv, PROJECT_ID, publicEnv, run, sha256 } from "./common.ts";
import { gitBlob, writeSources, type loadSnapshot } from "./snapshots.ts";

type Snapshot = Awaited<ReturnType<typeof loadSnapshot>>;
export type BuildRow = Tables<"builds">;
const shellPaths = ["core/shell", "apps/shell", "packages/config-typescript", "packages/config-eslint",
  "package.json", "pnpm-lock.yaml", "pnpm-workspace.yaml", ".nvmrc"];

export async function materializeShell(repo: string, commit: string): Promise<string> {
  assert(/^[a-f0-9]{40}$/.test(commit), "invalid_shell_commit");
  const root = await mkdtemp(join(tmpdir(), "morph-build-"));
  try {
    // Stream only allowlisted committed regular files. No .git, env, native output or workers.
    const tree = await run("git", ["-c", `safe.directory=${repo}`, "ls-tree", "-rz", commit, "--", ...shellPaths], { cwd: repo });
    for (const entry of tree.split("\0").filter(Boolean)) {
      const [metadata, path] = entry.split("\t");
      assert(metadata?.startsWith("100644 blob ") || metadata?.startsWith("100755 blob "), "unsupported_git_entry");
      assert(path && !path.split("/").some(part => part === ".." || part === ".env" || part.startsWith(".env.")), "unsafe_shell_path");
      await mkdir(dirname(join(root, path)), { recursive: true });
      await writeFile(join(root, path), gitBlob(repo, commit, path));
    }
    // The seed is required for the baseline native scan, then replaced completely.
    const seedTree = await run("git", ["-c", `safe.directory=${repo}`, "ls-tree", "-rz", commit, "--", "core/user-app"], { cwd: repo });
    for (const entry of seedTree.split("\0").filter(Boolean)) {
      const [metadata, path] = entry.split("\t");
      assert(metadata?.startsWith("100644 blob ") && path && path.startsWith("core/user-app/")
        && !path.split("/").some(part => part.startsWith(".")), "unsupported_seed_entry");
      await writeSources(join(root, "core/user-app"), [{ path: path.slice("core/user-app/".length), bytes: gitBlob(repo, commit, path) }]);
    }
    assert((await readFile(join(root, ".nvmrc"), "utf8")).trim() === "24.22.2", "node_pin_mismatch");
    // Only the build workspaces are installed. The committed lockfile stays byte-identical.
    await writeFile(join(root, "pnpm-workspace.yaml"),
      (await readFile(join(root, "pnpm-workspace.yaml"), "utf8"))
        .replace('  - "apps/*"', '  - "apps/shell"').replace('  - "packages/*"', '  - "packages/config-*"'));
    return root;
  } catch (error) { await rm(root, { recursive: true, force: true }); throw error; }
}

async function nativeScan(root: string, platform: string) {
  const cwd = join(root, "apps/shell");
  const cli = join(cwd, "node_modules/expo/bin/autolinking");
  const expo = JSON.parse(await run(process.execPath, [cli, "resolve", "--platform", platform === "ios" ? "apple" : "android", "--json"], { cwd }));
  const rn = JSON.parse(await run(process.execPath, [cli, "react-native-config", "--platform", platform, "--json"], { cwd }));
  // Root paths are workspace-local; compare package identities and exact versions.
  const modules = (expo.modules as { packageName: string; packageVersion: string }[])
    .map(module => [module.packageName, module.packageVersion]);
  const dependencies = Object.entries(rn.dependencies as Record<string, { root: string }>)
    .map(async ([name, value]) => [name, JSON.parse(await readFile(join(value.root, "package.json"), "utf8")).version]);
  return JSON.stringify([...modules, ...await Promise.all(dependencies)].sort((a, b) => String(a[0]).localeCompare(String(b[0]))));
}

export async function artifactManifest(directory: string) {
  const files: { path: string; sha256: string; bytes: number }[] = [];
  let size = 0;
  async function visit(path: string) {
    for (const entry of await readdir(join(directory, path), { withFileTypes: true })) {
      const relative = join(path, entry.name);
      if (entry.isDirectory()) await visit(relative);
      else {
        assert(entry.isFile(), "unsupported_export_entry");
        const bytes = await readFile(join(directory, relative));
        size += bytes.length;
        assert(bytes.length <= 32 * 1024 * 1024 && size <= 64 * 1024 * 1024 && files.length < 2000, "export_size_limit");
        files.push({ path: relative, sha256: sha256(bytes), bytes: bytes.length });
      }
    }
  }
  await visit("");
  assert(files.some(file => file.path === "metadata.json"), "missing_export_metadata");
  return files.sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
}

export async function prepareExport(repo: string, build: BuildRow, snapshot: Snapshot) {
  assert(snapshot.row.base_shell_commit === build.shell_commit && snapshot.row.runtime_version === build.runtime_version
    && snapshot.row.dependency_lock_hash === build.dependency_lock_hash, "build_snapshot_mismatch");
  // Phase 3 supports source/assets only. A changed package/lock needs a binary review.
  const seedPackage = gitBlob(repo, build.shell_commit, "core/user-app/package.json");
  const pkg = snapshot.files.find(file => file.path === "package.json");
  assert(pkg && seedPackage.equals(pkg.bytes)
    && sha256(gitBlob(repo, build.shell_commit, "pnpm-lock.yaml")) === build.dependency_lock_hash, "native_binary_required");
  const root = await materializeShell(repo, build.shell_commit);
  try {
    const cwd = join(root, "apps/shell");
    const env = buildEnv(publicEnv(build.public_env));
    env.EXPO_PUBLIC_MORPH_TEST_CRASH = build.test_render_failure ? "1" : "0";
    console.error(JSON.stringify({ event: "build_stage", buildId: build.id, stage: "locked_install" }));
    await run("pnpm", ["install", "--frozen-lockfile", "--ignore-scripts"], { cwd: root, timeoutMs: 15 * 60_000 });
    console.error(JSON.stringify({ event: "build_stage", buildId: build.id, stage: "native_scan" }));
    const baseline = await nativeScan(root, build.platform);
    await rm(join(root, "core/user-app"), { recursive: true });
    await writeSources(join(root, "core/user-app"), snapshot.files);
    await writeFile(join(root, "pnpm-lock.yaml"), snapshot.lock);
    await run("pnpm", ["install", "--frozen-lockfile", "--ignore-scripts"], { cwd: root, timeoutMs: 15 * 60_000 });
    assert(await nativeScan(root, build.platform) === baseline, "native_binary_required");
    console.error(JSON.stringify({ event: "build_stage", buildId: build.id, stage: "typecheck" }));
    for (const workspace of ["core/user-app", "core/shell", "apps/shell"]) {
      await run(process.execPath, [join(root, workspace, "node_modules/typescript/bin/tsc"), "--noEmit"], { cwd: join(root, workspace), env });
    }
    const config = JSON.parse(await run(process.execPath, [join(cwd, "node_modules/expo/bin/cli"), "config", "--type", "public", "--json"], { cwd, env }));
    assert(config.runtimeVersion === build.runtime_version && config.extra?.eas?.projectId === PROJECT_ID
      && config.updates?.requestHeaders?.["expo-channel-name"] === "production", "expo_target_mismatch");
    console.error(JSON.stringify({ event: "build_stage", buildId: build.id, stage: "expo_export" }));
    await run(process.execPath, [join(cwd, "node_modules/expo/bin/cli"), "export", "--platform", build.platform, "--output-dir", "dist", "--clear"], { cwd, env });
    const artifacts = await artifactManifest(join(cwd, "dist"));
    assert(sha256(await readFile(join(root, "pnpm-lock.yaml"))) === build.dependency_lock_hash, "lock_changed_during_build");
    return { root, cwd, env, artifacts, nativeManifestHash: sha256(baseline) };
  } catch (error) { await rm(root, { recursive: true, force: true }); throw error; }
}
