import type { ExpoConfig } from "expo/config";

// Public Expo project identity (never a token or service-role key). There is no built-in
// default: every installation uses its own EAS project. Run `pnpm shell:env` (or set the
// variables in your EAS environment) and use the same values for the build worker.
function required(name: string): string {
  const value = process.env[name];

  if (!value) {
    throw new Error(
      `${name} is not set. Create an EAS project (pnpm eas init), then set EXPO_PROJECT_ID and ` +
        "EXPO_OWNER in .env and run `pnpm shell:env`. See README.md.",
    );
  }

  return value;
}

const projectId = required("EXPO_PROJECT_ID");
const owner = required("EXPO_OWNER");

const config: ExpoConfig = {
  name: "Morph",
  slug: "morph-shell",
  owner,
  version: "1.0.0",
  orientation: "portrait",
  userInterfaceStyle: "light",
  scheme: "morph",
  ios: { bundleIdentifier: "com.morph.shell", supportsTablet: false },
  android: { package: "com.morph.shell" },
  // Increment whenever the native surface changes; OTA preserves this contract.
  runtimeVersion: "morph-sdk58-v3",
  updates: {
    url: `https://u.expo.dev/${projectId}`,
    // Also makes local release builds target the same channel as EAS builds.
    requestHeaders: { "expo-channel-name": "production" },
    checkAutomatically: "ON_LOAD",
    fallbackToCacheTimeout: 0,
  },
  extra: { eas: { projectId } },
};

export default config;
