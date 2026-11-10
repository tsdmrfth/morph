import React from "react";
import { Linking } from "react-native";
import { act, create } from "react-test-renderer";
import BackgroundCheck from "../capability-pack/examples/background-task";
import LocationScreen from "../capability-pack/examples/location";
import PhotoPicker from "../capability-pack/examples/photo-picker";
import Reminder from "../capability-pack/examples/reminder";
import SecureNotes from "../capability-pack/examples/secure-notes";

type Permission = { granted: boolean; canAskAgain: boolean };

const allowed: Permission = { granted: true, canAskAgain: true };
const refused: Permission = { granted: false, canAskAgain: true };
const refusedForGood: Permission = { granted: false, canAskAgain: false };

const mockLocation = {
  foreground: jest.fn(async () => allowed),
  background: jest.fn(async () => allowed),
  position: jest.fn(async () => ({ coords: { latitude: 52.52, longitude: 13.405 } })),
  started: jest.fn(async () => false),
  start: jest.fn(async () => {}),
  stop: jest.fn(async () => {}),
};

const mockNotifications = {
  get: jest.fn(async () => refused),
  request: jest.fn(async () => refused),
  schedule: jest.fn(async () => "id"),
};

const mockImagePicker = {
  camera: jest.fn(async () => allowed),
  library: jest.fn(async () => ({ canceled: true, assets: null })),
  launchCamera: jest.fn(async () => ({ canceled: true, assets: null })),
};

const mockAuth = {
  hardware: jest.fn(async () => true),
  enrolled: jest.fn(async () => true),
  authenticate: jest.fn(async () => ({ success: false, error: "user_cancel" })),
};

const mockStore = { get: jest.fn(async () => null), set: jest.fn(async () => {}) };

const mockBackground = {
  status: jest.fn(async () => 2),
  register: jest.fn(async () => {}),
};

jest.mock("expo-location", () => ({
  Accuracy: { Balanced: 3 },
  requestForegroundPermissionsAsync: () => mockLocation.foreground(),
  requestBackgroundPermissionsAsync: () => mockLocation.background(),
  getCurrentPositionAsync: () => mockLocation.position(),
  hasStartedLocationUpdatesAsync: () => mockLocation.started(),
  startLocationUpdatesAsync: () => mockLocation.start(),
  stopLocationUpdatesAsync: () => mockLocation.stop(),
}));

jest.mock("expo-task-manager", () => ({
  defineTask: () => {},
  isTaskRegisteredAsync: async () => false,
}));

jest.mock("expo-notifications", () => ({
  setNotificationHandler: () => {},
  setNotificationChannelAsync: async () => {},
  AndroidImportance: { DEFAULT: 3 },
  SchedulableTriggerInputTypes: { TIME_INTERVAL: "timeInterval" },
  getPermissionsAsync: () => mockNotifications.get(),
  requestPermissionsAsync: () => mockNotifications.request(),
  scheduleNotificationAsync: () => mockNotifications.schedule(),
  cancelAllScheduledNotificationsAsync: async () => {},
}));

jest.mock("expo-image-picker", () => ({
  requestCameraPermissionsAsync: () => mockImagePicker.camera(),
  launchImageLibraryAsync: () => mockImagePicker.library(),
  launchCameraAsync: () => mockImagePicker.launchCamera(),
}));

jest.mock("expo-local-authentication", () => ({
  hasHardwareAsync: () => mockAuth.hardware(),
  isEnrolledAsync: () => mockAuth.enrolled(),
  authenticateAsync: () => mockAuth.authenticate(),
}));

jest.mock("expo-secure-store", () => ({
  getItemAsync: () => mockStore.get(),
  setItemAsync: () => mockStore.set(),
}));

jest.mock("expo-background-task", () => ({
  BackgroundTaskStatus: { Restricted: 1, Available: 2 },
  BackgroundTaskResult: { Success: 1, Failed: 2 },
  getStatusAsync: () => mockBackground.status(),
  registerTaskAsync: () => mockBackground.register(),
  unregisterTaskAsync: async () => {},
}));

async function render(screen: React.JSX.Element) {
  let renderer: ReturnType<typeof create> | undefined;

  await act(async () => {
    renderer = create(screen);
  });

  return renderer!;
}

const find = (renderer: ReturnType<typeof create>, testID: string) =>
  renderer.root.findAll((node) => node.props.testID === testID && typeof node.type === "string");

const text = (renderer: ReturnType<typeof create>, testID: string) =>
  JSON.stringify(find(renderer, testID)[0]?.props.children ?? "");

// Pressable keeps its handler on the component, not on the host view it renders.
async function press(renderer: ReturnType<typeof create>, testID: string) {
  await act(async () => {
    renderer.root
      .findAll(
        (node) => node.props.testID === testID && typeof node.props.onPress === "function",
      )[0]!
      .props.onPress();
  });
}

beforeEach(() => {
  jest.clearAllMocks();
  mockLocation.foreground.mockResolvedValue(allowed);
  mockLocation.background.mockResolvedValue(allowed);
  mockLocation.started.mockResolvedValue(false);
  mockNotifications.get.mockResolvedValue(refused);
  mockNotifications.request.mockResolvedValue(refused);
  mockImagePicker.camera.mockResolvedValue(allowed);
  mockAuth.hardware.mockResolvedValue(true);
  mockAuth.enrolled.mockResolvedValue(true);
  mockAuth.authenticate.mockResolvedValue({ success: false, error: "user_cancel" });
  mockBackground.status.mockResolvedValue(2);
});

