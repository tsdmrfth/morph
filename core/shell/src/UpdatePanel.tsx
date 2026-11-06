import { useUpdateStatus } from "./useUpdateStatus";
import { useState } from "react";
import { Pressable, Text } from "react-native";
import * as Updates from "expo-updates";
import { panelStyles, darkPanelStyles } from "./panelStyles";

type Phase = "idle" | "checking" | "ready" | "applying";

export function UpdatePanel({ dark = false }: { dark?: boolean }) {
  const update = useUpdateStatus();
  const styles = dark ? darkPanelStyles : panelStyles;
  const [phase, setPhase] = useState<Phase>("idle");
  const [message, setMessage] = useState<string | null>(null);
  const busy = phase === "checking" || phase === "applying";

  async function check() {
    setPhase("checking");
    setMessage(null);

    try {
      const result = await Updates.checkForUpdateAsync();

      if (!result.isAvailable) {
        setMessage("No new update is available for this runtime.");
        setPhase("idle");

        return;
      }

      await Updates.fetchUpdateAsync();
      setPhase("ready");
      setMessage("Update downloaded. Restart to apply it.");
    } catch {
      setPhase("idle");

      setMessage("Unable to check for updates. Check your connection and EAS configuration.");
    }
  }

  async function apply() {
    setPhase("applying");

    try {
      await Updates.reloadAsync();
    } catch {
      setPhase("ready");
      setMessage("Unable to restart. Close and reopen the app.");
    }
  }

  return (
    <>
      <Text selectable style={styles.detail}>
        Channel: {Updates.channel ?? "not connected"}
      </Text>
      <Text selectable style={styles.detail}>
        Runtime: {Updates.runtimeVersion ?? "development"}
      </Text>
      <Text selectable testID="running-update-id" style={styles.detail}>
        Current update: {Updates.updateId ?? "embedded / development"}
      </Text>
      <Text style={styles.detail}>Embedded: {String(Updates.isEmbeddedLaunch)}</Text>
      <Text style={styles.detail}>Emergency launch: {String(Updates.isEmergencyLaunch)}</Text>
      {Updates.isEnabled ? (
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ disabled: busy }}
          disabled={busy}
          style={[styles.button, busy && styles.disabled]}
          onPress={() => {
            void (update.pending ? apply() : check());
          }}
        >
          <Text style={styles.buttonText}>
            {busy ? "Please wait…" : update.pending ? "Restart and apply" : "Check for updates"}
          </Text>
        </Pressable>
      ) : (
        <Text style={styles.notice}>
          OTA updates are disabled. An EAS-linked release build is required.
        </Text>
      )}
      {message ? (
        <Text accessibilityLiveRegion="polite" style={styles.notice}>
          {message}
        </Text>
      ) : null}
    </>
  );
}
