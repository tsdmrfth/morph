import { useCallback, useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  Keyboard,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StatusBar,
  StyleSheet,
  Text,
  TextInput,
  useWindowDimensions,
  View,
} from "react-native";
import { SafeAreaProvider, SafeAreaView } from "react-native-safe-area-context";
import { AuthPanel } from "./AuthPanel";
import { useUpdateStatus } from "./useUpdateStatus";
import { UpdatePanel } from "./UpdatePanel";
import { VersionHistory } from "./VersionHistory";
import { MorphMark } from "./MorphMark";
import { SettingsTabs } from "./SettingsTabs";
import { RequestStatus } from "./RequestStatus";
import * as Updates from "expo-updates";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { useAuth } from "./AuthProvider";

const labels: Record<string, string> = {
  request_queued: "Request queued",
  request_running: "Reviewing your idea…",
  agent_sonnet: "Planning your changes…",
  agent_opus: "Adding the finishing touches…",
  tool_list_dir: "Reviewing your app…",
  tool_read_file: "Reviewing your app…",
  tool_write_file: "Updating your app…",
  static_check: "Checking your changes…",
  repair_static: "Adding the finishing touches…",
  repair_compiler: "Adding the finishing touches…",
  runner_validation: "Running final checks…",
  snapshot_stored: "Changes saved",
  request_awaiting_user: "I have a question",
  stage_plan: "Planning your changes…",
  stage_tests: "Preparing checks…",
  stage_code: "Updating your app…",
  stage_checks: "Running final checks…",
  plan_retry: "Planning your changes…",
  request_publishing: "Queued for publishing",
  build_export: "Preparing to publish",
  eas_publish: "Publishing your update…",
  request_succeeded: "Completed",
  request_failed: "Request failed",
  request_reconcile_required: "The publication result needs verification",
};

// Fixed words from the backend; the app owns the wording. Nothing the model wrote is ever shown here.
const questions: Record<string, string> = {
  ambiguous_target: "Which part of your app should change?",
  missing_detail: "Could you add a little more detail?",
  out_of_scope: "That is a lot at once. Could you pick one change to start with?",
};

const failures: Record<string, string> = {
  request_cancelled: "Request cancelled.",
  clarification_expired: "The question timed out. You can send your idea again.",
  clarification_base_changed:
    "Your app changed while the question was open. Please send your idea again.",
};

type Event = { id: number; code: string; created_at: string };

const terminal = ["succeeded", "failed", "reconcile_required"];

