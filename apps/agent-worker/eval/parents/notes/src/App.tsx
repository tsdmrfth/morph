import { useState } from "react";
import { Pressable, StyleSheet, Text, TextInput, View } from "react-native";

export default function UserApp() {
  const [notes, setNotes] = useState<string[]>([]);
  const [draft, setDraft] = useState("");

  const save = () => {
    if (draft.trim().length > 0) {
      setNotes([...notes, draft.trim()]);
      setDraft("");
    }
  };

  return (
    <View style={styles.page}>
      <Text style={styles.title}>Notes</Text>
      <TextInput
        testID="note-input"
        style={styles.input}
        value={draft}
        onChangeText={setDraft}
        placeholder="Write a note"
        multiline
      />
      <Pressable testID="note-save" style={styles.save} onPress={save}>
        <Text style={styles.saveLabel}>Save</Text>
      </Pressable>
      {notes.map((note, index) => (
        <Text key={index} style={styles.note}>
          {note}
        </Text>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: "#fffbe6", padding: 16, paddingTop: 64 },
  title: { fontSize: 32, fontWeight: "700", marginBottom: 16 },
  input: { borderWidth: 1, borderColor: "#cccccc", padding: 8, minHeight: 64 },
  save: { backgroundColor: "#222222", padding: 12, marginVertical: 8, alignItems: "center" },
  saveLabel: { color: "#ffffff", fontSize: 16 },
  note: { fontSize: 16, paddingVertical: 8 },
});
