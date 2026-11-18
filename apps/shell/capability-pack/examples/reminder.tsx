import { useState } from "react";
import { Linking, Platform, Pressable, StyleSheet, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import * as Notifications from "expo-notifications";

// How a notification is shown while the app is open. Set once, when the module loads.
Notifications.setNotificationHandler({
  handleNotification: async () => ({
    shouldShowBanner: true,
    shouldShowList: true,
    shouldPlaySound: false,
    shouldSetBadge: false,
  }),
});

// Local reminders only: they are scheduled on this phone. There is no push server behind this app, so never
// request a push token.
export default function Reminder() {
  const [message, setMessage] = useState("");
  const [needsSettings, setNeedsSettings] = useState(false);

  const schedule = async () => {
    try {
      if (Platform.OS === "android") {
        // Android asks for the permission only after a channel exists.
        await Notifications.setNotificationChannelAsync("default", {
          name: "Reminders",
          importance: Notifications.AndroidImportance.DEFAULT,
        });
      }

      let permission = await Notifications.getPermissionsAsync();

      if (!permission.granted && permission.canAskAgain) {
        permission = await Notifications.requestPermissionsAsync();
      }

      if (!permission.granted) {
        setNeedsSettings(!permission.canAskAgain);
        setMessage("Notifications are not allowed for this app.");

        return;
      }

      await Notifications.scheduleNotificationAsync({
        content: { title: "Reminder", body: "Your ten seconds are up." },
        trigger: { type: Notifications.SchedulableTriggerInputTypes.TIME_INTERVAL, seconds: 10 },
      });

      setNeedsSettings(false);
      setMessage("Reminder set for ten seconds from now.");
    } catch {
      setMessage("The reminder could not be set.");
    }
  };

  const clear = async () => {
    try {
      await Notifications.cancelAllScheduledNotificationsAsync();
      setMessage("Reminders cleared.");
    } catch {
      setMessage("The reminders could not be cleared.");
    }
  };

  return (
    <SafeAreaView style={styles.page}>
      <Pressable
        testID="reminder-set"
        accessibilityRole="button"
        accessibilityLabel="Remind me in 10 seconds"
        style={styles.button}
        onPress={() => void schedule()}
      >
        <Text style={styles.label}>Remind me in 10 seconds</Text>
      </Pressable>
      <Pressable
        testID="reminder-clear"
        accessibilityRole="button"
        accessibilityLabel="Clear reminders"
        style={styles.button}
        onPress={() => void clear()}
      >
        <Text style={styles.label}>Clear reminders</Text>
      </Pressable>
      {message ? (
        <Text testID="reminder-message" style={styles.message}>
          {message}
        </Text>
      ) : null}
      {needsSettings ? (
        <Pressable
          testID="reminder-settings"
          accessibilityRole="button"
          accessibilityLabel="Open settings"
          style={styles.button}
          onPress={() => void Linking.openSettings()}
        >
          <Text style={styles.label}>Open settings</Text>
        </Pressable>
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
