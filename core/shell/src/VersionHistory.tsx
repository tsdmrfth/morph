import { useEffect, useState } from "react";
import {
  ActivityIndicator,
  AppState,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import * as Updates from "expo-updates";
import { useAuth } from "./AuthProvider";

type Version = {
  id: string;
  snapshot_id: string;
  status: string;
  publication_state: string;
  publication_result: { id?: string } | null;
  created_at: string;
  operation: string;
  app_snapshots: { request_summary: string | null } | null;
};

export function versionState(
  version: Pick<Version, "status" | "publication_state" | "publication_result">,
  runningId: string | null,
) {
  if (runningId && version.publication_result?.id === runningId) {
    return { label: "On this device", tone: "current" as const };
  }

  if (version.publication_state === "reconcile_required") {
    return { label: "Verifying", tone: "pending" as const };
  }

  if (version.publication_state === "published") {
    return { label: "Published", tone: "neutral" as const };
  }

  if (version.status === "failed") {
    return { label: "Failed", tone: "error" as const };
  }

  if (version.publication_state === "publishing") {
    return { label: "Publishing", tone: "pending" as const };
  }

  if (version.status === "queued") {
    return { label: "Queued", tone: "pending" as const };
  }

  if (version.status === "running") {
    return { label: "Building", tone: "pending" as const };
  }

  if (version.status === "succeeded") {
    return { label: "Ready", tone: "neutral" as const };
  }

  return { label: "Unknown status", tone: "neutral" as const };
}

export function VersionHistory({
  active,
  refreshKey,
  onOpenSettings,
}: {
  active: boolean;
  refreshKey: string;
  onOpenSettings: () => void;
}) {
  const auth = useAuth();
  const owner = auth.user?.id;
  const [versions, setVersions] = useState<Version[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(false);
  const [limit, setLimit] = useState(20);
  const [revision, setRevision] = useState(0);
  const [foreground, setForeground] = useState(AppState.currentState === "active");

  useEffect(() => {
    const subscription = AppState.addEventListener("change", (state) =>
      setForeground(state === "active"),
    );

    return () => subscription.remove();
  }, []);

  useEffect(() => {
    if (!active || !owner || !auth.client) {
      return;
    }

    const client = auth.client;
    const controller = new AbortController();
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;

    const read = async (showLoading: boolean) => {
      if (showLoading) {
        setLoading(true);
      }

      try {
        const result = await client
          .from("builds")
          .select(
            "id,snapshot_id,status,publication_state,publication_result,created_at,operation,app_snapshots(request_summary)",
          )
          .eq("user_id", owner)
          .eq("platform", Platform.OS)
          .order("created_at", { ascending: false })
          .order("id", { ascending: false })
          .range(0, limit - 1)
          .abortSignal(controller.signal);

        if (result.error) {
          throw result.error;
        }

        if (!cancelled) {
          setVersions((result.data ?? []) as unknown as Version[]);
          setError(false);
        }
      } catch {
        if (!cancelled) {
          setError(true);
        }
      } finally {
        if (!cancelled) {
          setLoading(false);

          if (foreground) {
            timer = setTimeout(() => {
              void read(false);
            }, 10000);
          }
        }
      }
    };

    void read(true);

    return () => {
      cancelled = true;
      controller.abort();
      clearTimeout(timer);
    };
  }, [active, owner, auth.client, limit, revision, refreshKey, foreground]);

  return (
    <ScrollView
      testID="version-history"
      contentContainerStyle={styles.content}
      keyboardShouldPersistTaps="handled"
    >
      <View style={styles.heading}>
        <Text style={styles.title}>Version history</Text>
        {owner ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Refresh versions"
            disabled={loading}
            onPress={() => setRevision((value) => value + 1)}
            style={styles.refresh}
          >
            <Text style={styles.link}>Refresh</Text>
          </Pressable>
        ) : null}
      </View>
      <Text style={styles.description}>Your changes and their publication status.</Text>
      {!Updates.isEnabled ? (
        <Text style={styles.deviceNote}>This device is running a development build.</Text>
      ) : null}
      {!owner ? (
        <View style={styles.empty}>
          <Text style={styles.emptyTitle}>Versions are linked to your account.</Text>
          <Text style={styles.description}>Sign in to see your previous versions.</Text>
          <Pressable accessibilityRole="button" onPress={onOpenSettings} style={styles.refresh}>
            <Text style={styles.link}>Open account settings</Text>
          </Pressable>
        </View>
      ) : null}
      {loading && !versions.length ? (
        <ActivityIndicator
          accessibilityLabel="Loading versions"
          color="#f5a65b"
          style={styles.empty}
        />
      ) : null}
      {error ? (
        <Text accessibilityLiveRegion="polite" style={styles.errorText}>
          Unable to refresh versions. Check your connection and try again.
          {versions.length ? " Showing the last loaded records." : ""}
        </Text>
      ) : null}
      {owner && !loading && !error && !versions.length ? (
        <View style={styles.empty}>
          <Text style={styles.emptyTitle}>No versions yet.</Text>
          <Text style={styles.description}>
            Your first version will appear here once it is created.
          </Text>
        </View>
      ) : null}
      {versions.map((version) => {
        const state = versionState(version, Updates.updateId ?? null);
        const date = new Date(version.created_at);

        return (
          <View key={version.id} testID={`version-${version.id}`} style={styles.row}>
            <View style={styles.rowTop}>
              <Text style={styles.identifier}>#{version.id.slice(0, 8)}</Text>
              <View style={[styles.badge, styles[state.tone]]}>
                <Text style={styles.badgeText}>{state.label}</Text>
              </View>
            </View>
            <Text numberOfLines={3} style={styles.summary}>
              {version.app_snapshots?.request_summary || "App version"}
            </Text>
            <Text style={styles.date}>
              {Number.isNaN(date.getTime())
                ? ""
                : date.toLocaleString("en-US", {
                    day: "numeric",
                    month: "short",
                    year: "numeric",
                    hour: "2-digit",
                    minute: "2-digit",
                  })}
              {version.operation === "republish" ? " · Republished" : ""}
            </Text>
          </View>
        );
      })}
      {versions.length >= limit ? (
        <Pressable
          accessibilityRole="button"
          disabled={loading}
          onPress={() => setLimit((value) => value + 20)}
          style={styles.more}
        >
          <Text style={styles.link}>{loading ? "Loading…" : "Older versions"}</Text>
        </Pressable>
      ) : null}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  content: { padding: 24, paddingBottom: 40 },
  heading: { flexDirection: "row", justifyContent: "space-between", alignItems: "center" },
  title: { color: "#faf7f2", fontSize: 23, letterSpacing: -0.6 },
  description: { color: "#abb2bf", fontSize: 13, lineHeight: 20, marginTop: 6 },
  deviceNote: { color: "#abb2bf", fontSize: 12, lineHeight: 18, marginTop: 14 },
  refresh: { minHeight: 44, justifyContent: "center", paddingHorizontal: 8 },
  link: { color: "#f5a65b", fontSize: 13 },
  empty: { paddingVertical: 32 },
  emptyTitle: { color: "#faf7f2", fontSize: 17 },
  errorText: { color: "#efb09e", fontSize: 13, lineHeight: 20, marginVertical: 20 },
  row: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: "#444b58", paddingVertical: 20 },
  rowTop: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginBottom: 10,
  },
  identifier: { color: "#abb2bf", fontSize: 12, fontVariant: ["tabular-nums"] },
  badge: { paddingHorizontal: 9, paddingVertical: 5, borderRadius: 7 },
  badgeText: { color: "#faf7f2", fontSize: 11 },
  current: { backgroundColor: "#52614f" },
  neutral: { backgroundColor: "#353b46" },
  pending: { backgroundColor: "#655231" },
  error: { backgroundColor: "#78493e" },
  summary: { color: "#faf7f2", fontSize: 16, lineHeight: 23 },
  date: { color: "#abb2bf", fontSize: 11, marginTop: 10 },
  more: { minHeight: 48, alignItems: "center", justifyContent: "center" },
});
