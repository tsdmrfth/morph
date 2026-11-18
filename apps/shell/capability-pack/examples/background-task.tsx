import { useEffect, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import * as BackgroundTask from "expo-background-task";
import * as SecureStore from "expo-secure-store";
import * as TaskManager from "expo-task-manager";

const TASK = "background-check";

// Defined when the module loads, never inside a component. The system decides when it runs (at best about every
// 15 minutes, and not at all in low-power mode), so a screen can never promise a time. It has no screen: keep it
// short and keep its result in storage.
TaskManager.defineTask(TASK, async () => {
  try {
    await SecureStore.setItemAsync("last-background-run", new Date().toISOString());

    return BackgroundTask.BackgroundTaskResult.Success;
  } catch {
    return BackgroundTask.BackgroundTaskResult.Failed;
  }
});

export default function BackgroundCheck() {
  const [available, setAvailable] = useState<boolean | null>(null);
  const [on, setOn] = useState(false);
  const [lastRun, setLastRun] = useState<string | null>(null);
  const [message, setMessage] = useState("");

  useEffect(() => {
    let alive = true;

    void (async () => {
      try {
        const status = await BackgroundTask.getStatusAsync();
        const registered = await TaskManager.isTaskRegisteredAsync(TASK);
        const last = await SecureStore.getItemAsync("last-background-run");

        if (alive) {
          setAvailable(status === BackgroundTask.BackgroundTaskStatus.Available);
          setOn(registered === true);
          setLastRun(last ?? null);
        }
      } catch {
        if (alive) {
          setAvailable(false);
        }
      }
    })();

    return () => {
      alive = false;
    };
  }, []);

  const toggle = async () => {
    try {
      if (on) {
        await BackgroundTask.unregisterTaskAsync(TASK);
      } else {
        await BackgroundTask.registerTaskAsync(TASK, { minimumInterval: 15 });
      }

      setOn(!on);
      setMessage("");
    } catch {
      setMessage("The background check could not be changed.");
    }
  };

  if (available === null) {
    return <SafeAreaView style={styles.page} testID="background-checking" />;
  }

  if (!available) {
    return (
      <SafeAreaView style={styles.page}>
        <Text testID="background-unavailable" style={styles.message}>
          Background checks are not available on this device right now.
        </Text>
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView style={styles.page}>
      <Text testID="background-last" style={styles.message}>
        {lastRun ? `Last ran ${lastRun}` : "Has not run yet"}
      </Text>
      <Pressable
        testID="background-toggle"
        accessibilityRole="button"
        accessibilityLabel={on ? "Turn off" : "Turn on"}
        style={styles.button}
        onPress={() => void toggle()}
      >
        <Text style={styles.label}>{on ? "Turn off" : "Turn on"}</Text>
      </Pressable>
      {message ? (
        <Text testID="background-message" style={styles.message}>
          {message}
        </Text>
      ) : null}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: "#ffffff", padding: 16, justifyContent: "center" },
  message: { fontSize: 16, marginVertical: 12, textAlign: "center" },
  button: { backgroundColor: "#222222", padding: 12, marginVertical: 4, alignItems: "center" },
  label: { color: "#ffffff", fontSize: 16 },
});
