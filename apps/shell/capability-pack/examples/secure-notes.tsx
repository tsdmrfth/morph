import { useEffect, useState } from "react";
import { Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import * as LocalAuthentication from "expo-local-authentication";
import * as SecureStore from "expo-secure-store";

// Keys may only contain letters, digits, ".", "-" and "_". Values are small strings, not documents.
const KEY = "private-note";

type Gate = "checking" | "locked" | "open" | "unavailable";

// A note kept in secure storage behind Face ID / fingerprint. A phone without biometrics enrolled is a normal
// case: say so, do not leave the user on a locked screen with no way forward.
export default function SecureNotes() {
  const [gate, setGate] = useState<Gate>("checking");
  const [note, setNote] = useState("");
  const [message, setMessage] = useState("");

  useEffect(() => {
    let alive = true;

    void (async () => {
      try {
        const ready =
          (await LocalAuthentication.hasHardwareAsync()) &&
          (await LocalAuthentication.isEnrolledAsync());

        if (alive) {
          setGate(ready ? "locked" : "unavailable");
        }
      } catch {
        if (alive) {
          setGate("unavailable");
        }
      }
    })();

    return () => {
      alive = false;
    };
  }, []);

  const unlock = async () => {
    try {
      const result = await LocalAuthentication.authenticateAsync({
        promptMessage: "Unlock your note",
      });

      if (!result.success) {
        setMessage("Not unlocked.");

        return;
      }

      setNote((await SecureStore.getItemAsync(KEY)) ?? "");
      setMessage("");
      setGate("open");
    } catch {
      setMessage("The note could not be opened.");
    }
  };

  const save = async () => {
    try {
      await SecureStore.setItemAsync(KEY, note);
      setMessage("Saved.");
    } catch {
      setMessage("The note could not be saved.");
    }
  };

  if (gate === "checking") {
    return <SafeAreaView style={styles.page} testID="notes-checking" />;
  }

  if (gate === "unavailable") {
    return (
      <SafeAreaView style={styles.page}>
        <Text testID="notes-unavailable" style={styles.message}>
          Set up Face ID or a fingerprint on this phone to keep a private note.
        </Text>
      </SafeAreaView>
    );
  }

  if (gate === "locked") {
    return (
      <SafeAreaView style={styles.page}>
        <Pressable
          testID="notes-unlock"
          accessibilityRole="button"
          accessibilityLabel="Unlock"
          style={styles.button}
          onPress={() => void unlock()}
        >
          <Text style={styles.label}>Unlock</Text>
        </Pressable>
        {message ? (
          <Text testID="notes-message" style={styles.message}>
            {message}
          </Text>
        ) : null}
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView style={styles.page}>
      <TextInput
        testID="notes-input"
        accessibilityLabel="Private note"
        style={styles.input}
        value={note}
        onChangeText={setNote}
        multiline
      />
      <Pressable
        testID="notes-save"
        accessibilityRole="button"
        accessibilityLabel="Save"
        style={styles.button}
        onPress={() => void save()}
      >
        <Text style={styles.label}>Save</Text>
      </Pressable>
      {message ? (
        <Text testID="notes-message" style={styles.message}>
          {message}
        </Text>
      ) : null}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: "#ffffff", padding: 16, justifyContent: "center" },
  input: {
    borderWidth: 1,
    borderColor: "#cccccc",
    minHeight: 120,
    padding: 8,
    textAlignVertical: "top",
  },
  message: { fontSize: 16, marginVertical: 12, textAlign: "center" },
  button: { backgroundColor: "#222222", padding: 12, marginVertical: 4, alignItems: "center" },
  label: { color: "#ffffff", fontSize: 16 },
});
