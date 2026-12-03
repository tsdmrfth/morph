import { createHash } from "node:crypto";

/**
 * What a published shell binary can run. The build produces it, the snapshot and the build record carry its
 * hash, and the validator, the runner and the agent prompt all read the same object, so "allowed import" has
 * exactly one definition. The agent never receives it as something it can write.
 */
export interface RuntimeManifest {
  schemaVersion: 1;
  baseShellCommit: string;
  runtimeVersion: string;
  dependencyLockHash: string;
  platforms: ("ios" | "android")[];
  /** Exact installed versions of every package user code may reach (no ranges). */
  dependencies: Record<string, string>;
  /** Packages in `dependencies` that need native code in the shell binary, not only JavaScript. */
  nativeModules: string[];
  /** Permissions the shell binary was built with, per platform. */
  permissions: { ios: string[]; android: string[] };
  /** Exact module specifiers user code may import (the package, or a subpath such as react/jsx-runtime). */
  allowedImports: string[];
  /** Specifiers that may only be imported with `import type`. */
  typeOnlyImports: string[];
}

/** The policy every manifest-less (legacy) parent is held to: today's React / React Native only. */
export const LEGACY_ALLOWED_IMPORTS: readonly string[] = Object.freeze([
  "react",
  "react-native",
  "react/jsx-runtime",
]);

export const SHELL_API_IMPORT = "@morph/shell-api";

const SPECIFIER = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*(?:\/[a-zA-Z0-9._-]+)*$/;

const PACKAGE_NAME = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/;

const EXACT_VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;

const HASH = /^[a-f0-9]{64}$/;

const PERMISSION = /^[A-Za-z][A-Za-z0-9_.]{0,120}$/;

const KEYS = [
  "schemaVersion",
  "baseShellCommit",
  "runtimeVersion",
  "dependencyLockHash",
  "platforms",
  "dependencies",
  "nativeModules",
  "permissions",
  "allowedImports",
  "typeOnlyImports",
];

/** Package name of an import specifier: "react/jsx-runtime" -> "react", "@a/b/c" -> "@a/b". */
export function packageOf(specifier: string): string {
  const parts = specifier.split("/");

  return specifier.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0]!;
}

function canonical(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map(canonical).join(",")}]`;
  }

  if (value && typeof value === "object") {
    return `{${Object.entries(value as Record<string, unknown>)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`)
      .join(",")}}`;
  }

  return JSON.stringify(value);
}

/** Order-independent sha256 of the manifest, the value stored on snapshots and builds. */
export function manifestHash(manifest: RuntimeManifest): string {
  const sorted = {
    ...manifest,
    platforms: [...manifest.platforms].sort(),
    nativeModules: [...manifest.nativeModules].sort(),
    allowedImports: [...manifest.allowedImports].sort(),
    typeOnlyImports: [...manifest.typeOnlyImports].sort(),
    permissions: {
      ios: [...manifest.permissions.ios].sort(),
      android: [...manifest.permissions.android].sort(),
    },
  };

  return createHash("sha256").update(canonical(sorted)).digest("hex");
}

export interface ManifestIssue {
  code: string;
  detail?: string;
}

const strings = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((item) => typeof item === "string");

/**
 * Strict structural and consistency check. Returns every problem found; an empty list means the manifest can be
 * trusted as a policy. It does not prove the shell binary matches (the build and the worker check that).
 */
