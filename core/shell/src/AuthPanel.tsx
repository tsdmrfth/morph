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
      <TextInput
        testID="auth-email"
        accessibilityLabel="Email"
        placeholder="Email"
        autoCapitalize="none"
        autoCorrect={false}
        keyboardType="email-address"
        autoComplete="email"
        textContentType="username"
        editable={!busy}
        value={email}
        onChangeText={setEmail}
        placeholderTextColor={dark ? "#abb2bf" : "#826c88"}
        style={[styles.input, dark && styles.darkInput]}
      />
      <TextInput
        testID="auth-password"
        accessibilityLabel="Password"
        placeholder="Password"
        secureTextEntry
        autoCapitalize="none"
        autoCorrect={false}
        autoComplete="current-password"
        textContentType="password"
        editable={!busy}
        value={password}
        onChangeText={setPassword}
        placeholderTextColor={dark ? "#abb2bf" : "#826c88"}
        style={[styles.input, dark && styles.darkInput]}
      />
      <Pressable
        testID="auth-signin"
        accessibilityRole="button"
        accessibilityState={{ disabled }}
        disabled={disabled}
        style={[panelStyles.button, disabled && panelStyles.disabled]}
        onPress={() => {
          void signIn();
        }}
      >
        <Text style={panelStyles.buttonText}>{busy ? "Signing in…" : "Sign in"}</Text>
      </Pressable>
      <Text style={panelStyles.detail}>Sign in with your test account.</Text>
      {message ? (
        <Text accessibilityLiveRegion="polite" style={panelStyles.notice}>
          {message}
        </Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  darkInput: { backgroundColor: "#353b46", color: "#faf7f2" },
  input: {
    backgroundColor: "#eee8ee",
    padding: 16,
    borderRadius: 14,
    marginTop: 12,
    color: "#301c32",
    fontSize: 16,
  },
});
