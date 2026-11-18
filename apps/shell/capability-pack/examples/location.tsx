import { useEffect, useState } from "react";
import { Linking, Pressable, StyleSheet, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import * as Location from "expo-location";
import * as SecureStore from "expo-secure-store";
import * as TaskManager from "expo-task-manager";

const TRACKING = "location-tracking";

// A background task is defined when the module loads, never inside a component. It runs without a screen: keep it
// short, and keep what it learns in storage, because nothing is on screen to show it.
TaskManager.defineTask<{ locations: Location.LocationObject[] }>(
  TRACKING,
  async ({ data, error }) => {
    const last = data?.locations?.at(-1);

    if (!error && last) {
      await SecureStore.setItemAsync(
        "last-fix",
        `${last.coords.latitude},${last.coords.longitude}`,
      );
    }
  },
);

// Foreground location first; background updates are a second, separate request the user chooses.
export default function LocationScreen() {
  const [fix, setFix] = useState<string | null>(null);
  const [message, setMessage] = useState("");
  const [needsSettings, setNeedsSettings] = useState(false);
  const [tracking, setTracking] = useState(false);

  useEffect(() => {
    let alive = true;

    void (async () => {
      try {
        const started = await Location.hasStartedLocationUpdatesAsync(TRACKING);

        if (alive) {
          setTracking(started === true);
        }
      } catch {
        // Not available here: leave tracking off.
      }
    })();

    return () => {
      alive = false;
    };
  }, []);

  // Returns true only when the permission is granted; otherwise explains and offers the settings.
  const allowed = async (request: () => Promise<Location.LocationPermissionResponse>) => {
    const permission = await request();

    if (permission.granted) {
      setNeedsSettings(false);

      return true;
    }

    setNeedsSettings(!permission.canAskAgain);
    setMessage("Location is not allowed for this app.");

    return false;
  };

  const locate = async () => {
    try {
      if (await allowed(Location.requestForegroundPermissionsAsync)) {
        const position = await Location.getCurrentPositionAsync({
          accuracy: Location.Accuracy.Balanced,
        });

        setFix(`${position.coords.latitude.toFixed(4)}, ${position.coords.longitude.toFixed(4)}`);
        setMessage("");
      }
    } catch {
      setMessage("The location could not be read.");
    }
  };

  const track = async () => {
    try {
      if (
        (await allowed(Location.requestForegroundPermissionsAsync)) &&
        (await allowed(Location.requestBackgroundPermissionsAsync))
      ) {
        await Location.startLocationUpdatesAsync(TRACKING, {
          accuracy: Location.Accuracy.Balanced,
          foregroundService: {
            notificationTitle: "Location",
            notificationBody: "Updating your location",
          },
        });

        setTracking(true);
        setMessage("");
      }
    } catch {
      setMessage("Updates could not be started.");
    }
  };

  const stop = async () => {
    try {
      await Location.stopLocationUpdatesAsync(TRACKING);
      setTracking(false);
    } catch {
      setMessage("Updates could not be stopped.");
    }
  };

  return (
    <SafeAreaView style={styles.page}>
      <Text testID="location-fix" style={styles.message}>
        {fix ?? "No location yet"}
      </Text>
      <Pressable
        testID="location-now"
        accessibilityRole="button"
        accessibilityLabel="Show my location"
        style={styles.button}
        onPress={() => void locate()}
      >
        <Text style={styles.label}>Show my location</Text>
      </Pressable>
      <Pressable
        testID="location-track"
        accessibilityRole="button"
        accessibilityLabel={tracking ? "Stop updates" : "Keep updating in the background"}
        style={styles.button}
        onPress={() => void (tracking ? stop() : track())}
      >
        <Text style={styles.label}>
          {tracking ? "Stop updates" : "Keep updating in the background"}
        </Text>
      </Pressable>
      {message ? (
        <Text testID="location-message" style={styles.message}>
          {message}
        </Text>
      ) : null}
      {needsSettings ? (
        <Pressable
          testID="location-settings"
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
