import { useCallback, useEffect, useRef, useState, type ComponentRef } from "react";
import { Platform, Pressable, ScrollView, Text, TextInput, View } from "react-native";
import * as Updates from "expo-updates";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { useAuth } from "./AuthProvider";
import { panelStyles as styles } from "./panelStyles";

const labels: Record<string, string> = {
  request_queued: "İstek kuyruğa alındı",
  request_running: "Agent başladı",
  agent_sonnet: "Sonnet çalışıyor",
  agent_opus: "Opus ile onarılıyor",
  tool_list_dir: "Dosyalar listeleniyor",
  tool_read_file: "Kaynak okunuyor",
  tool_write_file: "Kaynak yazılıyor",
  static_check: "Kaynak kontrolleri",
  repair_static: "Kaynak hatası onarılıyor",
  repair_compiler: "Derleme hatası onarılıyor",
  runner_validation: "İzole typecheck ve export",
  snapshot_stored: "Snapshot kaydedildi",
  request_publishing: "Yayın kuyruğunda",
  build_export: "Yayın hazırlanıyor",
  eas_publish: "EAS'e yayınlanıyor",
  request_succeeded: "Tamamlandı",
  request_failed: "İş başarısız",
  request_reconcile_required: "Yayın sonucu kontrol edilmeli",
};

type Event = { id: number; code: string; created_at: string };

const terminal = ["succeeded", "failed", "reconcile_required"];

