import type { ExpoConfig } from "expo/config";

// Public project identity, never an EXPO_PUBLIC token or service-role key.
const projectId = "700796af-417d-4d13-8ee2-f34cfe4f825c";
const owner = "tsdmrfth";

// Declared twice on purpose: in the plugin so the native project gets it, and in the config below so the
// regression suite can compare the build's permissions with runtime-policy.json without running a prebuild.
const cameraUsage = "Camera is used only on screens of your app that ask to show it.";

const config: ExpoConfig = {
  name: "Morph",
  slug: "morph-shell",
  owner,
  version: "1.0.0",
  orientation: "portrait",
  userInterfaceStyle: "light",
  scheme: "morph",
  ios: {
    bundleIdentifier: "com.morph.shell",
    supportsTablet: false,
    infoPlist: { NSCameraUsageDescription: cameraUsage },
  },
  android: { package: "com.morph.shell", permissions: ["android.permission.CAMERA"] },
  // No microphone: the camera is for preview and scanning only, so audio recording stays out of the binary.
  plugins: [
    [
      "expo-camera",
      { cameraPermission: cameraUsage, microphonePermission: false, recordAudioAndroid: false },
    ],
  ],
  // Increment whenever the native surface changes; OTA preserves this contract.
  runtimeVersion: "morph-sdk58-v4",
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
