import { useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";

export default function UserApp() {
  const [count, setCount] = useState(0);

  return (
    <View style={styles.page}>
      <Text testID="counter-value" style={styles.value}>
        {count}
      </Text>
      <View style={styles.row}>
        <Pressable testID="decrement" style={styles.button} onPress={() => setCount(count - 1)}>
          <Text style={styles.label}>-</Text>
        </Pressable>
        <Pressable testID="increment" style={styles.button} onPress={() => setCount(count + 1)}>
          <Text style={styles.label}>+</Text>
        </Pressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: "#faf7f2", alignItems: "center", justifyContent: "center" },
  value: { fontSize: 64, color: "#222222" },
  row: { flexDirection: "row", marginTop: 24 },
  button: { backgroundColor: "#e0d8cc", paddingHorizontal: 24, paddingVertical: 12, margin: 8 },
  label: { fontSize: 28, color: "#222222" },
});
