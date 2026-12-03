import { useState } from "react";
import { Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import TodoItem from "./TodoItem";
import type { Todo } from "./types";

export default function UserApp() {
  const [todos, setTodos] = useState<Todo[]>([{ id: 1, title: "Buy milk", done: false }]);
  const [draft, setDraft] = useState("");

  const add = () => {
    const title = draft.trim();

    if (title.length > 0) {
      setTodos([...todos, { id: todos.length + 1, title, done: false }]);
      setDraft("");
    }
  };

  const toggle = (id: number) =>
    setTodos(todos.map((todo) => (todo.id === id ? { ...todo, done: !todo.done } : todo)));

  return (
    <View style={styles.page}>
      <Text style={styles.title}>Todos</Text>
      <View style={styles.row}>
        <TextInput
          testID="todo-input"
          style={styles.input}
          value={draft}
          onChangeText={setDraft}
          placeholder="New todo"
        />
        <Pressable testID="todo-add" style={styles.add} onPress={add}>
          <Text style={styles.addLabel}>Add</Text>
        </Pressable>
      </View>
      {todos.map((todo) => (
        <TodoItem key={todo.id} todo={todo} onToggle={toggle} />
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: "#ffffff", paddingTop: 64 },
  title: { fontSize: 32, fontWeight: "700", paddingHorizontal: 16, marginBottom: 16 },
  row: { flexDirection: "row", paddingHorizontal: 16, marginBottom: 8 },
  input: { flex: 1, borderWidth: 1, borderColor: "#cccccc", padding: 8 },
  add: { backgroundColor: "#2266dd", paddingHorizontal: 16, justifyContent: "center" },
  addLabel: { color: "#ffffff", fontSize: 16 },
});
