import config from "../app.config";
import policy from "../runtime-policy.json";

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
