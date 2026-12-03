import { useState } from "react";
import { ActivityIndicator, Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import { useAuth } from "./AuthProvider";
import { panelStyles as lightPanelStyles, darkPanelStyles } from "./panelStyles";

export function AuthPanel({ dark = false }: { dark?: boolean }) {
  const panelStyles = dark ? darkPanelStyles : lightPanelStyles;
  const auth = useAuth();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [focused, setFocused] = useState<"email" | "password" | null>(null);

  async function signIn() {
    if (!auth.client || busy || !email.trim() || !password) {
      return;
    }

    setBusy(true);
    setMessage(null);

    try {
      const { error } = await auth.client.auth.signInWithPassword({
        email: email.trim(),
        password,
      });

      if (error) {
        setMessage(
          error.code === "invalid_credentials"
            ? "Incorrect email or password."
            : error.code === "email_not_confirmed"
              ? "Verify your email address before signing in."
              : "Unable to sign in. Check your connection and try again.",
        );
      } else {
        setPassword("");
      }
    } catch {
      setMessage("Unable to sign in. Check your connection and try again.");
    } finally {
      setBusy(false);
    }
  }

  async function signOut() {
    if (!auth.client || busy) {
      return;
    }

    setBusy(true);
    setMessage(null);

    try {
      const { error } = await auth.client.auth.signOut({ scope: "local" });

      if (error) {
        setMessage("Unable to sign out. Try again.");
      }
    } catch {
      setMessage("Unable to sign out. Check your connection.");
    } finally {
      setBusy(false);
    }
  }

  if (auth.status === "unconfigured") {
    return (
      <Text style={panelStyles.notice}>
        Supabase is not configured. Public connection settings are required to sign in.
      </Text>
    );
  }

  if (auth.status === "loading") {
    return (
      <View accessibilityLabel="Verifying your session">
        <ActivityIndicator />
        <Text style={panelStyles.detail}>Verifying your session…</Text>
      </View>
    );
  }

  if (auth.status === "signedIn") {
    return (
      <View testID="auth-session">
        <Text style={panelStyles.detail}>Signed in as: {auth.user.email ?? "User"}</Text>
        <Pressable
          testID="auth-signout"
          accessibilityRole="button"
          disabled={busy}
          style={panelStyles.button}
          onPress={() => {
            void signOut();
          }}
        >
          <Text style={panelStyles.buttonText}>{busy ? "Please wait…" : "Sign out"}</Text>
        </Pressable>
        {message ? (
          <Text accessibilityLiveRegion="polite" style={panelStyles.notice}>
            {message}
          </Text>
        ) : null}
      </View>
    );
  }

  if (auth.status === "error") {
    return (
      <View>
        <Text style={panelStyles.notice}>
          Unable to verify your session. Check your connection.
        </Text>
        <Pressable
          testID="auth-retry"
          accessibilityRole="button"
          style={panelStyles.button}
          onPress={auth.retry}
        >
          <Text style={panelStyles.buttonText}>Verify again</Text>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          style={panelStyles.button}
          disabled={busy}
          onPress={() => {
            void signOut();
          }}
        >
          <Text style={panelStyles.buttonText}>Sign out</Text>
        </Pressable>
        {message ? (
          <Text accessibilityLiveRegion="polite" style={panelStyles.notice}>
            {message}
          </Text>
        ) : null}
      </View>
    );
  }

  const disabled = busy || !email.trim() || !password;

  return (
    <View testID="auth-form">
      <Text style={[styles.label, dark && styles.darkLabel]}>Email</Text>
      <TextInput
        testID="auth-email"
        accessibilityLabel="Email"
        placeholder="you@example.com"
        autoCapitalize="none"
        autoCorrect={false}
        keyboardType="email-address"
        autoComplete="email"
        textContentType="username"
        editable={!busy}
        value={email}
        onChangeText={setEmail}
        onFocus={() => setFocused("email")}
        onBlur={() => setFocused(null)}
        placeholderTextColor={dark ? "#abb2bf" : "#9a8a9e"}
        style={[styles.input, dark && styles.darkInput, focused === "email" && styles.focusedInput]}
      />
      <Text style={[styles.label, styles.passwordLabel, dark && styles.darkLabel]}>Password</Text>
      <TextInput
        testID="auth-password"
        accessibilityLabel="Password"
        placeholder="Your password"
        secureTextEntry
        autoCapitalize="none"
        autoCorrect={false}
        autoComplete="current-password"
        textContentType="password"
        editable={!busy}
        value={password}
        onChangeText={setPassword}
        onFocus={() => setFocused("password")}
        onBlur={() => setFocused(null)}
        onSubmitEditing={() => {
          void signIn();
        }}
        returnKeyType="go"
        placeholderTextColor={dark ? "#abb2bf" : "#9a8a9e"}
        style={[
          styles.input,
          dark && styles.darkInput,
          focused === "password" && styles.focusedInput,
        ]}
      />
      {message ? (
        <Text accessibilityLiveRegion="polite" style={styles.error}>
          {message}
        </Text>
      ) : null}
      <Pressable
        testID="auth-signin"
        accessibilityRole="button"
        accessibilityState={{ disabled }}
        disabled={disabled}
        onPress={() => {
          void signIn();
        }}
        style={({ pressed }) => [
          styles.primary,
          dark && styles.darkPrimary,
          disabled && panelStyles.disabled,
          pressed && styles.pressed,
        ]}
      >
        <Text style={[styles.primaryText, dark && styles.darkPrimaryText]}>
          {busy ? "Signing in…" : "Sign in"}
        </Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  label: { color: "#301c32", fontSize: 14, fontWeight: "600", marginBottom: 8, marginLeft: 6 },
  darkLabel: { color: "#d7dce5" },
  passwordLabel: { marginTop: 18 },
  input: {
    height: 56,
    paddingHorizontal: 22,
    borderRadius: 28,
    borderWidth: 1.5,
    borderColor: "#e4dce6",
    backgroundColor: "#ffffff",
    color: "#301c32",
    fontSize: 16,
  },
  darkInput: { backgroundColor: "#353b46", borderColor: "#353b46", color: "#faf7f2" },
  focusedInput: { borderColor: "#f5a65b" },
  error: { color: "#a4312f", fontSize: 14, lineHeight: 20, marginTop: 14, marginLeft: 6 },
  primary: {
    height: 56,
    borderRadius: 28,
    backgroundColor: "#282c34",
    alignItems: "center",
    justifyContent: "center",
    marginTop: 28,
  },
  darkPrimary: { backgroundColor: "#f5a65b" },
  primaryText: { color: "#faf7f2", fontSize: 16, fontWeight: "600" },
  darkPrimaryText: { color: "#282c34" },
  pressed: { opacity: 0.85 },
});
