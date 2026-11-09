import React from "react";
import { act, create } from "react-test-renderer";
import CameraScanner from "../capability-pack/examples/camera-scanner";

// Real expo-camera, not a mock: a camera screen the agent builds is rendered by the suite exactly like this,
// so the module must load and the screen must render and unmount in the test environment.
test("a camera screen renders and unmounts with the real expo-camera module", async () => {
  let renderer: ReturnType<typeof create> | undefined;

  await act(async () => {
    renderer = create(<CameraScanner />);
  });

  expect(renderer?.toJSON()).not.toBeUndefined();

  await act(async () => {
    renderer?.unmount();
  });
});
