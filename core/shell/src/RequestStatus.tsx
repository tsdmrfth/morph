import { useEffect, useRef } from "react";
import { Animated, Easing, StyleSheet, Text, View } from "react-native";
import { useMotionAllowed } from "./useMotionAllowed";

export function RequestStatus({
  text,
  maxWidth,
  error,
}: {
  text: string;
  maxWidth: number;
  error: boolean;
}) {
  const width = useRef(new Animated.Value(0)).current;
  const height = useRef(new Animated.Value(0)).current;
  const measured = useRef(false);
  const motionAllowed = useMotionAllowed();

  useEffect(
    () => () => {
      width.stopAnimation();
      height.stopAnimation();
    },
    [width, height],
  );

  return (
    <View testID="request-status" pointerEvents="none" style={[styles.anchor, { width: maxWidth }]}>
      <Animated.View style={[styles.background, { width, height }]} />
      <View
        style={styles.content}
        onLayout={({ nativeEvent: { layout } }) => {
          // Measure natural content independently of the animated background;
          // otherwise its intermediate width would keep changing text wrapping.
          const animate = measured.current && motionAllowed;
          measured.current = true;

          Animated.parallel([
            Animated.timing(width, {
              toValue: Math.ceil(layout.width),
              duration: animate ? 280 : 0,
              easing: Easing.inOut(Easing.cubic),
              useNativeDriver: false,
            }),
            Animated.timing(height, {
              toValue: Math.ceil(layout.height),
              duration: animate ? 280 : 0,
              easing: Easing.inOut(Easing.cubic),
              useNativeDriver: false,
            }),
          ]).start();
        }}
      >
        <View style={[styles.dot, error && styles.errorDot]} />
        <Text accessibilityLiveRegion="polite" style={styles.text}>
          {text}
        </Text>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  anchor: {
    position: "absolute",
    bottom: "100%",
    alignSelf: "center",
    alignItems: "center",
    marginBottom: 4,
  },
  background: {
    position: "absolute",
    bottom: 0,
    alignSelf: "center",
    borderRadius: 12,
    backgroundColor: "#282c34",
  },
  content: {
    maxWidth: "100%",
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 7,
  },
  text: { flexShrink: 1, color: "#d7dce5", fontSize: 11, lineHeight: 15 },
  dot: { width: 5, height: 5, borderRadius: 3, backgroundColor: "#f5a65b" },
  errorDot: { backgroundColor: "#efb09e" },
});
