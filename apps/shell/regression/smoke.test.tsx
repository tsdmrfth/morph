import React from "react";
import { act, create } from "react-test-renderer";
import UserApp from "../../../core/user-app/src/App";

// Whatever the agent builds must still be a screen that renders and unmounts without throwing.
test("the app screen renders and unmounts", async () => {
  let renderer: ReturnType<typeof create> | undefined;

  await act(async () => {
    renderer = create(<UserApp />);
  });

  expect(renderer?.toJSON()).not.toBeUndefined();

  await act(async () => {
    renderer?.unmount();
  });
});
