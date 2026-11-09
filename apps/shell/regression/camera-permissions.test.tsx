import React from "react";
import { Linking } from "react-native";
import { act, create } from "react-test-renderer";
import CameraScanner from "../capability-pack/examples/camera-scanner";

type Permission = { granted: boolean; canAskAgain: boolean } | null;

let mockPermission: Permission = null;
const mockRequest = jest.fn(async () => mockPermission);

jest.mock("expo-camera", () => {
  const { View } = jest.requireActual("react-native");

  return {
    CameraView: View,
    useCameraPermissions: () => [mockPermission, mockRequest],
  };
});

async function render() {
  let renderer: ReturnType<typeof create> | undefined;

  await act(async () => {
    renderer = create(<CameraScanner />);
  });

  return renderer!;
}

const find = (renderer: ReturnType<typeof create>, testID: string) =>
  renderer.root.findAll((node) => node.props.testID === testID && typeof node.type === "string");

// Pressable keeps its handler on the component, not on the host view it renders.
const press = (renderer: ReturnType<typeof create>, testID: string) =>
  renderer.root
    .findAll((node) => node.props.testID === testID && typeof node.props.onPress === "function")[0]!
    .props.onPress();

beforeEach(() => {
  mockPermission = null;
  mockRequest.mockClear();
});

// The permission flow the pack teaches, one state at a time. These check the screen's handling of each state;
// whether a real device shows the system prompt and honours "don't ask again" is a device check.
test("while the permission is unknown nothing is asked and no camera is shown", async () => {
  const renderer = await render();

  expect(find(renderer, "camera-loading")).toHaveLength(1);
  expect(find(renderer, "camera-view")).toHaveLength(0);
  expect(mockRequest).not.toHaveBeenCalled();
});

test("not granted but askable: the user chooses to allow, and only then is the system asked", async () => {
  mockPermission = { granted: false, canAskAgain: true };
  const renderer = await render();

  expect(mockRequest).not.toHaveBeenCalled();
  expect(find(renderer, "camera-view")).toHaveLength(0);

  await act(async () => {
    press(renderer, "camera-allow");
  });

  expect(mockRequest).toHaveBeenCalledTimes(1);
});

test("denied for good: no new request, the way out is the settings", async () => {
  mockPermission = { granted: false, canAskAgain: false };
  const open = jest.spyOn(Linking, "openSettings").mockResolvedValue(undefined);
  const renderer = await render();

  expect(find(renderer, "camera-allow")).toHaveLength(0);

  await act(async () => {
    press(renderer, "camera-open-settings");
  });

  expect(open).toHaveBeenCalledTimes(1);
  expect(mockRequest).not.toHaveBeenCalled();
  open.mockRestore();
});

test("granted: the camera shows; permission taken away while open falls back, and leaving unmounts cleanly", async () => {
  mockPermission = { granted: true, canAskAgain: true };
  const renderer = await render();

  expect(find(renderer, "camera-view")).toHaveLength(1);

  mockPermission = { granted: false, canAskAgain: false };

  await act(async () => {
    renderer.update(<CameraScanner />);
  });

  expect(find(renderer, "camera-view")).toHaveLength(0);
  expect(find(renderer, "camera-open-settings")).toHaveLength(1);

  await act(async () => {
    renderer.unmount();
  });
});
