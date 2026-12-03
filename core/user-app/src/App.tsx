import { StyleSheet, View } from "react-native";

export default function UserApp() {
  // Explicit OTA acceptance fixture. Leave unset for S0 and normal publishes.
  if (process.env.EXPO_PUBLIC_MORPH_TEST_CRASH === "1") {
    throw new Error("Morph controlled UserApp render failure");
  }

  return <View style={styles.page} />;
}

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: "#faf7f2" },
});
