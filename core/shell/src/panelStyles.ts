import { StyleSheet } from "react-native";

export const panelStyles = StyleSheet.create({
  title: { color: "#203d2c", fontSize: 24, fontWeight: "700" },
  detail: { color: "#516457", fontSize: 12, marginTop: 8 },
  notice: { color: "#6c5535", fontSize: 14, lineHeight: 21, marginTop: 12 },
  button: { backgroundColor: "#203d2c", padding: 15, borderRadius: 14, marginTop: 16 },
  buttonText: { color: "white", fontWeight: "600", textAlign: "center" },
  disabled: { opacity: 0.5 },
});