export function RequestPanel({
  open,
  onCollapse,
  settingsOpen,
  onOpenSettings,
  onCloseSettings,
}: {
  open: boolean;
  onCollapse: () => void;
  settingsOpen: boolean;
  onOpenSettings: () => void;
  onCloseSettings: () => void;
}) {
  const auth = useAuth();
  const update = useUpdateStatus();
  const { width } = useWindowDimensions();
  const owner = auth.user?.id;
  const [tab, setTab] = useState<"general" | "versions">("general");
  const [url, setUrl] = useState("");
  const [draft, setDraft] = useState("");
  const [requestId, setRequestId] = useState<string | null>(null);
  const [status, setStatus] = useState("");
  const [reasons, setReasons] = useState<string[]>([]);
  const [answer, setAnswer] = useState("");
  const [errorCode, setErrorCode] = useState("");
  const clarifyAllowed = useRef(true);
  const [events, setEvents] = useState<Event[]>([]);
  const [message, setMessage] = useState("");
  const [sending, setSending] = useState(false);
  const [updating, setUpdating] = useState(false);
  const [connectionError, setConnectionError] = useState(false);
  const cursor = useRef(0);
  const generation = useRef(0);

  useEffect(() => {
    const current = ++generation.current;
    setRequestId(null);
    setEvents([]);
    setStatus("");
    setReasons([]);
    setAnswer("");
    setErrorCode("");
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
              setErrorCode(typeof saved.errorCode === "string" ? saved.errorCode : "");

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
      JSON.stringify({ url: url.trim(), requestId, status, events, errorCode }),
    ).catch(() => {
      /* the server remains authoritative if local persistence fails */
    });
  }, [owner, requestId, status, events, url, errorCode]);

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
        throw Object.assign(
          new Error(
            data.error === "device_update_required" ? "device_update_required" : "request_failed",
          ),
          {
            code: typeof data.error === "string" ? data.error : undefined,
            busyRequestId:
              data.error === "pipeline_busy" && typeof data.requestId === "string"
                ? data.requestId
                : undefined,
          },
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

        setReasons(
          state.status === "awaiting_user" && Array.isArray(state.clarification?.reasons)
            ? state.clarification.reasons.filter((reason: unknown) => typeof reason === "string")
            : [],
        );

        setErrorCode(typeof state.error_code === "string" ? state.error_code : "");

        if (incoming.length) {
          cursor.current = incoming[incoming.length - 1]!.id;
          setEvents((previous) => [...previous, ...incoming].slice(-1000));
        }
      } catch {
        if (!cancelled) {
          setConnectionError(true);

          setMessage("Waiting for a connection…");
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
    Keyboard.dismiss();
    const current = generation.current;
    setSending(true);
    setMessage("");
    setConnectionError(false);

    try {
      if (!Updates.runtimeVersion || (Platform.OS !== "ios" && Platform.OS !== "android")) {
        throw new Error("release_required");
      }

      // An embedded/emergency launch has no update id; it repairs from the user's channel head.
      const send = (clarify: boolean) =>
        call("/requests", {
          request: draft,
          ...(Updates.updateId ? { updateId: Updates.updateId } : { embedded: true }),
          runtimeVersion: Updates.runtimeVersion,
          platform: Platform.OS,
          publish: true,
          ...(clarify ? { clarify: true } : {}),
        });

      // Ask the backend to pause with a question instead of failing. A backend that does not allow it
      // answers 403 once; remember that and send plain requests from then on.
      const result = await send(clarifyAllowed.current)
        .catch((error: unknown) => {
          if ((error as { code?: string }).code === "clarification_disabled") {
            clarifyAllowed.current = false;

            return send(false);
          }

          throw error;
        })
        .catch((error: unknown) => {
          // The first attempt may have been accepted while its response was lost.
          const busy = (error as { busyRequestId?: string }).busyRequestId;

          if (busy) {
            return { requestId: busy };
          }

          throw error;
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
            ? "Download the update in Settings and restart."
            : error instanceof Error && error.message === "release_required"
              ? "Use a release build to send requests."
              : "Unable to send your request. Check your connection and account in Settings.",
        );
      }
    } finally {
      if (current === generation.current) {
        setSending(false);
      }
    }
  }

  async function answerQuestion() {
    if (!requestId || !answer.trim() || sending) {
      return;
    }

    Keyboard.dismiss();
    const current = generation.current;
    setSending(true);
    setMessage("");

    try {
      await call(`/requests/${requestId}/answer`, { answer });

      if (current === generation.current) {
        setAnswer("");
        setReasons([]);
        setStatus("queued");
      }
    } catch (error) {
      if (current === generation.current) {
        setMessage(
          (error as { code?: string }).code === "clarification_unavailable"
            ? "This question is no longer open."
            : (error as { code?: string }).code === "pipeline_busy"
              ? "Another change is being worked on. Try your answer again in a moment."
              : "Unable to send your answer. Check your connection.",
        );
      }
    } finally {
      if (current === generation.current) {
        setSending(false);
      }
    }
  }

  async function cancelQuestion() {
    if (!requestId || sending) {
      return;
    }

    const current = generation.current;
    setSending(true);
    setMessage("");

    try {
      await call(`/requests/${requestId}/cancel`, {});

      if (current === generation.current) {
        setAnswer("");
        setReasons([]);
        setErrorCode("request_cancelled");
        setStatus("failed");
      }
    } catch {
      if (current === generation.current) {
        setMessage("Unable to cancel. Check your connection.");
      }
    } finally {
      if (current === generation.current) {
        setSending(false);
      }
    }
  }

  useEffect(() => {
    if (!open || !Updates.isEnabled) {
      return;
    }

    // Recheck when the composer opens or a request finishes publishing.
    // Failures must never turn a cached success into an update notification.
    void Updates.checkForUpdateAsync().catch(() => {});
  }, [open, status]);

  async function applyUpdate() {
    if (updating) {
      return;
    }

    setUpdating(true);
    setMessage("");

    try {
      if (!update.pending) {
        const result = await Updates.fetchUpdateAsync();

        if (!result.isNew && !result.isRollBackToEmbedded) {
          await Updates.checkForUpdateAsync();

          return;
        }
      }

      await Updates.reloadAsync();
    } catch {
      setMessage("Unable to update. Please try again.");
    } finally {
      setUpdating(false);
    }
  }

  const asking = status === "awaiting_user";
  const busy = updating || sending || Boolean(requestId && !terminal.includes(status) && !asking);

  const disabled =
    auth.status !== "signedIn" || busy || !url.trim() || !(asking ? answer.trim() : draft.trim());

  const question =
    reasons
      .map((reason) => questions[reason])
      .filter(Boolean)
      .join(" ") || "Could you tell me a bit more about what you want?";

  const latest = events.at(-1);

  const statusText =
    (updating ? "Updating…" : message) ||
    (sending
      ? "Sending your request…"
      : requestId
        ? status === "succeeded"
          ? update.message
          : asking
            ? question
            : status === "failed"
              ? (failures[errorCode] ?? "Unable to complete the changes. You can try again.")
              : status === "reconcile_required"
                ? "The publication result needs verification."
                : connectionError
                  ? "Waiting for a connection…"
                  : latest
                    ? (labels[latest.code] ?? "Your app is taking shape…")
                    : "Checking request status…"
        : update.message);

  return (
    <View>
      {statusText ? (
        <RequestStatus
          text={statusText}
          maxWidth={Math.min(width - 40, 560)}
          error={status === "failed" || Boolean(message)}
          onUpdate={
            !sending &&
            (!requestId || terminal.includes(status)) &&
            (update.pending || update.available)
              ? () => {
                  void applyUpdate();
                }
              : undefined
          }
          onCancel={
            asking && !sending
              ? () => {
                  void cancelQuestion();
                }
              : undefined
          }
          updating={updating}
        />
      ) : null}
      <View style={ui.composerViewport}>
        <View style={[ui.composer, { width: Math.min(width - 40, 560) }]}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Collapse Morph"
            accessibilityHint="Long press for settings"
            onPress={onCollapse}
            onLongPress={onOpenSettings}
            style={ui.markButton}
          >
            <MorphMark active={open && !settingsOpen} busy={busy} />
          </Pressable>
          <TextInput
            accessibilityLabel={asking ? "Answer to Morph" : "App change request"}
            multiline
            placeholder={asking ? "Your answer…" : "Describe your idea…"}
            placeholderTextColor="#abb2bf"
            value={asking ? answer : draft}
            editable={!busy}
            maxLength={asking ? 1000 : 4000}
            onChangeText={asking ? setAnswer : setDraft}
            style={ui.input}
          />
          <Pressable
            testID="request-submit"
            accessibilityRole="button"
            accessibilityLabel="Send change request"
            accessibilityState={{ disabled, busy }}
            disabled={disabled}
            style={({ pressed }) => [ui.send, disabled && ui.disabled, pressed && ui.pressed]}
            onPress={() => {
              void (asking ? answerQuestion() : submit());
            }}
          >
            {busy ? (
              <ActivityIndicator
                accessibilityLabel="Processing request"
                color="#282c34"
                size="small"
              />
            ) : (
              <View style={ui.arrow}>
                <View style={ui.arrowStem} />
                <View style={ui.arrowHead} />
              </View>
            )}
          </Pressable>
          <Pressable
            testID="request-settings"
            accessibilityRole="button"
            accessibilityLabel="Open Morph settings"
            onPress={onOpenSettings}
            style={ui.settingsButton}
          >
            <View style={ui.sliders}>
              <View style={ui.sliderLine} />
              <View style={ui.sliderLine} />
              <View style={[ui.sliderKnob, { left: 4, top: 0 }]} />
              <View style={[ui.sliderKnob, { right: 4, bottom: 0 }]} />
            </View>
          </Pressable>
        </View>
      </View>
      <Modal
        testID="settings-sheet"
        visible={open && settingsOpen}
        animationType="slide"
        presentationStyle="fullScreen"
        onRequestClose={onCloseSettings}
      >
        <SafeAreaProvider>
          {open && settingsOpen ? <StatusBar barStyle="light-content" /> : null}
          <SafeAreaView style={ui.settings}>
            <KeyboardAvoidingView
              style={ui.settingsBody}
              behavior={Platform.OS === "ios" ? "padding" : "height"}
            >
              <View style={ui.settingsTop}>
                <View style={ui.settingsHandle} />
                <View style={ui.settingsHeader}>
                  <Text style={ui.settingsTitle}>Settings</Text>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="Close settings"
                    onPress={onCloseSettings}
                    style={ui.settingsClose}
                  >
                    <Text style={ui.settingsCloseText}>Close</Text>
                  </Pressable>
                </View>
              </View>
              <SettingsTabs
                tab={tab}
                onChange={(value) => {
                  Keyboard.dismiss();
                  setTab(value);
                }}
                versions={
                  <VersionHistory
                    active={open && settingsOpen && tab === "versions"}
                    refreshKey={`${requestId}:${status}`}
                    onOpenSettings={() => setTab("general")}
                  />
                }
                general={
                  <ScrollView
                    contentContainerStyle={ui.settingsContent}
                    keyboardShouldPersistTaps="handled"
                  >
                    <Text style={[ui.label, ui.firstLabel]}>CONNECTION</Text>
                    <TextInput
                      accessibilityLabel="Backend HTTPS address"
                      placeholder="https://…"
                      placeholderTextColor="#abb2bf"
                      value={url}
                      editable={!sending}
                      autoCapitalize="none"
                      autoCorrect={false}
                      onChangeText={setUrl}
                      style={ui.backendInput}
                    />
                    <Text style={ui.label}>ACCOUNT</Text>
                    <AuthPanel dark />
                    <Text style={ui.label}>UPDATES</Text>
                    <UpdatePanel dark />
                  </ScrollView>
                }
              />
            </KeyboardAvoidingView>
          </SafeAreaView>
        </SafeAreaProvider>
      </Modal>
    </View>
  );
}

