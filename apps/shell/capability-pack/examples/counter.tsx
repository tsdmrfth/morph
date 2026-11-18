import { useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

export default function Counter() {
  const [count, setCount] = useState(0);

  return (
    <SafeAreaView style={styles.page}>
      <Text testID="count" accessibilityLiveRegion="polite" style={styles.count}>
        {count}
      </Text>
      <Pressable
        testID="increment"
        accessibilityRole="button"
        accessibilityLabel="Add one"
        onPress={() => setCount((value) => value + 1)}
        style={styles.button}
      >
        <Text style={styles.label}>Add one</Text>
      </Pressable>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1, alignItems: "center", justifyContent: "center", backgroundColor: "#faf7f2" },
  count: { fontSize: 48, color: "#1f1b16" },
  button: { marginTop: 16, paddingHorizontal: 20, paddingVertical: 12, backgroundColor: "#1f1b16" },
  label: { color: "#faf7f2", fontSize: 16 },
});
