import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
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
) {
  assert(
    /^morph-run-[a-f0-9-]+$/.test(name) && /^morph-work-[a-f0-9-]+$/.test(volume),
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

  for (const mount of mounts) {
    assert(
      !mount.source.includes(",") && ["/input", "/snapshot"].includes(mount.target),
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
) {
  const name = `morph-run-${randomUUID()}`;

  try {
    await docker(containerArgs(name, image, volume, network, env, mounts, command));

    return await docker(["start", "--attach", name], timeoutMs, 96 * 1024 * 1024);
  } finally {
    // Cleanup failure is fatal; never proceed to publication with a live runner.
    await docker(["rm", "--force", name]);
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
