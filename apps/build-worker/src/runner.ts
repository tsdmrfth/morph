import { createHash, randomUUID } from "node:crypto";
import { lstat, mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { assert, buildEnv, expoIdentityEnv, expoProjectId, run, sha256 } from "./common.ts";

export async function runnerTempRoot(repo: string) {
  // Colima does not share macOS's /var/folders tmpdir by default. This ignored
  // directory is under the shared checkout, never part of materialized sources.
  const directory = process.env.MORPH_RUNNER_TMP || join(repo, ".runner-tmp");
  await mkdir(directory, { recursive: true });

  return directory;
}

// Docker is a trusted control-plane capability. These variables are consumed by
// the client only; none are forwarded via --env to the untrusted container.
export function dockerEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { PATH: process.env.PATH, HOME: process.env.HOME };

  for (const key of [
    "DOCKER_HOST",
    "DOCKER_CONTEXT",
    "DOCKER_CONFIG",
    "DOCKER_TLS_VERIFY",
    "DOCKER_CERT_PATH",
  ]) {
    if (process.env[key]) {
      env[key] = process.env[key];
    }
  }

  return env;
}

export const docker = (args: string[], timeoutMs = 60_000, maxBytes = 1024 * 1024) =>
  run("docker", args, { cwd: "/", env: dockerEnv(), timeoutMs, maxBytes });

export async function runnerImage() {
  // Inspect first; never implicitly pull an image or resolve a tag twice per job.
  const image = JSON.parse(
    await docker([
      "image",
      "inspect",
      process.env.MORPH_RUNNER_IMAGE || "morph-build-runner:phase4",
    ]),
  );

  const id = image[0]?.Id as string;

  assert(
    /^sha256:[a-f0-9]{64}$/.test(id) &&
      image[0]?.Config?.Labels?.["dev.morph.build-runner"] === "1",
    "untrusted_runner_image",
  );

  return id;
}

export function containerArgs(
  name: string,
  image: string,
  volume: string,
  network: "none" | "bridge",
  env: Record<string, string>,
  mounts: { source: string; target: string }[],
  command: string[],
  // A prepared dependency volume (see ensureSeed), mounted read-only at /seed.
  seed?: string,
) {
  assert(
    /^morph-run-[a-f0-9-]+$/.test(name) &&
      /^morph-(?:work|seed)-[a-f0-9-]+$/.test(volume) &&
      (seed === undefined || /^morph-seed-[a-f0-9]{32}$/.test(seed)),
    "invalid_runner_resource",
  );

  const args = [
    "create",
    "--name",
    name,
    "--init",
    "--entrypoint=node",
    "--user",
    "1000:1000",
    "--read-only",
    "--cap-drop=ALL",
    "--security-opt=no-new-privileges:true",
    "--network",
    network,
    "--cpus=2",
    "--memory=4g",
    "--memory-swap=4g",
    "--pids-limit=128",
    "--ulimit",
    "nofile=4096:4096",
    "--log-driver=none",
    "--restart=no",
    "--tmpfs",
    "/tmp:rw,nosuid,nodev,size=256m,mode=1777",
    "--mount",
    `type=volume,source=${volume},target=/work,volume-driver=local`,
  ];

  if (seed) {
    args.push("--mount", `type=volume,source=${seed},target=/seed,volume-driver=local,readonly`);
  }

  for (const mount of mounts) {
    assert(
      !mount.source.includes(",") && ["/input", "/snapshot", "/tests"].includes(mount.target),
      "invalid_runner_mount",
    );

    args.push("--mount", `type=bind,source=${mount.source},target=${mount.target},readonly`);
  }

  // Explicit allowlist, even if a caller accidentally passes process.env.
  const allowed = new Set([
    "EXPO_PUBLIC_SUPABASE_URL",
    "EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY",
    "EXPO_PUBLIC_MORPH_TEST_CRASH",
  ]);

  const safeEnv: NodeJS.ProcessEnv = {
    ...buildEnv(),
    HOME: "/work/home",
    TMPDIR: "/tmp",
    PATH: "/usr/local/bin:/usr/bin:/bin",
    ...expoIdentityEnv(),
  };

  for (const [key, value] of Object.entries(env)) {
    assert(allowed.has(key), "private_env_in_runner");
    safeEnv[key] = value;
  }

  for (const [key, value] of Object.entries(safeEnv)) {
    if (value !== undefined) {
      args.push("--env", `${key}=${value}`);
    }
  }

  return [...args, image, ...command];
}

