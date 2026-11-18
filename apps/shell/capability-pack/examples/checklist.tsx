import { useState } from "react";
import { FlatList, Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

interface Item {
  id: number;
  title: string;
  done: boolean;
}

export default function Checklist() {
  const [items, setItems] = useState<Item[]>([]);
  const [draft, setDraft] = useState("");

  const add = () => {
    const title = draft.trim();

    if (!title) {
      return;
    }

    setItems((current) => [...current, { id: current.length + 1, title, done: false }]);
    setDraft("");
  };

  const toggle = (id: number) =>
    setItems((current) =>
      current.map((item) => (item.id === id ? { ...item, done: !item.done } : item)),
    );

  return (
    <SafeAreaView style={styles.page}>
      <TextInput
        testID="draft"
        accessibilityLabel="New item"
        value={draft}
        onChangeText={setDraft}
        onSubmitEditing={add}
        style={styles.input}
      />
      <FlatList
        data={items}
        keyExtractor={(item) => String(item.id)}
        ListEmptyComponent={<Text style={styles.empty}>Nothing yet</Text>}
        renderItem={({ item }) => (
          <Pressable
            testID={`item-${item.id}`}
            accessibilityRole="checkbox"
            accessibilityState={{ checked: item.done }}
            onPress={() => toggle(item.id)}
          >
            <Text style={item.done ? styles.done : styles.row}>{item.title}</Text>
          </Pressable>
        )}
      />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1, padding: 16, backgroundColor: "#faf7f2" },
  input: { borderWidth: 1, borderColor: "#1f1b16", padding: 10, marginBottom: 12 },
  empty: { color: "#6b645b" },
  row: { paddingVertical: 8, fontSize: 16, color: "#1f1b16" },
  done: { paddingVertical: 8, fontSize: 16, color: "#6b645b", textDecorationLine: "line-through" },
});
