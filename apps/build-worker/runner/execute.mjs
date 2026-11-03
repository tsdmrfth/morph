// This image contains no controller, repository, CLI sessions or credentials.
// Only the seed installation has a network. Snapshot code is introduced offline.
import { spawnSync } from "node:child_process";
import process from "node:process";
import console from "node:console";
import { createHash } from "node:crypto";
import { cp, lstat, mkdir, readFile, readdir, rename, rm } from "node:fs/promises";
import { join } from "node:path";

const root = "/work";
const cwd = join(root, "apps/shell");
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

function check(value, code) {
  if (!value) {
    throw new Error(code);
  }
}

function run(command, args, directory = cwd) {
  const child = spawnSync(command, args, {
    cwd: directory,
    env: process.env,
    timeout: 10 * 60_000,
    maxBuffer: 16 * 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"],
  });

  // Subprocess output can contain attacker data. Only the final artifact protocol
  // goes to stdout, and only fixed stage/error codes go to stderr.
  check(!child.error && child.status === 0, "runner_command_failed");

  return child.stdout.toString();
}

async function nativeScan(platform) {
  const cli = join(cwd, "node_modules/expo/bin/autolinking");

  const expo = JSON.parse(
    run(process.execPath, [
      cli,
      "resolve",
      "--platform",
      platform === "ios" ? "apple" : "android",
      "--json",
    ]),
  );

  const rn = JSON.parse(
    run(process.execPath, [cli, "react-native-config", "--platform", platform, "--json"]),
  );

  const modules = expo.modules.map((module) => [module.packageName, module.packageVersion]);

  const dependencies = await Promise.all(
    Object.entries(rn.dependencies).map(async ([name, value]) => [
      name,
      JSON.parse(await readFile(join(value.root, "package.json"), "utf8")).version,
    ]),
  );

  return JSON.stringify(
    [...modules, ...dependencies].sort((a, b) => String(a[0]).localeCompare(String(b[0]))),
  );
}

async function artifacts(directory) {
  const files = [];
  let size = 0;

  async function visit(path) {
    const entries = await readdir(join(directory, path), { withFileTypes: true });

    for (const entry of entries) {
      const relative = join(path, entry.name);
      const stat = await lstat(join(directory, relative));
      check(!stat.isSymbolicLink(), "unsupported_export_entry");

      if (stat.isDirectory()) {
        await visit(relative);
      } else {
        check(stat.isFile() && stat.nlink === 1, "unsupported_export_entry");
        size += stat.size;

        check(
          stat.size <= 32 * 1024 * 1024 && size <= 64 * 1024 * 1024 && files.length < 2000,
          "export_size_limit",
        );

        files.push({
          path: relative,
          data: (await readFile(join(directory, relative))).toString("base64"),
        });
      }
    }
  }

  check((await lstat(directory)).isDirectory(), "unsupported_export_entry");
  await visit("");

  return files;
}

try {
  check(process.versions.node === "24.22.2", "node_pin_mismatch");
  const [phase, platform] = process.argv.slice(2);
  check(["ios", "android"].includes(platform), "invalid_platform");

  if (phase === "install") {
    await cp("/input", root, { recursive: true });
    await mkdir("/work/home", { recursive: true });
    run("pnpm", ["install", "--frozen-lockfile", "--ignore-scripts"], root);
    console.log(JSON.stringify({ installed: true }));
  } else if (phase === "export") {
    const baseline = await nativeScan(platform);
    const lockHash = sha256(await readFile("/work/pnpm-lock.yaml"));
    await rename("/work/core/user-app/node_modules", "/work/user-app-node-modules");
    await rm("/work/core/user-app", { recursive: true });
    await cp("/snapshot", "/work/core/user-app", { recursive: true });
    await rename("/work/user-app-node-modules", "/work/core/user-app/node_modules");
    check((await nativeScan(platform)) === baseline, "native_binary_required");
    let typecheckFailed = false;

    for (const workspace of ["core/user-app", "core/shell", "apps/shell"]) {
      const checkResult = spawnSync(
        process.execPath,
        [join(root, workspace, "node_modules/typescript/bin/tsc"), "--noEmit", "--pretty", "false"],
        {
          cwd: join(root, workspace),
          env: process.env,
          timeout: 60_000,
          maxBuffer: 1024 * 1024,
          stdio: ["ignore", "pipe", "pipe"],
        },
      );

      check(!checkResult.error, "typecheck_process_failed");

      if (checkResult.status !== 0) {
        // Source-origin diagnostics are untrusted feedback, bounded and never logged by the controller.
        console.log(
          JSON.stringify({
            error: "typecheck_failed",
            diagnostics: checkResult.stdout.toString().slice(0, 8000),
          }),
        );

        typecheckFailed = true;
        break;
      }
    }

    if (typecheckFailed) {
      process.exit(0);
    }

    const config = JSON.parse(
      run(process.execPath, [
        join(cwd, "node_modules/expo/bin/cli"),
        "config",
        "--type",
        "public",
        "--json",
      ]),
    );

    run(process.execPath, [
      join(cwd, "node_modules/expo/bin/cli"),
      "export",
      "--platform",
      platform,
      "--output-dir",
      "dist",
      "--clear",
    ]);

    check(sha256(await readFile("/work/pnpm-lock.yaml")) === lockHash, "lock_changed_during_build");

    console.log(
      JSON.stringify({
        nativeManifestHash: sha256(baseline),
        runtimeVersion: config.runtimeVersion,
        projectId: config.extra?.eas?.projectId,
        channel: config.updates?.requestHeaders?.["expo-channel-name"],
        files: await artifacts(join(cwd, "dist")),
      }),
    );
  } else {
    throw new Error("invalid_runner_phase");
  }
} catch {
  // Do not relay errors originating in source files/config to controller logs.
  console.error("isolated_runner_failed");
  process.exitCode = 1;
}
