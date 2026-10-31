import { StyleSheet, Text, View } from "react-native";

export default function UserApp() {
  // Explicit OTA acceptance fixture. Leave unset for S0 and normal publishes.
  if (process.env.EXPO_PUBLIC_MORPH_TEST_CRASH === "1") {
    throw new Error("Morph controlled UserApp render failure");
  }
  return (
    <View style={styles.page}>
      <Text style={styles.label}>MORPH / S0</Text>
      <Text style={styles.title}>Bir fikirle başla</Text>
      <Text style={styles.body}>
        Burası senin uygulaman. İlk isteğinle birlikte şekillenecek.
      </Text>
      <Text style={styles.version}>S0 · İlk çalışan kaynak</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1, justifyContent: "center", padding: 28, backgroundColor: "#f4f5ed" },
  label: { color: "#42634d", fontSize: 12, fontWeight: "700", letterSpacing: 3 },
  title: { color: "#203d2c", fontSize: 42, fontWeight: "700", marginTop: 20 },
  body: { color: "#5c6b60", fontSize: 18, lineHeight: 28, marginTop: 16 },
  version: { color: "#5c6b60", fontSize: 12, marginTop: 32 },
});
