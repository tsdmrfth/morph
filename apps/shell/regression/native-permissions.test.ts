import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { ExpoConfig } from "expo/config";
import policy from "../runtime-policy.json";

// app.config.ts requires the Expo identity from the environment. These placeholders only let the config load
// here; the permission lists below do not depend on them. `require` keeps the assignment before the load.
process.env.EXPO_PROJECT_ID ??= "00000000-0000-4000-8000-000000000000";
process.env.EXPO_OWNER ??= "test-owner";

// eslint-disable-next-line @typescript-eslint/no-require-imports
const config = (require("../app.config") as { default: ExpoConfig }).default;

// The permissions the binary is built with (build configuration) must be exactly the ones the runtime manifest
// declares. This checks the build side only; whether a screen asks for, handles or loses a permission at run time
// is a separate flow with its own device checks.
const sorted = (values: string[]) => [...values].sort();

test("iOS usage descriptions in the build config match the declared permissions", () => {
  const declared = Object.keys(config.ios?.infoPlist ?? {}).filter((key) =>
    key.endsWith("UsageDescription"),
  );

  expect(sorted(declared)).toEqual(sorted(policy.permissions.ios));
});

test("Android permissions in the build config match the declared permissions", () => {
  expect(sorted(config.android?.permissions ?? [])).toEqual(sorted(policy.permissions.android));
});

// A library can add Android permissions through its own manifest, which the build merges in without any plugin.
// The config comparison above cannot see those, so read every native module's manifest: each permission must be
// declared in runtime-policy.json or blocked in the build config.
test("no native module adds an Android permission that is neither declared nor blocked", () => {
  const allowed = new Set([
    ...policy.permissions.android,
    ...(config.android?.blockedPermissions ?? []),
  ]);

  const unexpected: string[] = [];

  for (const name of policy.nativeModules) {
    const path = join(
      __dirname,
      "..",
      "node_modules",
      name,
      "android/src/main/AndroidManifest.xml",
    );

    if (!existsSync(path)) {
      continue;
    }

    for (const [, permission] of readFileSync(path, "utf8").matchAll(
      /<uses-permission[^>]*android:name="([^"]+)"/g,
    )) {
      if (!allowed.has(permission!)) {
        unexpected.push(`${name}: ${permission}`);
      }
    }
  }

  expect(unexpected).toEqual([]);
});

test("every blocked Android permission is one a library would otherwise add, not a declared one", () => {
  const declared = new Set(policy.permissions.android);

  expect((config.android?.blockedPermissions ?? []).filter((name) => declared.has(name))).toEqual(
    [],
  );
});
