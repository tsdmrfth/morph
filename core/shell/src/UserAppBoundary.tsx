import { Component, type ErrorInfo, type ReactNode } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";

type Props = { children: ReactNode; onError?: (error: Error, info: ErrorInfo) => void };

export class UserAppBoundary extends Component<Props, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    // Local reporting until authenticated telemetry is connected. No request/session data.
    console.error("[morph] UserApp render failed", error.name);
    this.props.onError?.(error, info);
  }

  render() {
    if (!this.state.failed) {
      return this.props.children;
    }

    return (
      <View style={styles.page} testID="user-app-fallback">
        <Text accessibilityRole="header" style={styles.title}>
          Unable to open the app
        </Text>
        <Text style={styles.body}>
          Something went wrong in your app. You can still use the Morph panel. An administrator can
          restore a previous version through EAS.
        </Text>
        <Pressable
          accessibilityRole="button"
          style={styles.button}
          onPress={() => this.setState({ failed: false })}
        >
          <Text style={styles.buttonText}>Try again</Text>
        </Pressable>
      </View>
    );
  }
}

const styles = StyleSheet.create({
  page: { flex: 1, justifyContent: "center", padding: 28, backgroundColor: "#f4f5ed" },
  title: { fontSize: 28, fontWeight: "700", color: "#203d2c" },
  body: { fontSize: 16, lineHeight: 25, marginTop: 16, color: "#5c6b60" },
  button: {
    alignSelf: "flex-start",
    backgroundColor: "#203d2c",
    padding: 16,
    borderRadius: 14,
    marginTop: 24,
  },
  buttonText: { color: "white", fontWeight: "600" },
});
