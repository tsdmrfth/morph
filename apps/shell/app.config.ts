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

// Declared twice on purpose: in the plugins so the native project gets them, and in the config below so the
// regression suite can compare the build's permissions with runtime-policy.json without running a prebuild.
// Each text says what the permission is for in terms of the user's own app: it is shown by the system dialog.
const usage = {
  camera: "Camera is used only on screens of your app that ask to show it.",
  photos: "Photos are read only when you choose a picture inside your app.",
  faceId: "Face ID is used only to unlock the parts of your app that ask for it.",
  locationWhenInUse: "Location is used only while your app is open and a screen asks for it.",
  locationAlways:
    "Location can keep updating in the background for screens of your app that ask for it.",
};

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
    infoPlist: {
      NSCameraUsageDescription: usage.camera,
      NSPhotoLibraryUsageDescription: usage.photos,
      NSFaceIDUsageDescription: usage.faceId,
      NSLocationWhenInUseUsageDescription: usage.locationWhenInUse,
      NSLocationAlwaysAndWhenInUseUsageDescription: usage.locationAlways,
    },
  },
  android: {
    package: "com.morph.shell",
    permissions: [
      "android.permission.CAMERA",
      "android.permission.ACCESS_COARSE_LOCATION",
      "android.permission.ACCESS_FINE_LOCATION",
      "android.permission.ACCESS_BACKGROUND_LOCATION",
      "android.permission.FOREGROUND_SERVICE",
      "android.permission.FOREGROUND_SERVICE_LOCATION",
      "android.permission.POST_NOTIFICATIONS",
      "android.permission.RECEIVE_BOOT_COMPLETED",
      "android.permission.USE_BIOMETRIC",
      "android.permission.USE_FINGERPRINT",
    ],
    // Permissions a library manifest would add on its own. The regression suite fails when a library asks for
    // one that is neither declared in runtime-policy.json nor blocked here.
    blockedPermissions: [
      "android.permission.RECORD_AUDIO",
      "android.permission.READ_EXTERNAL_STORAGE",
      "android.permission.WRITE_EXTERNAL_STORAGE",
    ],
  },
  plugins: [
    // No microphone anywhere: the camera is for preview and scanning, audio recording stays out of the binary.
    [
      "expo-camera",
      { cameraPermission: usage.camera, microphonePermission: false, recordAudioAndroid: false },
    ],
    [
      "expo-image-picker",
      {
        photosPermission: usage.photos,
        cameraPermission: usage.camera,
        microphonePermission: false,
      },
    ],
    ["expo-local-authentication", { faceIDPermission: usage.faceId }],
    ["expo-secure-store", { faceIDPermission: usage.faceId }],
    "expo-document-picker",
    [
      "expo-location",
      {
        locationWhenInUsePermission: usage.locationWhenInUse,
        locationAlwaysAndWhenInUsePermission: usage.locationAlways,
        locationAlwaysPermission: false,
        motionUsagePermission: false,
        locationFullAccuracyPermission: false,
        isIosBackgroundLocationEnabled: true,
        isAndroidBackgroundLocationEnabled: true,
        isAndroidForegroundServiceEnabled: true,
      },
    ],
    "expo-notifications",
    "expo-task-manager",
    "expo-background-task",
  ],
  // Increment whenever the native surface changes; OTA preserves this contract. v4 was never built or published,
  // so the camera and the packages added after it share it.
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
