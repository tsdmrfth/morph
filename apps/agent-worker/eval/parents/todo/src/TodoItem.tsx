import { Pressable, StyleSheet, Text } from "react-native";
import type { Todo } from "./types";

interface Props {
  todo: Todo;
  onToggle: (id: number) => void;
}

export default function TodoItem({ todo, onToggle }: Props) {
  return (
    <Pressable testID={`todo-${todo.id}`} style={styles.item} onPress={() => onToggle(todo.id)}>
      <Text style={todo.done ? styles.done : styles.open}>{todo.title}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  item: {
    paddingVertical: 12,
    paddingHorizontal: 16,
    borderBottomWidth: 1,
    borderColor: "#dddddd",
  },
  open: { fontSize: 18, color: "#222222" },
  done: { fontSize: 18, color: "#999999", textDecorationLine: "line-through" },
});
