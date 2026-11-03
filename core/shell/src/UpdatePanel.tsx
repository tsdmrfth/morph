import { useState } from "react";
import { Pressable, Text } from "react-native";
import * as Updates from "expo-updates";
import { panelStyles as styles } from "./panelStyles";

type Phase = "idle" | "checking" | "ready" | "applying";

export function UpdatePanel() {
  const [phase, setPhase] = useState<Phase>("idle");
  const [message, setMessage] = useState<string | null>(null);
  const busy = phase === "checking" || phase === "applying";

  async function check() {
    setPhase("checking");
    setMessage(null);

    try {
      const result = await Updates.checkForUpdateAsync();

      if (!result.isAvailable) {
        setMessage("Bu runtime için yeni güncelleme yok.");
        setPhase("idle");

        return;
      }

      await Updates.fetchUpdateAsync();
      setPhase("ready");
      setMessage("Güncelleme indirildi. Yeniden başlatarak uygula.");
    } catch {
      setPhase("idle");

      setMessage(
        "Güncelleme kontrol edilemedi. Ağ bağlantısını ve EAS yapılandırmasını kontrol et.",
      );
    }
  }

  async function apply() {
    setPhase("applying");

    try {
      await Updates.reloadAsync();
    } catch {
      setPhase("ready");
      setMessage("Yeniden başlatılamadı. Uygulamayı kapatıp tekrar aç.");
    }
  }

  return (
    <>
      <Text selectable style={styles.detail}>
        Channel: {Updates.channel ?? "bağlı değil"}
      </Text>
      <Text selectable style={styles.detail}>
        Runtime: {Updates.runtimeVersion ?? "geliştirme"}
      </Text>
      <Text selectable testID="running-update-id" style={styles.detail}>
        Çalışan update: {Updates.updateId ?? "embedded / geliştirme"}
      </Text>
      <Text style={styles.detail}>Embedded: {String(Updates.isEmbeddedLaunch)}</Text>
      <Text style={styles.detail}>Acil başlangıç: {String(Updates.isEmergencyLaunch)}</Text>
      {Updates.isEnabled ? (
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ disabled: busy }}
          disabled={busy}
          style={[styles.button, busy && styles.disabled]}
          onPress={() => {
            void (phase === "ready" ? apply() : check());
          }}
        >
          <Text style={styles.buttonText}>
            {busy
              ? "Bekleniyor…"
              : phase === "ready"
                ? "Yeniden başlat ve uygula"
                : "Güncellemeyi kontrol et"}
          </Text>
        </Pressable>
      ) : (
        <Text style={styles.notice}>
          OTA kapalı. Doğrulama için EAS bağlı release binary gerekir.
        </Text>
      )}
      {message ? (
        <Text accessibilityLiveRegion="polite" style={styles.notice}>
          {message}
        </Text>
      ) : null}
    </>
  );
}