// Deadline/output failure of `docker start -a` does not stop the container.
// Always remove it explicitly before reading artifacts or cleaning its volume.
export async function runContainer(
  image: string,
  volume: string,
  network: "none" | "bridge",
  env: Record<string, string>,
  mounts: { source: string; target: string }[],
  command: string[],
  timeoutMs = 15 * 60_000,
  seed?: string,
) {
  const name = `morph-run-${randomUUID()}`;

  try {
    await docker(containerArgs(name, image, volume, network, env, mounts, command, seed));

    return await docker(["start", "--attach", name], timeoutMs, 96 * 1024 * 1024);
  } finally {
    // Cleanup failure is fatal; never proceed to publication with a live runner.
    await docker(["rm", "--force", name]);
  }
}

// Every phase after the install only needs the installed workspace, and that is a pure function of the trusted
// shell input (committed files plus the runtime manifest) and the runner image. So the networked install runs once
// per distinct input into a seed volume; each run then gets its own fresh work volume by copying the seed offline.
// The seed is only ever written by the install container, and runs see it read-only, so untrusted code cannot
// poison it. The manifest check in the export phase still reads the copied node_modules.
export async function hashTree(root: string): Promise<string> {
  const hash = createHash("sha256");

  async function visit(path: string) {
    const entries = (await readdir(join(root, path), { withFileTypes: true })).sort((a, b) =>
      a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
    );

    for (const entry of entries) {
      const relative = join(path, entry.name);
      const stat = await lstat(join(root, relative));
      assert(stat.isDirectory() || stat.isFile(), "unsupported_seed_input");
      hash.update(`${stat.isDirectory() ? "d" : "f"}\0${relative}\0`);

      if (stat.isDirectory()) {
        await visit(relative);
      } else {
        hash.update(`${stat.mode & 0o111 ? "x" : "-"}\0`);
        hash.update(await readFile(join(root, relative)));
        hash.update("\0");
      }
    }
  }

  await visit("");

  return hash.digest("hex");
}

const seedInstalls = new Map<string, Promise<void>>();
const SEEDS_KEPT = 3;

async function pruneSeeds(keep: string) {
  try {
    const names = (await docker(["volume", "ls", "--quiet", "--filter", "name=morph-seed-"]))
      .split("\n")
      .filter((name) => /^morph-seed-[a-f0-9]{32}$/.test(name) && name !== keep);

    const dated: { name: string; created: string }[] = [];

    for (const name of names) {
      const [info] = JSON.parse(await docker(["volume", "inspect", name]));
      dated.push({ name, created: String(info?.CreatedAt ?? "") });
    }

    dated.sort((a, b) => (a.created < b.created ? 1 : -1));

    for (const { name } of dated.slice(SEEDS_KEPT - 1)) {
      // A volume still mounted by a running container refuses removal; that is fine.
      await docker(["volume", "rm", name]).catch(() => undefined);
    }
  } catch {
    // Pruning is best effort and never fails a build.
  }
}

async function ensureSeed(
  image: string,
  name: string,
  input: string,
  platform: string,
): Promise<"hit" | "miss"> {
  const existing = await docker(["volume", "inspect", name]).then(
    () => true,
    () => false,
  );

  if (existing) {
    return "hit";
  }

  let pending = seedInstalls.get(name);
  const first = !pending;

  if (!pending) {
    pending = (async () => {
      try {
        await docker(["volume", "create", name]);

        await runContainer(
          image,
          name,
          "bridge",
          {},
          [{ source: input, target: "/input" }],
          ["/runner/execute.mjs", "install", platform],
        );
      } catch (error) {
        // Never leave a half-installed seed behind for the next run to trust.
        await docker(["volume", "rm", "--force", name]).catch(() => undefined);
        throw error;
      } finally {
        seedInstalls.delete(name);
      }
    })();

    seedInstalls.set(name, pending);
  }

  await pending;

  if (first) {
    await pruneSeeds(name);
  }

  return "miss";
}

// The seed is named after the image id and the input, so a changed runner image or shell never reuses it.
async function seedName(image: string, input: string) {
  const key = createHash("sha256")
    .update(image)
    .update("\0")
    .update(await hashTree(input))
    .digest("hex")
    .slice(0, 32);

  return `morph-seed-${key}`;
}

/** Installs the seed for `input` ahead of any request, so the first build already finds it. */
export async function warmSeed(image: string, input: string, platform: string) {
  return ensureSeed(image, await seedName(image, input), input, platform);
}

/**
 * Fills `volume` (a fresh work volume) with the installed workspace for `input`, installing it only if no seed for
 * this exact input and image exists yet. Replaces the per-run networked install.
 */
