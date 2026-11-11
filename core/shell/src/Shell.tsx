import type { ComponentType, ReactNode } from "react";
import { KeyboardAvoidingView, Platform, ScrollView, StyleSheet, Text, View } from "react-native";
import { SafeAreaProvider, SafeAreaView } from "react-native-safe-area-context";
import { UserAppBoundary } from "./UserAppBoundary";
import { AuthProvider, isPastSignIn, useAuth } from "./AuthProvider";
import { AuthPanel } from "./AuthPanel";
import type { MobileAuthClient } from "./mobileAuth";
import { RequestOverlay } from "./RequestOverlay";

export function Shell({
  UserApp,
  authClient = null,
}: {
  UserApp: ComponentType;
  authClient?: MobileAuthClient | null;
}) {
  return (
    <AuthProvider client={authClient}>
      <SafeAreaProvider>
        <View style={styles.root}>
          <SafeAreaView style={styles.root}>
            <AuthGate>
              <UserAppBoundary>
                <UserApp />
              </UserAppBoundary>
            </AuthGate>
          </SafeAreaView>
          <RequestOverlay />
        </View>
      </SafeAreaProvider>
    </AuthProvider>
  );
}

const styles = StyleSheet.create({ root: { flex: 1, backgroundColor: "#faf7f2" } });

function AuthGate({ children }: { children: ReactNode }) {
  const auth = useAuth();

  if (isPastSignIn(auth.status)) {
    return children;
  }

  return (
    <KeyboardAvoidingView
      style={styles.root}
      behavior={Platform.OS === "ios" ? "padding" : "height"}
    >
      <ScrollView
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={authStyles.content}
        showsVerticalScrollIndicator={false}
      >
        <View style={authStyles.brand} accessibilityElementsHidden importantForAccessibility="no">
          <View style={authStyles.brandDot} />
          <Text style={authStyles.brandName}>Morph</Text>
        </View>
        <Text accessibilityRole="header" style={authStyles.title}>
          Welcome back.
        </Text>
        <Text style={authStyles.subtitle}>Sign in with your test account.</Text>
        <AuthPanel />
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const gate = {
  ink: "#282c34",
  plum: "#301c32",
  muted: "#705f70",
  accent: "#f5a65b",
};

const authStyles = StyleSheet.create({
  content: { flexGrow: 1, justifyContent: "center", paddingHorizontal: 28, paddingVertical: 40 },
  brand: { flexDirection: "row", alignItems: "center", gap: 8, marginBottom: 36 },
  brandDot: { width: 14, height: 14, borderRadius: 7, backgroundColor: gate.accent },
  brandName: { color: gate.ink, fontSize: 17, fontWeight: "700", letterSpacing: 0.4 },
  title: { color: gate.plum, fontSize: 36, fontWeight: "700", letterSpacing: -0.5 },
  subtitle: { color: gate.muted, fontSize: 16, lineHeight: 23, marginTop: 8, marginBottom: 32 },
});
