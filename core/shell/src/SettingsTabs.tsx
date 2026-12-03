import { useEffect, useRef, useState, type ReactNode } from "react";
import { Animated, Easing, Pressable, StyleSheet, Text, View } from "react-native";
import { useMotionAllowed } from "./useMotionAllowed";

type Tab = "general" | "versions";

export function SettingsTabs({
  tab,
  onChange,
  general,
  versions,
}: {
  tab: Tab;
  onChange: (tab: Tab) => void;
  general: ReactNode;
  versions: ReactNode;
}) {
  const progress = useRef(new Animated.Value(tab === "general" ? 0 : 1)).current;
  const [width, setWidth] = useState(0);
  const motion = useMotionAllowed();

  useEffect(() => {
    const animation = Animated.timing(progress, {
      toValue: tab === "general" ? 0 : 1,
      duration: motion ? 280 : 0,
      easing: Easing.inOut(Easing.cubic),
      useNativeDriver: true,
    });

    animation.start();

    return () => animation.stop();
  }, [tab, progress, motion]);

  return (
    <View style={styles.root} onLayout={(event) => setWidth(event.nativeEvent.layout.width)}>
      <View style={styles.tabs}>
        <Animated.View
          pointerEvents="none"
          style={[
            styles.selection,
            {
              width: Math.max(0, (width - 56) / 2),
              transform: [
                {
                  translateX: progress.interpolate({
                    inputRange: [0, 1],
                    outputRange: [0, Math.max(0, (width - 56) / 2)],
                  }),
                },
              ],
            },
          ]}
        />
        {(["general", "versions"] as const).map((value) => (
          <Pressable
            key={value}
            accessibilityRole="tab"
            accessibilityLabel={value === "general" ? "General" : "Versions"}
            accessibilityState={{ selected: tab === value }}
            onPress={() => onChange(value)}
            style={styles.tab}
          >
            <Text style={[styles.label, tab === value && styles.selected]}>
              {value === "general" ? "General" : "Versions"}
            </Text>
          </Pressable>
        ))}
      </View>
      <View style={styles.viewport}>
        {[general, versions].map((content, index) => (
          <Animated.View
            key={index}
            pointerEvents={(tab === "general" ? 0 : 1) === index ? "auto" : "none"}
            accessibilityElementsHidden={(tab === "general" ? 0 : 1) !== index}
            importantForAccessibility={
              (tab === "general" ? 0 : 1) === index ? "auto" : "no-hide-descendants"
            }
            style={[
              StyleSheet.absoluteFill,
              {
                transform: [
                  {
                    translateX: progress.interpolate({
                      inputRange: [0, 1],
                      outputRange: [index * width, (index - 1) * width],
                    }),
                  },
                ],
              },
            ]}
          >
            {content}
          </Animated.View>
        ))}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  tabs: {
    flexDirection: "row",
    marginHorizontal: 24,
    marginTop: 18,
    padding: 4,
    backgroundColor: "#20242b",
    borderRadius: 16,
  },
  selection: {
    position: "absolute",
    top: 4,
    left: 4,
    bottom: 4,
    backgroundColor: "#3a404b",
    borderRadius: 12,
  },
  tab: { flex: 1, minHeight: 44, alignItems: "center", justifyContent: "center" },
  label: { color: "#abb2bf", fontSize: 14, fontWeight: "500" },
  selected: { color: "#faf7f2" },
  viewport: { flex: 1, overflow: "hidden" },
});
