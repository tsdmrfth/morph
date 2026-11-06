import { StyleSheet } from "react-native";

export const panelStyles = StyleSheet.create({
  title: { color: "#301c32", fontSize: 24, fontWeight: "700" },
  detail: { color: "#705f70", fontSize: 12, marginTop: 8 },
  notice: { color: "#705f70", fontSize: 14, lineHeight: 21, marginTop: 12 },
  button: { backgroundColor: "#301c32", padding: 15, borderRadius: 14, marginTop: 16 },
  buttonText: { color: "white", fontWeight: "600", textAlign: "center" },
  disabled: { opacity: 0.5 },
});

export const darkPanelStyles = StyleSheet.create({
  ...panelStyles,
  title: { ...panelStyles.title, color: "#faf7f2" },
  detail: { ...panelStyles.detail, color: "#abb2bf" },
  notice: { ...panelStyles.notice, color: "#d7dce5" },
  button: { ...panelStyles.button, backgroundColor: "#f5a65b" },
  buttonText: { ...panelStyles.buttonText, color: "#282c34" },
});
