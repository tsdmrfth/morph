import { constants } from "node:fs";
import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  open,
  readdir,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { join, dirname } from "node:path";
import { tmpdir } from "node:os";
import {
  editablePath,
  MAX_FILE_BYTES,
  MAX_SOURCE_BYTES,
  sourcePath,
  type CapabilityPack,
  type Source,
} from "@morph/validation";

const PACK_ROOT = "shell-api/pack";

function check(value: unknown, code: string): asserts value {
  if (!value) {
    throw new Error(code);
  }
}

/** Only this process mutates a job directory. No source code is executed here. */
export class Workspace {
  readonly root: string;

  private readonly contract: Buffer;

  /** Read-only reference files, served from memory only: nothing about them exists on disk to be changed. */
  private readonly pack: ReadonlyMap<string, Buffer>;

  private constructor(root: string, contract: Buffer, pack: ReadonlyMap<string, Buffer>) {
    this.root = root;
    this.contract = contract;
    this.pack = pack;
  }

  static async create(files: Source[], contract: Buffer, pack?: CapabilityPack) {
    const root = await realpath(await mkdtemp(join(tmpdir(), "morph-agent-")));

    const reference = new Map(
      (pack?.files ?? []).map((file) => [`${PACK_ROOT}/${file.path}`, Buffer.from(file.bytes)]),
    );

    const workspace = new Workspace(root, Buffer.from(contract), reference);

    try {
      for (const file of files) {
        check(sourcePath(file.path), "invalid_source_path");
        const path = join(root, "user-app", file.path);
        await mkdir(dirname(path), { recursive: true, mode: 0o700 });

        await writeFile(path, file.bytes, {
          flag: "wx",
          mode: editablePath(file.path) ? 0o600 : 0o400,
        });
      }

      await mkdir(join(root, "shell-api"), { mode: 0o700 });
      await writeFile(join(root, "shell-api/index.d.ts"), contract, { flag: "wx", mode: 0o400 });
      await chmod(join(root, "shell-api"), 0o500);
      await workspace.collect();

      return workspace;
    } catch (error) {
      await workspace.dispose();
      throw error;
    }
  }

  private async resolve(path: string, create = false): Promise<string> {
    check(
      path === "user-app" || (path.startsWith("user-app/") && sourcePath(path.slice(9))),
      "outside_user_app",
    );

    check((await realpath(this.root)) === this.root, "workspace_replaced");
    let current = this.root;
    const parts = path.split("/");

    for (let i = 0; i < parts.length; i++) {
      current = join(current, parts[i]!);
      let stat;

      try {
        stat = await lstat(current);
      } catch (error) {
        if (!create || (error as NodeJS.ErrnoException).code !== "ENOENT") {
          throw new Error("file_missing");
        }

        if (i === parts.length - 1) {
          return current;
        }

        await mkdir(current, { mode: 0o700 });
        stat = await lstat(current);
      }

      check(!stat.isSymbolicLink(), "symlink_rejected");

      check(
        stat.isDirectory() || (i === parts.length - 1 && stat.isFile() && stat.nlink === 1),
        "special_entry_rejected",
      );
    }

    return current;
  }

  async listDir(path = "user-app") {
    if (path === PACK_ROOT || path.startsWith(`${PACK_ROOT}/`)) {
      const prefix = `${path}/`;

      const names = new Set(
        [...this.pack.keys()]
          .filter((key) => key.startsWith(prefix))
          .map((key) => key.slice(prefix.length).split("/")[0]!),
      );

      check(names.size > 0, "file_missing");

      return [...names].sort();
    }

    const target = await this.resolve(path);
    const names = (await readdir(target)).sort();
    check(names.length <= 1000, "file_count_limit");

    for (const name of names) {
      await this.resolve(`${path}/${name}`);
    }

    return names;
  }

  async readFile(path: string): Promise<string> {
    if (path === "shell-api/index.d.ts") {
      return this.contract.toString("utf8");
    }

    const reference = this.pack.get(path);

    if (reference) {
      return reference.toString("utf8");
    }

    const target = await this.resolve(path);
    const handle = await open(target, constants.O_RDONLY | constants.O_NOFOLLOW);

    try {
      const stat = await handle.stat();
      check(stat.isFile() && stat.nlink === 1 && stat.size <= MAX_FILE_BYTES, "file_size_or_type");

      return await handle.readFile("utf8");
    } finally {
      await handle.close();
    }
  }

  async writeFile(path: string, content: string) {
    check(path.startsWith("user-app/") && editablePath(path.slice(9)), "protected_file");

    check(
      Buffer.byteLength(content) <= MAX_FILE_BYTES && !content.includes("\0"),
      "file_size_or_encoding",
    );

    const before = await this.collect();

    const total = before.reduce(
      (sum, file) => sum + (file.path === path.slice(9) ? 0 : file.bytes.length),
      0,
    );

    check(
      total + Buffer.byteLength(content) <= MAX_SOURCE_BYTES &&
        (before.some((f) => f.path === path.slice(9)) || before.length < 1000),
      "source_limit",
    );

    const target = await this.resolve(path, true);

    const handle = await open(
      target,
      constants.O_WRONLY | constants.O_CREAT | constants.O_NOFOLLOW,
      0o600,
    );

    try {
      const stat = await handle.stat();
      check(stat.isFile() && stat.nlink === 1, "special_entry_rejected");
      await handle.truncate(0);
      await handle.writeFile(content, "utf8");
    } finally {
      await handle.close();
    }
  }

  async collect(): Promise<Source[]> {
    check(
      (await readdir(this.root)).sort().join(",") === "shell-api,user-app",
      "unexpected_workspace_entry",
    );

    check(
      (await lstat(join(this.root, "shell-api"))).isDirectory() &&
        !(await lstat(join(this.root, "shell-api"))).isSymbolicLink(),
      "contract_changed",
    );

    const contract = await lstat(join(this.root, "shell-api/index.d.ts"));

    check(
      contract.isFile() &&
        contract.nlink === 1 &&
        !contract.isSymbolicLink() &&
        (await readFile(join(this.root, "shell-api/index.d.ts"))).equals(this.contract),
      "contract_changed",
    );

    check(
      (await readdir(join(this.root, "shell-api"))).join(",") === "index.d.ts",
      "contract_changed",
    );

    const files: Source[] = [];
    let total = 0;

    const visit = async (path: string) => {
      const target = await this.resolve(path);
      const stat = await lstat(target);

      if (stat.isDirectory()) {
        for (const name of (await readdir(target)).sort()) {
          await visit(`${path}/${name}`);
        }
      } else {
        check(stat.size <= MAX_FILE_BYTES && files.length < 1000, "source_limit");
        const handle = await open(target, constants.O_RDONLY | constants.O_NOFOLLOW);

        try {
          const bytes = await handle.readFile();
          total += bytes.length;
          check(total <= MAX_SOURCE_BYTES, "source_limit");
          files.push({ path: path.slice(9), bytes });
        } finally {
          await handle.close();
        }
      }
    };

    await visit("user-app");

    return files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  }

  async dispose() {
    await chmod(join(this.root, "shell-api"), 0o700).catch(() => {});
    await rm(this.root, { recursive: true, force: true });
  }
}