// The permission flows the pack teaches, one state at a time. These check the screen's handling of each state;
// whether a real device shows the system prompt and honours "don't ask again" is a device check.
describe("location", () => {
  test("nothing is asked until the user chooses, and a permanent refusal leads to settings", async () => {
    mockLocation.foreground.mockResolvedValue(refusedForGood);
    const open = jest.spyOn(Linking, "openSettings").mockResolvedValue(undefined);
    const renderer = await render(<LocationScreen />);

    expect(mockLocation.foreground).not.toHaveBeenCalled();

    await press(renderer, "location-now");

    expect(mockLocation.position).not.toHaveBeenCalled();
    expect(find(renderer, "location-message")).toHaveLength(1);

    await press(renderer, "location-settings");

    expect(open).toHaveBeenCalledTimes(1);
  });

  test("a granted permission shows the position", async () => {
    const renderer = await render(<LocationScreen />);

    await press(renderer, "location-now");

    expect(text(renderer, "location-fix")).toContain("52.5200");
  });

  test("background updates are not started when the background permission is refused", async () => {
    mockLocation.background.mockResolvedValue(refused);
    const renderer = await render(<LocationScreen />);

    await press(renderer, "location-track");

    expect(mockLocation.foreground).toHaveBeenCalled();
    expect(mockLocation.start).not.toHaveBeenCalled();
  });

  test("the background permission is not asked when the foreground one is refused", async () => {
    mockLocation.foreground.mockResolvedValue(refused);
    const renderer = await render(<LocationScreen />);

    await press(renderer, "location-track");

    expect(mockLocation.background).not.toHaveBeenCalled();
    expect(mockLocation.start).not.toHaveBeenCalled();
  });

  test("with both permissions the updates start and can be stopped", async () => {
    const renderer = await render(<LocationScreen />);

    await press(renderer, "location-track");
    expect(mockLocation.start).toHaveBeenCalledTimes(1);

    await press(renderer, "location-track");
    expect(mockLocation.stop).toHaveBeenCalledTimes(1);
  });
});

describe("notifications", () => {
  test("nothing is scheduled while the permission is refused, and a permanent refusal leads to settings", async () => {
    mockNotifications.get.mockResolvedValue(refusedForGood);
    const renderer = await render(<Reminder />);

    expect(mockNotifications.request).not.toHaveBeenCalled();

    await press(renderer, "reminder-set");

    expect(mockNotifications.request).not.toHaveBeenCalled();
    expect(mockNotifications.schedule).not.toHaveBeenCalled();
    expect(find(renderer, "reminder-settings")).toHaveLength(1);
  });

  test("an askable permission is requested once, and a granted answer schedules the reminder", async () => {
    mockNotifications.request.mockResolvedValue(allowed);
    const renderer = await render(<Reminder />);

    await press(renderer, "reminder-set");

    expect(mockNotifications.request).toHaveBeenCalledTimes(1);
    expect(mockNotifications.schedule).toHaveBeenCalledTimes(1);
  });
});

describe("photos", () => {
  test("cancelling the library picker leaves the screen unchanged and shows no error", async () => {
    const renderer = await render(<PhotoPicker />);

    await press(renderer, "photo-choose");

    expect(find(renderer, "photo-empty")).toHaveLength(1);
    expect(find(renderer, "photo-message")).toHaveLength(0);
  });

  test("a camera refusal opens no camera, and a permanent one leads to settings", async () => {
    mockImagePicker.camera.mockResolvedValue(refusedForGood);
    const renderer = await render(<PhotoPicker />);

    await press(renderer, "photo-take");

    expect(mockImagePicker.launchCamera).not.toHaveBeenCalled();
    expect(find(renderer, "photo-settings")).toHaveLength(1);
  });
});

describe("biometrics and secure storage", () => {
  test("a phone without enrolled biometrics gets an explanation, not a lock screen", async () => {
    mockAuth.enrolled.mockResolvedValue(false);
    const renderer = await render(<SecureNotes />);

    expect(find(renderer, "notes-unavailable")).toHaveLength(1);
    expect(find(renderer, "notes-unlock")).toHaveLength(0);
  });

  test("a failed unlock keeps the note closed and reads nothing from storage", async () => {
    const renderer = await render(<SecureNotes />);

    await press(renderer, "notes-unlock");

    expect(mockAuth.authenticate).toHaveBeenCalledTimes(1);
    expect(mockStore.get).not.toHaveBeenCalled();
    expect(find(renderer, "notes-input")).toHaveLength(0);
  });

  test("a successful unlock opens the note", async () => {
    mockAuth.authenticate.mockResolvedValue({ success: true } as never);
    const renderer = await render(<SecureNotes />);

    await press(renderer, "notes-unlock");

    expect(find(renderer, "notes-input")).toHaveLength(1);
  });
});

describe("background task", () => {
  test("a device where background work is restricted shows a message and registers nothing", async () => {
    mockBackground.status.mockResolvedValue(1);
    const renderer = await render(<BackgroundCheck />);

    expect(find(renderer, "background-unavailable")).toHaveLength(1);
    expect(mockBackground.register).not.toHaveBeenCalled();
  });

  test("turning it on registers the task once", async () => {
    const renderer = await render(<BackgroundCheck />);

    await press(renderer, "background-toggle");

    expect(mockBackground.register).toHaveBeenCalledTimes(1);
  });
});
