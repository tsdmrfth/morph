import { useState } from "react";
import { KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { panelStyles } from "./panelStyles";
import { AuthPanel } from "./AuthPanel";
import { UpdatePanel } from "./UpdatePanel";

export function RequestOverlay() {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState("");
  const insets = useSafeAreaInsets();
  return (
    <View pointerEvents="box-none" style={StyleSheet.absoluteFill}>
      <Pressable testID="morph-overlay" accessibilityRole="button" accessibilityLabel="Morph panelini aç"
        style={[styles.floating, { bottom: Math.max(insets.bottom, 16) + 12 }]}
        onPress={() => setOpen(true)}>
        <Text style={styles.floatingText}>✦ Morph</Text>
      </Pressable>
      <Modal visible={open} animationType="slide" onRequestClose={() => setOpen(false)}>
        <KeyboardAvoidingView style={[styles.modal, { paddingTop: insets.top, paddingBottom: insets.bottom }]}
          behavior={Platform.OS === "ios" ? "padding" : "height"}>
          <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
            <View style={styles.header}>
              <Text accessibilityRole="header" style={panelStyles.title}>Morph</Text>
              <Pressable accessibilityRole="button" accessibilityLabel="Morph panelini kapat"
                style={styles.close} onPress={() => setOpen(false)}><Text>Kapat</Text></Pressable>
            </View>
            <Text style={styles.label}>UYGULAMANI ŞEKİLLENDİR</Text>
            <TextInput accessibilityLabel="Uygulama değişiklik isteği" multiline
              placeholder="Uygulaman nasıl değişsin?" value={draft} onChangeText={setDraft}
              style={styles.input} textAlignVertical="top" />
            <Pressable testID="request-submit" accessibilityRole="button" accessibilityState={{ disabled: true }} disabled
              style={[panelStyles.button, panelStyles.disabled]}>
              <Text style={panelStyles.buttonText}>İstek gönder · Yakında</Text>
            </Pressable>
            <Text style={panelStyles.notice}>Backend bağlantısı bekleniyor. İstek gönderilmedi; çalışan iş yok.</Text>
            <Text style={styles.label}>OTURUM</Text>
            <AuthPanel />
            <Text style={styles.label}>CİHAZDA ÇALIŞAN SÜRÜM</Text>
            <UpdatePanel />
          </ScrollView>
        </KeyboardAvoidingView>
      </Modal>
    </View>
  );
}
const styles = StyleSheet.create({
  floating: { position: "absolute", right: 20, paddingHorizontal: 24, paddingVertical: 17, backgroundColor: "#203d2c", borderRadius: 30, elevation: 8 },
  floatingText: { color: "white", fontSize: 16, fontWeight: "700" },
  modal: { flex: 1, backgroundColor: "#fafbf5" },
  content: { padding: 24, paddingBottom: 40 },
  header: { flexDirection: "row", justifyContent: "space-between", alignItems: "center" },
  close: { padding: 14, backgroundColor: "#e8eddf", borderRadius: 14 },
  label: { marginTop: 28, fontSize: 11, letterSpacing: 2, color: "#516457", fontWeight: "700" },
  input: { minHeight: 120, padding: 16, backgroundColor: "#edf0e5", borderRadius: 16, marginTop: 14, fontSize: 16, color: "#203d2c" },
});
