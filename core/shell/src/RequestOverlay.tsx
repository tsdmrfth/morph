import { useEffect, useRef, useState } from "react";
import {
  Animated,
  BackHandler,
  Easing,
  Keyboard,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  StyleSheet,
  useWindowDimensions,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { isPastSignIn, useAuth } from "./AuthProvider";
import { MorphMark } from "./MorphMark";
import { RequestPanel } from "./RequestPanel";
import { useMotionAllowed } from "./useMotionAllowed";

export function RequestOverlay() {
  const [open, setOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const motionAllowed = useMotionAllowed();
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const auth = useAuth();
  const progress = useRef(new Animated.Value(0)).current;

  function close() {
    Keyboard.dismiss();
    setOpen(false);
    setSettingsOpen(false);
  }

  useEffect(() => {
    const animation = Animated.timing(progress, {
      toValue: open ? 1 : 0,
      duration: motionAllowed ? (open ? 300 : 520) : 0,
      easing: open ? Easing.out(Easing.cubic) : Easing.inOut(Easing.cubic),
      useNativeDriver: false,
    });

    animation.start();

    return () => animation.stop();
  }, [open, motionAllowed, progress]);

  useEffect(() => {
    if (!open) {
      return;
    }

    const subscription = BackHandler.addEventListener("hardwareBackPress", () => {
      close();

      return true;
    });

    return () => subscription.remove();
  }, [open]);

  // The sign-in screen stands alone: no launcher and no open panel while it is shown.
  const hidden = !isPastSignIn(auth.status);

  useEffect(() => {
    if (hidden) {
      close();
    }
  }, [hidden]);

  if (hidden) {
    return null;
  }

  return (
    <KeyboardAvoidingView
      pointerEvents="box-none"
      style={styles.overlay}
      behavior={Platform.OS === "ios" ? "padding" : "height"}
    >
      {open ? (
        <Pressable
          accessibilityLabel="Close Morph"
          onPress={close}
          style={StyleSheet.absoluteFill}
        />
      ) : null}
      <View
        pointerEvents="box-none"
        style={[styles.dock, { paddingBottom: Math.max(insets.bottom, 16) + 18 }]}
      >
        <Animated.View
          style={{
            width: progress.interpolate({
              inputRange: [0, 1],
              outputRange: [64, Math.min(width - 40, 560)],
            }),
            minHeight: 64,
          }}
        >
          <View pointerEvents="none" style={styles.composerBackground} />
          {!open ? (
            <Animated.View
              style={[
                styles.floating,
                {
                  opacity: progress.interpolate({
                    inputRange: [0, 0.6, 1],
                    outputRange: [1, 0, 0],
                  }),
                },
              ]}
            >
              <Pressable
                testID="morph-overlay"
                accessibilityRole="button"
                accessibilityLabel="Open Morph"
                accessibilityHint="Long press for settings"
                onPress={() => setOpen(true)}
                onLongPress={() => {
                  setOpen(true);
                  setSettingsOpen(true);
                }}
                style={styles.launcher}
              >
                <MorphMark />
              </Pressable>
            </Animated.View>
          ) : null}
          <Animated.View
            pointerEvents={open ? "auto" : "none"}
            accessibilityElementsHidden={!open}
            importantForAccessibility={open ? "auto" : "no-hide-descendants"}
            style={{
              opacity: progress.interpolate({ inputRange: [0, 0.35, 1], outputRange: [0, 0, 1] }),
            }}
          >
            <RequestPanel
              key={auth.user?.id ?? "signed-out"}
              open={open}
              onCollapse={close}
              settingsOpen={settingsOpen}
              onOpenSettings={() => {
                Keyboard.dismiss();
                setSettingsOpen(true);
              }}
              onCloseSettings={() => setSettingsOpen(false)}
            />
          </Animated.View>
        </Animated.View>
      </View>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  overlay: { ...StyleSheet.absoluteFill, justifyContent: "flex-end" },
  dock: { alignItems: "center", paddingHorizontal: 20 },
  composerBackground: {
    position: "absolute",
    bottom: 0,
    left: 0,
    right: 0,
    height: 64,
    borderRadius: 32,
    backgroundColor: "#282c34",
  },
  launcher: { width: 64, height: 64, alignItems: "center", justifyContent: "center" },
  floating: {
    position: "absolute",
    left: "50%",
    marginLeft: -32,
    bottom: 0,
    width: 64,
    height: 64,
    borderRadius: 32,
    backgroundColor: "#282c34",
    alignItems: "center",
    justifyContent: "center",
  },
});