const ui = StyleSheet.create({
  composerViewport: {
    height: 64,
    borderRadius: 32,
    overflow: "hidden",
    backgroundColor: "#282c34",
  },
  composer: {
    height: 64,
    flexDirection: "row",
    alignItems: "center",
    alignSelf: "center",
    padding: 8,
    gap: 4,
  },
  markButton: { width: 40, height: 44, justifyContent: "center", alignItems: "center" },
  input: {
    flex: 1,
    height: 44,
    paddingVertical: 10,
    paddingHorizontal: 4,
    color: "#faf7f2",
    fontSize: 16,
    lineHeight: 23,
  },
  settingsButton: { width: 44, height: 44, alignItems: "center", justifyContent: "center" },
  sliders: { width: 20, height: 20, justifyContent: "space-around" },
  sliderLine: { height: 2, borderRadius: 1, backgroundColor: "#f5a65b" },
  sliderKnob: {
    position: "absolute",
    width: 5,
    height: 9,
    borderRadius: 2,
    backgroundColor: "#f5a65b",
    borderWidth: 1,
    borderColor: "#282c34",
  },
  settingsBody: { flex: 1 },
  settingsTop: { paddingHorizontal: 24, paddingTop: 8 },
  settingsHandle: {
    width: 36,
    height: 4,
    borderRadius: 2,
    backgroundColor: "#636d7d",
    alignSelf: "center",
    marginBottom: 18,
  },
  pressed: { transform: [{ scale: 0.93 }] },
  send: {
    width: 44,
    height: 44,
    borderRadius: 16,
    backgroundColor: "#f5a65b",
    justifyContent: "center",
    alignItems: "center",
    marginLeft: 6,
  },
  disabled: { opacity: 0.4 },
  arrow: { width: 20, height: 22, alignItems: "center", justifyContent: "center" },
  arrowStem: { width: 2, height: 18, borderRadius: 1, backgroundColor: "#282c34" },
  arrowHead: {
    position: "absolute",
    top: 3,
    width: 10,
    height: 10,
    borderTopWidth: 2,
    borderLeftWidth: 2,
    borderColor: "#282c34",
    transform: [{ rotate: "45deg" }],
  },
  settings: { flex: 1, backgroundColor: "#282c34" },
  settingsContent: { padding: 24, paddingBottom: 40 },
  firstLabel: { marginTop: 0 },
  settingsHeader: { flexDirection: "row", justifyContent: "space-between", alignItems: "center" },
  settingsTitle: { fontSize: 24, fontWeight: "600", color: "#faf7f2", letterSpacing: -0.6 },
  settingsClose: { padding: 12, backgroundColor: "#353b46", borderRadius: 20 },
  settingsCloseText: { color: "#f5a65b", fontSize: 14 },
  label: {
    marginTop: 30,
    marginBottom: 10,
    fontSize: 11,
    letterSpacing: 2,
    color: "#abb2bf",
    fontWeight: "600",
  },
  backendInput: {
    padding: 16,
    borderRadius: 16,
    backgroundColor: "#353b46",
    color: "#faf7f2",
    fontSize: 15,
  },
});
