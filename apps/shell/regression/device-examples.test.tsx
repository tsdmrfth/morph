import React from "react";
import { act, create } from "react-test-renderer";
import BackgroundCheck from "../capability-pack/examples/background-task";
import FileShare from "../capability-pack/examples/file-share";
import NavigationExample from "../capability-pack/examples/navigation";
import LocationScreen from "../capability-pack/examples/location";
import PhotoPicker from "../capability-pack/examples/photo-picker";
import Reminder from "../capability-pack/examples/reminder";
import SecureNotes from "../capability-pack/examples/secure-notes";

// Real modules, not mocks: a screen the agent builds from one of these packages is rendered by the suite exactly
// like this, so each module must load in the test environment and the screen must render and unmount.
const screens: [string, () => React.JSX.Element][] = [
  ["photo picker", () => <PhotoPicker />],
  ["secure notes with biometrics", () => <SecureNotes />],
  ["file picker and sharing", () => <FileShare />],
  ["location with a background task", () => <LocationScreen />],
  ["local reminders", () => <Reminder />],
  ["background task", () => <BackgroundCheck />],
  ["navigation with tabs and a stack", () => <NavigationExample />],
];

test.each(screens)("%s renders and unmounts with the real modules", async (_name, screen) => {
  let renderer: ReturnType<typeof create> | undefined;

  await act(async () => {
    renderer = create(screen());
  });

  expect(renderer?.toJSON()).not.toBeUndefined();

  await act(async () => {
    renderer?.unmount();
  });
});
