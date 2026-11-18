import { useState } from "react";
import { Linking, Pressable, StyleSheet, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { CameraView, useCameraPermissions } from "expo-camera";

// Ask for the camera only on this screen, handle every permission state, and offer a way out of each one.
export default function CameraScanner() {
  const [permission, requestPermission] = useCameraPermissions();
  const [facing, setFacing] = useState<"back" | "front">("back");
  const [result, setResult] = useState<string | null>(null);

  // Not an object yet while the current state is being read (null, and undefined in the test environment).
  // Check this first: reading permission.granted before it exists throws.
  if (!permission) {
    return <SafeAreaView style={styles.page} testID="camera-loading" />;
  }

  if (!permission.granted) {
    return (
      <SafeAreaView style={styles.page}>
        <Text style={styles.message}>This screen needs the camera to scan codes.</Text>
        {permission.canAskAgain ? (
          <Pressable
            testID="camera-allow"
            accessibilityRole="button"
            accessibilityLabel="Allow camera"
            style={styles.button}
            onPress={() => void requestPermission()}
          >
            <Text style={styles.label}>Allow camera</Text>
          </Pressable>
        ) : (
          // Denied and the system will not ask again: the only way back is the app's settings.
          <Pressable
            testID="camera-open-settings"
            accessibilityRole="button"
            accessibilityLabel="Open settings"
            style={styles.button}
            onPress={() => void Linking.openSettings()}
          >
            <Text style={styles.label}>Open settings</Text>
          </Pressable>
        )}
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView style={styles.page}>
      <CameraView
        testID="camera-view"
        style={styles.camera}
        facing={facing}
        barcodeScannerSettings={{ barcodeTypes: ["qr"] }}
        onBarcodeScanned={result === null ? ({ data }) => setResult(data) : undefined}
      />
      <Text testID="camera-result" style={styles.message}>
        {result ?? "Point the camera at a QR code"}
      </Text>
      <Pressable
        testID="camera-flip"
        accessibilityRole="button"
        accessibilityLabel="Switch camera"
        style={styles.button}
        onPress={() => setFacing(facing === "back" ? "front" : "back")}
      >
        <Text style={styles.label}>Switch camera</Text>
      </Pressable>
      {result !== null ? (
        <Pressable
          testID="camera-scan-again"
          accessibilityRole="button"
          accessibilityLabel="Scan again"
          style={styles.button}
          onPress={() => setResult(null)}
        >
          <Text style={styles.label}>Scan again</Text>
        </Pressable>
      ) : null}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: "#ffffff", padding: 16, justifyContent: "center" },
  camera: { height: 320 },
  message: { fontSize: 16, marginVertical: 16, textAlign: "center" },
  button: { backgroundColor: "#222222", padding: 12, marginVertical: 4, alignItems: "center" },
  label: { color: "#ffffff", fontSize: 16 },
});
