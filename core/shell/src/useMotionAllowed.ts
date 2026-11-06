import { useEffect, useState } from "react";
import { AccessibilityInfo, AppState } from "react-native";

export function useMotionAllowed() {
  const [reduced, setReduced] = useState(true);
  const [active, setActive] = useState(AppState.currentState === "active");

  useEffect(() => {
    let mounted = true;

    void AccessibilityInfo.isReduceMotionEnabled()
      .then((value) => {
        if (mounted) {
          setReduced(value);
        }
      })
      .catch(() => {
        // Keep motion disabled when the system preference is unavailable.
      });

    const motion = AccessibilityInfo.addEventListener("reduceMotionChanged", setReduced);
    const app = AppState.addEventListener("change", (state) => setActive(state === "active"));

    return () => {
      mounted = false;
      motion.remove();
      app.remove();
    };
  }, []);

  return active && !reduced;
}