export function validateManifest(input: unknown): ManifestIssue[] {
  const issues: ManifestIssue[] = [];
  const add = (code: string, detail?: string) => issues.push({ code, detail });

  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return [{ code: "manifest_not_object" }];
  }

  const m = input as Record<string, unknown>;

  for (const key of Object.keys(m)) {
    if (!KEYS.includes(key)) {
      add("manifest_unknown_key", key);
    }
  }

  if (m.schemaVersion !== 1) {
    add("manifest_schema_version");
  }

  if (typeof m.baseShellCommit !== "string" || !/^[a-f0-9]{40}$/.test(m.baseShellCommit)) {
    add("manifest_shell_commit");
  }

  if (typeof m.runtimeVersion !== "string" || !m.runtimeVersion || m.runtimeVersion.length > 64) {
    add("manifest_runtime_version");
  }

  if (typeof m.dependencyLockHash !== "string" || !HASH.test(m.dependencyLockHash)) {
    add("manifest_lock_hash");
  }

  const platforms = m.platforms;

  if (
    !Array.isArray(platforms) ||
    platforms.length === 0 ||
    new Set(platforms).size !== platforms.length ||
    platforms.some((p) => p !== "ios" && p !== "android")
  ) {
    add("manifest_platforms");
  }

  const dependencies: Record<string, string> = {};

  if (!m.dependencies || typeof m.dependencies !== "object" || Array.isArray(m.dependencies)) {
    add("manifest_dependencies");
  } else {
    for (const [name, version] of Object.entries(m.dependencies)) {
      if (!PACKAGE_NAME.test(name)) {
        add("manifest_dependency_name", name);
        continue;
      }

      if (typeof version !== "string" || !EXACT_VERSION.test(version)) {
        add("manifest_dependency_version", name);
        continue;
      }

      dependencies[name] = version;
    }
  }

  if (!strings(m.nativeModules)) {
    add("manifest_native_modules");
  } else {
    for (const name of m.nativeModules) {
      if (!(name in dependencies)) {
        add("manifest_native_not_a_dependency", name);
      }
    }
  }

  const permissions = m.permissions as { ios?: unknown; android?: unknown } | undefined;

  if (!permissions || !strings(permissions.ios) || !strings(permissions.android)) {
    add("manifest_permissions");
  } else {
    for (const name of [...permissions.ios, ...permissions.android]) {
      if (!PERMISSION.test(name)) {
        add("manifest_permission_name", name);
      }
    }

    // A permission only makes sense with native code behind it, and the other way round for the camera.
    const hasNative = Array.isArray(m.nativeModules) && m.nativeModules.length > 0;

    if (!hasNative && (permissions.ios.length > 0 || permissions.android.length > 0)) {
      add("manifest_permission_without_native_module");
    }
  }

  for (const key of ["allowedImports", "typeOnlyImports"] as const) {
    const list = m[key];

    if (!strings(list) || new Set(list).size !== list.length) {
      add(`manifest_${key}`);
      continue;
    }

    for (const specifier of list) {
      if (specifier.startsWith(".") || specifier.startsWith("/") || !SPECIFIER.test(specifier)) {
        add(`manifest_${key}_specifier`, specifier);
      } else if (specifier !== SHELL_API_IMPORT && !(packageOf(specifier) in dependencies)) {
        // Importing something the binary does not contain would only fail at runtime on a device.
        add("manifest_import_not_a_dependency", specifier);
      }
    }
  }

  if (strings(m.allowedImports) && strings(m.typeOnlyImports)) {
    for (const specifier of m.typeOnlyImports) {
      if (m.allowedImports.includes(specifier)) {
        add("manifest_import_both_kinds", specifier);
      }
    }

    for (const required of LEGACY_ALLOWED_IMPORTS) {
      if (!m.allowedImports.includes(required)) {
        add("manifest_legacy_import_missing", required);
      }
    }
  }

  return issues;
}

/** Parses and checks; throws a fixed code (never the content) when the manifest cannot be trusted. */
export function parseManifest(input: unknown): RuntimeManifest {
  const issues = validateManifest(input);

  if (issues.length) {
    throw new Error(`manifest_invalid:${issues[0]!.code}`);
  }

  return input as RuntimeManifest;
}

/**
 * The module policy a source check uses. A parent without a manifest gets the legacy policy, so a new native
 * import is rejected for it exactly as before.
 */
export interface ImportPolicy {
  value: ReadonlySet<string>;
  typeOnly: ReadonlySet<string>;
}

export function importPolicy(manifest?: RuntimeManifest | null): ImportPolicy {
  return manifest
    ? {
        value: new Set(manifest.allowedImports),
        typeOnly: new Set(manifest.typeOnlyImports),
      }
    : { value: new Set(LEGACY_ALLOWED_IMPORTS), typeOnly: new Set() };
}

/** One sentence for the agent prompt, derived from the same policy the validator enforces. */
export function importRule(manifest?: RuntimeManifest | null): string {
  const names = [...importPolicy(manifest).value].filter((name) => packageOf(name) === name);

  return `Imports: ${names.join(", ")}, and relative files within src only.`;
}