export async function installWorkspace(
  image: string,
  volume: string,
  input: string,
  platform: string,
): Promise<"hit" | "miss"> {
  const name = await seedName(image, input);

  // A seed from a crashed install lacks the completion marker; the copy then fails and the seed is rebuilt once.
  for (let attempt = 0; ; attempt++) {
    const outcome = await ensureSeed(image, name, input, platform);

    try {
      await runContainer(
        image,
        volume,
        "none",
        {},
        [],
        ["/runner/execute.mjs", "clone", platform],
        5 * 60_000,
        name,
      );

      return attempt === 0 ? outcome : "miss";
    } catch (error) {
      await docker(["volume", "rm", "--force", name]).catch(() => undefined);

      if (attempt > 0) {
        throw error;
      }
    }
  }
}

export function decodeExport(value: unknown, platform: string, runtime: string) {
  const data = value as {
    nativeManifestHash?: string;
    runtimeVersion?: string;
    projectId?: string;
    channel?: string;
    files?: { path: string; data: string }[];
  };

  assert(
    data &&
      data.runtimeVersion === runtime &&
      data.projectId === expoProjectId() &&
      data.channel === "production" &&
      typeof data.nativeManifestHash === "string" &&
      /^[a-f0-9]{64}$/.test(data.nativeManifestHash),
    "runner_result_mismatch",
  );

  assert(
    Array.isArray(data.files) && data.files.length > 0 && data.files.length <= 2000,
    "invalid_export_files",
  );

  const files = new Map<string, Buffer>();
  let total = 0;

  for (const file of data.files) {
    assert(
      typeof file.path === "string" &&
        file.path.length <= 240 &&
        /^[a-zA-Z0-9_./-]+$/.test(file.path) &&
        file.path.split("/").every((part) => part && part !== "." && part !== "..") &&
        !files.has(file.path),
      "unsafe_export_path",
    );

    assert(
      typeof file.data === "string" && file.data.length <= 45 * 1024 * 1024,
      "invalid_export_data",
    );

    const bytes = Buffer.from(file.data, "base64");
    assert(bytes.toString("base64") === file.data, "invalid_export_data");
    total += bytes.length;
    assert(bytes.length <= 32 * 1024 * 1024 && total <= 64 * 1024 * 1024, "export_size_limit");
    files.set(file.path, bytes);
  }

  // EAS resolves these paths on its credential-bearing filesystem. Reconstruct
  // metadata and carry only referenced assets, never attacker config or hooks.
  const raw = files.get("metadata.json");
  assert(raw && raw.length <= 1024 * 1024, "missing_export_metadata");
  const metadata = JSON.parse(raw.toString());

  assert(
    metadata.version === 0 &&
      metadata.bundler === "metro" &&
      metadata.fileMetadata &&
      Object.keys(metadata.fileMetadata).length === 1,
    "invalid_export_metadata",
  );

  const entry = metadata.fileMetadata[platform];

  assert(
    entry && typeof entry.bundle === "string" && Array.isArray(entry.assets),
    "invalid_export_metadata",
  );

  const selected = new Map<string, Buffer>();

  function select(path: string, pattern: RegExp) {
    assert(
      typeof path === "string" && pattern.test(path) && files.has(path),
      "unsafe_export_reference",
    );

    selected.set(path, files.get(path)!);

    return path;
  }

  const bundle = select(
    entry.bundle,
    new RegExp(`^_expo/static/js/${platform}/[a-zA-Z0-9_-]+\\.(?:hbc|js)$`),
  );

  const assets = entry.assets.map((asset: { path: string; ext: string }) => {
    assert(
      asset && typeof asset.ext === "string" && /^[a-zA-Z0-9]{1,16}$/.test(asset.ext),
      "invalid_asset_extension",
    );

    return {
      path: select(asset.path, /^assets\/[a-zA-Z0-9_-]+(?:\.[a-zA-Z0-9]+)?$/),
      ext: asset.ext,
    };
  });

  selected.set(
    "metadata.json",
    Buffer.from(
      JSON.stringify({
        version: 0,
        bundler: "metro",
        fileMetadata: { [platform]: { bundle, assets } },
      }),
    ),
  );

  return { files: selected, nativeManifestHash: data.nativeManifestHash };
}

export async function writeExport(destination: string, files: Map<string, Buffer>) {
  for (const [path, bytes] of files) {
    await mkdir(dirname(join(destination, path)), { recursive: true });
    await writeFile(join(destination, path), bytes, { flag: "wx" });
  }

  return [...files]
    .map(([path, bytes]) => ({ path, sha256: sha256(bytes), bytes: bytes.length }))
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}
