import { useReducer } from "react";
import { StyleSheet, Switch, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

interface Settings {
  sound: boolean;
  reminders: boolean;
}

type Action = { type: "toggle-sound" } | { type: "toggle-reminders" };

function reduce(state: Settings, action: Action): Settings {
  return action.type === "toggle-sound"
    ? { ...state, sound: !state.sound }
    : { ...state, reminders: !state.reminders };
}

export default function ToggleSettings() {
  const [settings, dispatch] = useReducer(reduce, { sound: true, reminders: false });

  return (
    <SafeAreaView style={styles.page}>
      <View style={styles.row}>
        <Text style={styles.label}>Sound</Text>
        <Switch
          testID="sound"
          accessibilityLabel="Sound"
          value={settings.sound}
          onValueChange={() => dispatch({ type: "toggle-sound" })}
        />
      </View>
      <View style={styles.row}>
        <Text style={styles.label}>Reminders</Text>
        <Switch
          testID="reminders"
          accessibilityLabel="Reminders"
          value={settings.reminders}
          onValueChange={() => dispatch({ type: "toggle-reminders" })}
        />
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1, padding: 16, backgroundColor: "#faf7f2" },
  row: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingVertical: 12,
  },
  label: { fontSize: 16, color: "#1f1b16" },
});
