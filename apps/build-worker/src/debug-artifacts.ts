import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, normalize, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { currentRequestId } from "./trace.ts";

/**
 * Local-only debugging output: what the agent was asked, what it wrote, and exactly what the validators said.
 * The trace deliberately never records source text, so without this a failed run cannot be diagnosed.
 *
 * Off unless MORPH_DEBUG_ARTIFACTS=1. The NODE_ENV=production refusal is only a second guard: nothing in
 * this repo sets NODE_ENV, so the opt-in flag is the real gate and must never be set on a hosted worker. Files are owner-only, under the ignored
 * `.morph/` directory, and hold user request text and source, so they are never uploaded or traced.
 */
export interface DebugArtifacts {
  readonly enabled: boolean;
  /** `name` is a relative path inside this request's directory; anything that escapes it is dropped. */
  write(name: string, content: string | Buffer): void;
}

const ID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const ROOT = fileURLToPath(new URL("../../../.morph/debug", import.meta.url));
const OFF: DebugArtifacts = { enabled: false, write() {} };

export function debugArtifacts(
  env: NodeJS.ProcessEnv = process.env,
  requestId: string | undefined = currentRequestId(),
  root: string = ROOT,
): DebugArtifacts {
  if (env.MORPH_DEBUG_ARTIFACTS !== "1" || env.NODE_ENV === "production") {
    return OFF;
  }

  if (!requestId || !ID.test(requestId)) {
    return OFF;
  }

  const base = join(root, requestId);

  return {
    enabled: true,
    write(name, content) {
      try {
        const clean = normalize(name);
        const target = join(base, clean);

        if (isAbsolute(clean) || relative(base, target).startsWith("..")) {
          return;
        }

        mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
        writeFileSync(target, content, { mode: 0o600 });
        chmodSync(target, 0o600);
      } catch {
        // Debug output must never change the outcome of a run.
      }
    },
  };
}
