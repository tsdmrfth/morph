import { useState } from "react";
import { ActivityIndicator, Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import { useAuth } from "./AuthProvider";
import { panelStyles } from "./panelStyles";

export function AuthPanel() {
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
            ? "E-posta veya şifre hatalı."
            : error.code === "email_not_confirmed"
              ? "Giriş yapmadan önce e-posta adresini doğrula."
              : "Giriş yapılamadı. Bağlantını kontrol edip tekrar dene.",
        );
      } else {
        setPassword("");
      }
    } catch {
      setMessage("Giriş yapılamadı. Bağlantını kontrol edip tekrar dene.");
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
        setMessage("Çıkış yapılamadı. Tekrar dene.");
      }
    } catch {
      setMessage("Çıkış yapılamadı. Bağlantını kontrol et.");
    } finally {
      setBusy(false);
    }
  }

  if (auth.status === "unconfigured") {
    return (
      <Text style={panelStyles.notice}>
        Supabase yapılandırılmadı. Oturum açma için public bağlantı ayarları gerekiyor.
      </Text>
    );
  }

  if (auth.status === "loading") {
    return (
      <View accessibilityLabel="Oturum doğrulanıyor">
        <ActivityIndicator />
        <Text style={panelStyles.detail}>Oturum doğrulanıyor…</Text>
      </View>
    );
  }

  if (auth.status === "signedIn") {
    return (
      <View testID="auth-session">
        <Text style={panelStyles.detail}>Giriş yapıldı: {auth.user.email ?? "Kullanıcı"}</Text>
        <Pressable
          testID="auth-signout"
          accessibilityRole="button"
          disabled={busy}
          style={panelStyles.button}
          onPress={() => {
            void signOut();
          }}
        >
          <Text style={panelStyles.buttonText}>{busy ? "Bekleniyor…" : "Çıkış yap"}</Text>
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
        <Text style={panelStyles.notice}>Oturum doğrulanamadı. Ağ bağlantısını kontrol et.</Text>
        <Pressable
          testID="auth-retry"
          accessibilityRole="button"
          style={panelStyles.button}
          onPress={auth.retry}
        >
          <Text style={panelStyles.buttonText}>Tekrar doğrula</Text>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          style={panelStyles.button}
          disabled={busy}
          onPress={() => {
            void signOut();
          }}
        >
          <Text style={panelStyles.buttonText}>Oturumu kapat</Text>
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
        accessibilityLabel="E-posta"
        placeholder="E-posta"
        autoCapitalize="none"
        autoCorrect={false}
        keyboardType="email-address"
        autoComplete="email"
        textContentType="username"
        editable={!busy}
        value={email}
        onChangeText={setEmail}
        style={styles.input}
      />
      <TextInput
        testID="auth-password"
        accessibilityLabel="Şifre"
        placeholder="Şifre"
        secureTextEntry
        autoCapitalize="none"
        autoCorrect={false}
        autoComplete="current-password"
        textContentType="password"
        editable={!busy}
        value={password}
        onChangeText={setPassword}
        style={styles.input}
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
        <Text style={panelStyles.buttonText}>{busy ? "Giriş yapılıyor…" : "Giriş yap"}</Text>
      </Pressable>
      <Text style={panelStyles.detail}>Tek test hesabınla giriş yap.</Text>
      {message ? (
        <Text accessibilityLiveRegion="polite" style={panelStyles.notice}>
          {message}
        </Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  input: {
    backgroundColor: "#edf0e5",
    padding: 16,
    borderRadius: 14,
    marginTop: 12,
    color: "#203d2c",
    fontSize: 16,
  },
});