export function RequestPanel() {
  const auth = useAuth();
  const owner = auth.user?.id;
  const [url, setUrl] = useState("");
  const [draft, setDraft] = useState("");
  const [requestId, setRequestId] = useState<string | null>(null);
  const [status, setStatus] = useState("");
  const [events, setEvents] = useState<Event[]>([]);
  const [message, setMessage] = useState("");
  const [sending, setSending] = useState(false);
  const [connectionError, setConnectionError] = useState(false);
  const logView = useRef<ComponentRef<typeof ScrollView>>(null);
  const cursor = useRef(0);
  const generation = useRef(0);

  useEffect(() => {
    const current = ++generation.current;
    setRequestId(null);
    setEvents([]);
    setStatus("");
    setMessage("");
    setSending(false);
    setConnectionError(false);
    cursor.current = 0;

    if (owner) {
      void AsyncStorage.getItem(`morph.request.${owner}`)
        .then((value) => {
          if (current !== generation.current || !value) {
            return;
          }

          try {
            const saved = JSON.parse(value);

            if (typeof saved.url !== "string" || typeof saved.requestId !== "string") {
              return;
            }

            setUrl(saved.url);
            setRequestId(saved.requestId);

            if (terminal.includes(saved.status)) {
              setStatus(saved.status);

              const cached: Event[] = Array.isArray(saved.events)
                ? saved.events
                    .filter(
                      (event: Event) =>
                        event &&
                        Number.isSafeInteger(event.id) &&
                        typeof event.code === "string" &&
                        typeof event.created_at === "string",
                    )
                    .slice(-1000)
                : [];

              setEvents(cached);
              cursor.current = cached.at(-1)?.id ?? 0;
            }
          } catch {
            /* reset invalid local state */
          }
        })
        .catch(() => {
          /* unavailable cache does not block a fresh request */
        });
    }

    return () => {
      generation.current++;
    };
  }, [owner]);

  useEffect(() => {
    if (!owner || !requestId || !terminal.includes(status)) {
      return;
    }

    void AsyncStorage.setItem(
      `morph.request.${owner}`,
      JSON.stringify({ url: url.trim(), requestId, status, events }),
    ).catch(() => {
      /* the server remains authoritative if local persistence fails */
    });
  }, [owner, requestId, status, events, url]);

  const call = useCallback(
    async (path: string, body?: unknown, signal?: AbortSignal) => {
      const base = new URL(url.trim());

      if (
        base.protocol !== "https:" ||
        base.username ||
        base.password ||
        base.search ||
        base.hash ||
        base.pathname !== "/"
      ) {
        throw new Error("https_url_required");
      }

      const session = await auth.client?.auth.getSession();
      const token = session?.data.session?.access_token;

      if (!token) {
        throw new Error("signed_out");
      }

      const response = await fetch(`${base.origin}${path}`, {
        method: body ? "POST" : "GET",
        signal,
        headers: {
          Authorization: `Bearer ${token}`,
          ...(body ? { "Content-Type": "application/json" } : {}),
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });

      const data = await response.json();

      if (!response.ok) {
        throw new Error(
          data.error === "device_update_required" ? "device_update_required" : "request_failed",
        );
      }

      return data;
    },
    [url, auth.client],
  );

  useEffect(() => {
    if (!requestId || !owner || terminal.includes(status)) {
      return;
    }

    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    const controller = new AbortController();

    const poll = async () => {
      try {
        const state = await call(`/requests/${requestId}`, undefined, controller.signal);

        const log = await call(
          `/requests/${requestId}/events?after=${cursor.current}`,
          undefined,
          controller.signal,
        );

        if (cancelled) {
          return;
        }

        setConnectionError(false);
        setMessage("");
        const incoming = log.events as Event[];

        if (incoming.length < 100 || !terminal.includes(state.status)) {
          setStatus(state.status);
        }

        if (incoming.length) {
          cursor.current = incoming[incoming.length - 1]!.id;
          setEvents((previous) => [...previous, ...incoming].slice(-1000));
        }
      } catch {
        if (!cancelled) {
          setConnectionError(true);

          setMessage(
            "Backend'e ulaşılamıyor; isteğin durumu doğrulanamıyor. HTTPS adresini kontrol et. Bağlanınca loglar yeniden alınacak.",
          );
        }
      }

      if (!cancelled) {
        timer = setTimeout(() => {
          void poll();
        }, 1000);
      }
    };

    void poll();

    return () => {
      cancelled = true;
      controller.abort();
      clearTimeout(timer);
    };
  }, [requestId, owner, call, status]);

  async function submit() {
    const current = generation.current;
    setSending(true);
    setMessage("");
    setConnectionError(false);

    try {
      if (!Updates.updateId || !Updates.runtimeVersion || Platform.OS !== "ios") {
        throw new Error("release_required");
      }

      const result = await call("/requests", {
        request: draft,
        updateId: Updates.updateId,
        runtimeVersion: Updates.runtimeVersion,
        platform: Platform.OS,
        publish: true,
      });

      if (current !== generation.current) {
        return;
      }

      cursor.current = 0;
      setEvents([]);
      setStatus("queued");
      setRequestId(result.requestId);

      await AsyncStorage.setItem(
        `morph.request.${owner}`,
        JSON.stringify({ url: url.trim(), requestId: result.requestId, status: "queued" }),
      );
    } catch (error) {
      if (current === generation.current) {
        setMessage(
          error instanceof Error && error.message === "device_update_required"
            ? "Önce aşağıdan güncellemeyi indir ve yeniden başlat."
            : "İstek gönderilemedi. HTTPS adresini, oturumunu ve çalışan işi kontrol et.",
        );
      }
    } finally {
      if (current === generation.current) {
        setSending(false);
      }
    }
  }

  const busy = sending || Boolean(requestId && !terminal.includes(status));
  const disabled = auth.status !== "signedIn" || busy || !draft.trim() || !url.trim();

  return (
    <View>
      <TextInput
        accessibilityLabel="Backend HTTPS adresi"
        placeholder="https://…"
        value={url}
        editable={!sending}
        autoCapitalize="none"
        autoCorrect={false}
        onChangeText={setUrl}
        style={{
          padding: 14,
          backgroundColor: "#edf0e5",
          borderRadius: 14,
          marginTop: 12,
          color: "#203d2c",
        }}
      />
      <TextInput
        accessibilityLabel="Uygulama değişiklik isteği"
        multiline
        placeholder="Uygulaman nasıl değişsin?"
        value={draft}
        editable={!busy}
        maxLength={4000}
        onChangeText={setDraft}
        style={{
          padding: 14,
          minHeight: 100,
          backgroundColor: "#edf0e5",
          borderRadius: 14,
          marginTop: 12,
          color: "#203d2c",
          textAlignVertical: "top",
        }}
      />
      <Pressable
        testID="request-submit"
        accessibilityRole="button"
        accessibilityState={{ disabled }}
        disabled={disabled}
        style={[styles.button, disabled && styles.disabled]}
        onPress={() => {
          void submit();
        }}
      >
        <Text style={styles.buttonText}>
          {sending
            ? "Gönderiliyor…"
            : busy
              ? connectionError
                ? "Bağlantı bekleniyor…"
                : !status
                  ? "Durum kontrol ediliyor…"
                  : "Çalışıyor…"
              : "İstek gönder ve yayınla"}
        </Text>
      </Pressable>
      {!requestId && !sending ? (
        <Text style={styles.notice}>İstek gönderilmedi; çalışan iş yok.</Text>
      ) : null}
      {requestId ? (
        <Text selectable style={styles.detail}>
          İstek: {requestId}
        </Text>
      ) : null}
      <ScrollView
        ref={logView}
        nestedScrollEnabled
        style={{ maxHeight: 240 }}
        onContentSizeChange={() => logView.current?.scrollToEnd({ animated: true })}
      >
        {events.map((event) => (
          <Text key={event.id} style={styles.detail}>
            {new Date(event.created_at).toLocaleTimeString()} ·{" "}
            {labels[event.code] ?? "İş ilerliyor"}
          </Text>
        ))}
      </ScrollView>
      {status === "succeeded" ? (
        <Text style={styles.notice}>
          Tamamlandı. Aşağıdan güncellemeyi kontrol et ve yeniden başlat.
        </Text>
      ) : null}
      {status === "failed" || status === "reconcile_required" ? (
        <Text style={styles.notice}>İş tamamlanamadı. Logları kontrol et.</Text>
      ) : null}
      {message ? (
        <Text accessibilityLiveRegion="polite" style={styles.notice}>
          {message}
        </Text>
      ) : null}
    </View>
  );
}
