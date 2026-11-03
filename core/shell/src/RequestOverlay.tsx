import { useEffect, useState } from "react";
import {
  BackHandler,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { panelStyles } from "./panelStyles";
import { AuthPanel } from "./AuthPanel";
import { useAuth } from "./AuthProvider";
import { RequestPanel } from "./RequestPanel";
import { UpdatePanel } from "./UpdatePanel";

export function RequestOverlay() {
  const [open, setOpen] = useState(false);
  const [hasOpened, setHasOpened] = useState(false);
  const insets = useSafeAreaInsets();
  const auth = useAuth();

  useEffect(() => {
    if (!open) {
      return;
    }

    const subscription = BackHandler.addEventListener("hardwareBackPress", () => {
      setOpen(false);

      return true;
    });

    return () => subscription.remove();
  }, [open]);

  return (
    <View pointerEvents="box-none" style={StyleSheet.absoluteFill}>
      {!open ? (
        <Pressable
          testID="morph-overlay"
          accessibilityRole="button"
          accessibilityLabel="Morph panelini aç"
          style={[styles.floating, { bottom: Math.max(insets.bottom, 16) + 12 }]}
          onPress={() => {
            setHasOpened(true);
            setOpen(true);
          }}
        >
          <Text style={styles.floatingText}>✦ Morph</Text>
        </Pressable>
      ) : null}
      {/* Keep panel controls in the application's responder root on iOS. */}
      {hasOpened ? (
        <View
          testID="morph-panel"
          accessibilityViewIsModal={open}
          importantForAccessibility={open ? "yes" : "no-hide-descendants"}
          style={[StyleSheet.absoluteFill, !open && styles.hidden]}
        >
          <KeyboardAvoidingView
            style={[styles.modal, { paddingTop: insets.top, paddingBottom: insets.bottom }]}
            behavior={Platform.OS === "ios" ? "padding" : "height"}
          >
            <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
              <View style={styles.header}>
                <Text accessibilityRole="header" style={panelStyles.title}>
                  Morph
                </Text>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="Morph panelini kapat"
                  style={styles.close}
                  onPress={() => setOpen(false)}
                >
                  <Text>Kapat</Text>
                </Pressable>
              </View>
              <Text style={styles.label}>UYGULAMANI ŞEKİLLENDİR</Text>
              <RequestPanel key={auth.user?.id ?? "signed-out"} />
              <Text style={styles.label}>OTURUM</Text>
              <AuthPanel />
              <Text style={styles.label}>CİHAZDA ÇALIŞAN SÜRÜM</Text>
              <UpdatePanel />
            </ScrollView>
          </KeyboardAvoidingView>
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  hidden: { display: "none" },
  floating: {
    position: "absolute",
    right: 20,
    paddingHorizontal: 24,
    paddingVertical: 17,
    backgroundColor: "#203d2c",
    borderRadius: 30,
    elevation: 8,
  },
  floatingText: { color: "white", fontSize: 16, fontWeight: "700" },
  modal: { flex: 1, backgroundColor: "#fafbf5" },
  content: { padding: 24, paddingBottom: 40 },
  header: { flexDirection: "row", justifyContent: "space-between", alignItems: "center" },
  close: { padding: 14, backgroundColor: "#e8eddf", borderRadius: 14 },
  label: { marginTop: 28, fontSize: 11, letterSpacing: 2, color: "#516457", fontWeight: "700" },
  input: {
    minHeight: 120,
    padding: 16,
    backgroundColor: "#edf0e5",
    borderRadius: 16,
    marginTop: 14,
    fontSize: 16,
    color: "#203d2c",
  },
});
