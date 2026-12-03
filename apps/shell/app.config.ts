import type { ExpoConfig } from "expo/config";

// Public Expo project identity (never a token or service-role key). Override these with your
// own EAS project via EXPO_PROJECT_ID / EXPO_OWNER; the defaults belong to the original project
// and do not grant publishing access. Keep the same values in the build worker's environment.
const projectId = process.env.EXPO_PROJECT_ID || "700796af-417d-4d13-8ee2-f34cfe4f825c";
const owner = process.env.EXPO_OWNER || "tsdmrfth";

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
