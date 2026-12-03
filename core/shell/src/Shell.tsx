import type { ComponentType, ReactNode } from "react";
import { KeyboardAvoidingView, Platform, ScrollView, StyleSheet, Text, View } from "react-native";
import { SafeAreaProvider, SafeAreaView } from "react-native-safe-area-context";
import { UserAppBoundary } from "./UserAppBoundary";
import { AuthProvider, isPastSignIn, useAuth } from "./AuthProvider";
import { AuthPanel } from "./AuthPanel";
import { MorphMark } from "./MorphMark";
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
          <AuthGate>
            <UserAppBoundary>
              <UserApp />
            </UserAppBoundary>
          </AuthGate>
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
    <SafeAreaView style={styles.root}>
      <KeyboardAvoidingView
        style={styles.root}
        behavior={Platform.OS === "ios" ? "padding" : "height"}
      >
        <ScrollView
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={authStyles.content}
          showsVerticalScrollIndicator={false}
        >
          <View style={authStyles.emblem}>
            <View style={authStyles.emblemMark}>
              <View style={authStyles.emblemScale}>
                <MorphMark />
              </View>
            </View>
          </View>
          <Text accessibilityRole="header" style={authStyles.title}>
            Welcome back.
          </Text>
          <Text style={authStyles.subtitle}>Sign in with your test account.</Text>
          <AuthPanel />
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const gate = {
  ink: "#282c34",
  plum: "#301c32",
  muted: "#705f70",
  accent: "#f5a65b",
};

const authStyles = StyleSheet.create({
  content: { flexGrow: 1, paddingHorizontal: 28, paddingTop: 72, paddingBottom: 40 },
  emblem: { alignItems: "center", marginBottom: 40 },
  emblemMark: {
    width: 104,
    height: 104,
    borderRadius: 52,
    backgroundColor: gate.ink,
    alignItems: "center",
    justifyContent: "center",
  },
  emblemScale: { transform: [{ scale: 1.9 }] },
  title: {
    color: gate.plum,
    fontSize: 36,
    fontWeight: "700",
    letterSpacing: -0.5,
    textAlign: "center",
  },
  subtitle: {
    color: gate.muted,
    fontSize: 16,
    lineHeight: 23,
    marginTop: 8,
    marginBottom: 32,
    textAlign: "center",
  },
});
