import * as Updates from "expo-updates";

// Native OTA state is authoritative; a successful request is not proof that
// this device has an installable update.
export function useUpdateStatus() {
  const state = Updates.useUpdates();
  const runningId = state.currentlyRunning.updateId;

  const differs = (update: typeof state.availableUpdate) =>
    Boolean(
      update &&
      (update.type === Updates.UpdateInfoType.ROLLBACK
        ? !state.currentlyRunning.isEmbeddedLaunch
        : update.updateId && update.updateId !== runningId),
    );

  const pending = Updates.isEnabled && state.isUpdatePending && differs(state.downloadedUpdate);
  const available = Updates.isEnabled && state.isUpdateAvailable && differs(state.availableUpdate);

  return {
    pending,
    available,
    message: pending ? "Restart to apply" : available ? "Update available" : "",
  };
}
