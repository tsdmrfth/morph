import { useState } from "react";
import { Image, Linking, Pressable, StyleSheet, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import * as ImagePicker from "expo-image-picker";

// Picking from the library needs no permission screen. Taking a photo does: ask only after the user chose it,
// and answer every refusal with a message and a way forward.
export default function PhotoPicker() {
  const [uri, setUri] = useState<string | null>(null);
  const [message, setMessage] = useState("");
  const [needsSettings, setNeedsSettings] = useState(false);

  const show = (result: ImagePicker.ImagePickerResult) => {
    // A cancelled pick is a normal outcome, not an error.
    if (!result.canceled && result.assets[0]) {
      setUri(result.assets[0].uri);
      setMessage("");
    }
  };

  const choose = async () => {
    try {
      show(await ImagePicker.launchImageLibraryAsync({ mediaTypes: ["images"], quality: 0.8 }));
    } catch {
      setMessage("The photo could not be opened.");
    }
  };

  const takePhoto = async () => {
    try {
      const permission = await ImagePicker.requestCameraPermissionsAsync();

      if (!permission.granted) {
        setNeedsSettings(!permission.canAskAgain);
        setMessage("Taking a photo needs the camera.");

        return;
      }

      setNeedsSettings(false);
      show(await ImagePicker.launchCameraAsync({ quality: 0.8 }));
    } catch {
      setMessage("The camera could not be opened.");
    }
  };

  return (
    <SafeAreaView style={styles.page}>
      {uri ? (
        <Image
          testID="photo-preview"
          source={{ uri }}
          style={styles.preview}
          accessibilityLabel="Chosen photo"
        />
      ) : (
        <Text testID="photo-empty" style={styles.message}>
          No photo yet
        </Text>
      )}
      <Pressable
        testID="photo-choose"
        accessibilityRole="button"
        accessibilityLabel="Choose a photo"
        style={styles.button}
        onPress={() => void choose()}
      >
        <Text style={styles.label}>Choose a photo</Text>
      </Pressable>
      <Pressable
        testID="photo-take"
        accessibilityRole="button"
        accessibilityLabel="Take a photo"
        style={styles.button}
        onPress={() => void takePhoto()}
      >
        <Text style={styles.label}>Take a photo</Text>
      </Pressable>
      {message ? (
        <Text testID="photo-message" style={styles.message}>
          {message}
        </Text>
      ) : null}
      {needsSettings ? (
        <Pressable
          testID="photo-settings"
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
  preview: { height: 240, marginBottom: 16 },
  message: { fontSize: 16, marginVertical: 12, textAlign: "center" },
  button: { backgroundColor: "#222222", padding: 12, marginVertical: 4, alignItems: "center" },
  label: { color: "#ffffff", fontSize: 16 },
});
