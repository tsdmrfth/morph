import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { deriveManifest } from "../packages/validation/src/derive.ts";
import { manifestHash } from "../packages/validation/src/manifest.ts";

const root = fileURLToPath(new URL("../", import.meta.url));
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

// Read committed blobs, never local env files or generated native projects.
// This is a source inventory, not a stored snapshot or a build/publish record.
export function prepareS0(ref, cwd = root) {
  const git = (...args) =>
    execFileSync("git", ["-c", `safe.directory=${cwd}`, ...args], {
      cwd,
      maxBuffer: 16 * 1024 * 1024,
    });

  const shellCommit = git("rev-parse", "--verify", "--end-of-options", `${ref}^{commit}`)
    .toString()
    .trim();

  const blob = (path) => git("show", `${shellCommit}:${path}`);

  const entries = git(
    "ls-tree",
    "-rz",
    shellCommit,
    "--",
    "core/user-app",
    "core/shell",
    "apps/shell",
  )
    .toString()
    .split("\0")
    .filter(Boolean)
    .map((entry) => {
      const [metadata, path] = entry.split("\t");

      if (!metadata.startsWith("100644 blob ") && !metadata.startsWith("100755 blob ")) {
        throw new Error(`Unsupported source entry: ${path}`);
      }

      if (path.split("/").some((part) => part === ".env" || part.startsWith(".env."))) {
        throw new Error(`Environment file must not be committed in source inputs: ${path}`);
      }

      return path;
    });

  const inventory = (paths, prefix = "") =>
    paths.sort().map((path) => ({
      path: path.slice(prefix.length),
      sha256: sha256(blob(path)),
    }));

  const sourceFiles = inventory(
    entries.filter((path) => path.startsWith("core/user-app/")),
    "core/user-app/",
  );

  if (
    !sourceFiles.some((file) => file.path === "src/App.tsx") ||
    !sourceFiles.some((file) => file.path === "package.json")
  ) {
    throw new Error("S0 entry point/package.json missing");
  }

  const config = blob("apps/shell/app.config.ts").toString();
  const runtimeVersion = config.match(/runtimeVersion:\s*"([^"]+)"/)?.[1];

  if (!runtimeVersion) {
    throw new Error("Expected a literal runtimeVersion in committed app.config.ts");
  }

  const dependencyLockHash = sha256(blob("pnpm-lock.yaml"));

  // Derived from the same committed blobs; the store step derives it again and refuses a different hash.
  const runtimeManifest = deriveManifest(shellCommit, blob);

  if (
    runtimeManifest.runtimeVersion !== runtimeVersion ||
    runtimeManifest.dependencyLockHash !== dependencyLockHash
  ) {
    throw new Error("Runtime manifest disagrees with the inventory");
  }

  return {
    schemaVersion: 1,
    kind: "morph-s0-source-inventory",
    shellCommit,
    runtimeVersion,
    dependencyLockHash,
    runtimeManifest,
    runtimeManifestHash: manifestHash(runtimeManifest),
    // Canonical UTF-8 JSON, sorted paths, no whitespace or trailing newline.
    sourceManifestHash: sha256(JSON.stringify(sourceFiles)),
    sourceFiles,
    shellFiles: inventory([
      ...entries.filter((path) => !path.startsWith("core/user-app/")),
      "package.json",
      "pnpm-lock.yaml",
      "pnpm-workspace.yaml",
      ".nvmrc",
      ...git(
        "ls-tree",
        "-rz",
        "--name-only",
        shellCommit,
        "--",
        "packages/config-typescript",
        "packages/config-eslint",
      )
        .toString()
        .split("\0")
        .filter(Boolean),
    ]),
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv.length !== 3) {
    throw new Error("Usage: node scripts/prepare-s0.mjs <shell-commit>");
  }

  console.log(JSON.stringify(prepareS0(process.argv[2], process.env.MORPH_REPO || root), null, 2));
}
