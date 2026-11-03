import type { ComponentType, ReactNode } from "react";
import { KeyboardAvoidingView, Platform, ScrollView, StyleSheet, Text, View } from "react-native";
import { SafeAreaProvider, SafeAreaView } from "react-native-safe-area-context";
import { UserAppBoundary } from "./UserAppBoundary";
import { AuthProvider, useAuth } from "./AuthProvider";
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

const styles = StyleSheet.create({ root: { flex: 1, backgroundColor: "#f4f5ed" } });

function AuthGate({ children }: { children: ReactNode }) {
  const auth = useAuth();

  if (auth.status === "unconfigured" || auth.status === "signedIn") {
    return children;
  }

  return (
    <KeyboardAvoidingView
      style={styles.root}
      behavior={Platform.OS === "ios" ? "padding" : "height"}
    >
      <ScrollView
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{
          flexGrow: 1,
          justifyContent: "center",
          padding: 28,
          paddingBottom: 100,
        }}
      >
        <Text
          accessibilityRole="header"
          style={{ color: "#203d2c", fontSize: 32, fontWeight: "700", marginBottom: 24 }}
        >
          Morph’a hoş geldin.
        </Text>
        <AuthPanel />
      </ScrollView>
    </KeyboardAvoidingView>
  );
}
