import { useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import * as DocumentPicker from "expo-document-picker";
import * as Sharing from "expo-sharing";

type Picked = { name: string; uri: string; size?: number };

// Pick a file the user owns, show what was picked, and offer the system share sheet for it. Cancelling the
// picker and a device without sharing are ordinary outcomes with their own message.
export default function FileShare() {
  const [file, setFile] = useState<Picked | null>(null);
  const [message, setMessage] = useState("");

  const pick = async () => {
    try {
      const result = await DocumentPicker.getDocumentAsync({ copyToCacheDirectory: true });

      if (!result.canceled && result.assets[0]) {
        const { name, uri, size } = result.assets[0];

        setFile({ name, uri, size });
        setMessage("");
      }
    } catch {
      setMessage("The file could not be opened.");
    }
  };

  const share = async () => {
    if (!file) {
      return;
    }

    try {
      if (!(await Sharing.isAvailableAsync())) {
        setMessage("Sharing is not available on this device.");

        return;
      }

      await Sharing.shareAsync(file.uri);
    } catch {
      setMessage("The file could not be shared.");
    }
  };

  return (
    <SafeAreaView style={styles.page}>
      <Text testID="file-name" style={styles.message}>
        {file
          ? `${file.name}${file.size === undefined ? "" : ` (${file.size} bytes)`}`
          : "No file chosen"}
      </Text>
      <Pressable
        testID="file-pick"
        accessibilityRole="button"
        accessibilityLabel="Choose a file"
        style={styles.button}
        onPress={() => void pick()}
      >
        <Text style={styles.label}>Choose a file</Text>
      </Pressable>
      {file ? (
        <Pressable
          testID="file-share"
          accessibilityRole="button"
          accessibilityLabel="Share"
          style={styles.button}
          onPress={() => void share()}
        >
          <Text style={styles.label}>Share</Text>
        </Pressable>
      ) : null}
      {message ? (
        <Text testID="file-message" style={styles.message}>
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
