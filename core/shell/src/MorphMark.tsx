import { useEffect, useRef } from "react";
import { StyleSheet, View } from "react-native";
import Svg, { Path } from "react-native-svg";
import { useMotionAllowed } from "./useMotionAllowed";

const SIZE = 40;
const ROWS = 96;
const FRAMES = 360;

const poses = [
  { distance: 0, radius: 12.5, offset: 0, power: 2 },
  { distance: 5, radius: 11, offset: -2, power: 2 },
  { distance: 11, radius: 8.1, offset: -3, power: 2 },
  { distance: 11, radius: 8.1, offset: 3, power: 2.8 },
  { distance: 4, radius: 11.5, offset: 2, power: 3.5 },
  { distance: 0, radius: 12, offset: 0, power: 4 },
  { distance: 0, radius: 12.5, offset: 0, power: 2 },
];

// Continuous contours, not stacked rectangles: SVG antialiases the outline.
// Cache frames outside React so animation updates only the native path.
const paths: string[] = [];

function contour(phase: number) {
  const position = phase * (poses.length - 1);
  const index = Math.min(Math.floor(position), poses.length - 2);
  const t = (1 - Math.cos((position - index) * Math.PI)) / 2;
  const from = poses[index]!;
  const to = poses[index + 1]!;
  const distance = from.distance + (to.distance - from.distance) * t;
  const radius = from.radius + (to.radius - from.radius) * t;
  const offset = from.offset + (to.offset - from.offset) * t;
  const power = from.power + (to.power - from.power) * t;
  let result = "";
  let left: string[] = [];
  let right: string[] = [];

  const flush = () => {
    if (left.length) {
      result += `M${left.join("L")}L${right.reverse().join("L")}Z`;
    }

    left = [];
    right = [];
  };

  for (let row = 0; row <= ROWS; row++) {
    const y = (row / ROWS - 0.5) * SIZE;
    const a = Math.pow(Math.abs((y - distance) / radius), power);
    const b = Math.pow(Math.abs((y + distance) / radius), power);

    const field = (x: number) =>
      Math.exp(-Math.pow(Math.abs((x - offset) / radius), power) - a) +
      Math.exp(-Math.pow(Math.abs((x + offset) / radius), power) - b);

    let first: number | undefined;
    let last = 0;

    for (let x = -SIZE / 2; x <= SIZE / 2; x += 0.5) {
      if (field(x) >= 0.62) {
        first ??= x;
        last = x;
      }
    }

    if (first === undefined) {
      flush();
      continue;
    }

    // Refine crossings to subpixel precision before connecting the outline.
    const crossing = (inside: number, outside: number) => {
      for (let step = 0; step < 8; step++) {
        const middle = (inside + outside) / 2;

        if (field(middle) >= 0.62) {
          inside = middle;
        } else {
          outside = middle;
        }
      }

      return (inside + outside) / 2;
    };

    left.push(
      `${(crossing(first, first - 0.5) + SIZE / 2).toFixed(3)},${(y + SIZE / 2).toFixed(3)}`,
    );

    right.push(
      `${(crossing(last, last + 0.5) + SIZE / 2).toFixed(3)},${(y + SIZE / 2).toFixed(3)}`,
    );
  }

  flush();

  return result;
}

function framePath(frame: number) {
  return paths[frame] ?? (paths[frame] = contour(frame / FRAMES));
}

export function MorphMark({ active = true, busy = false }: { active?: boolean; busy?: boolean }) {
  const path = useRef<Path>(null);
  const motionAllowed = useMotionAllowed();

  useEffect(() => {
    if (!active || !motionAllowed) {
      path.current?.setNativeProps({ d: framePath(0) });

      return;
    }

    let animation: number;
    let start: number | undefined;
    let previous = -1;
    const duration = busy ? 2800 : 5800;

    const tick = (time: number) => {
      start ??= time;
      const frame = Math.floor((((time - start) % duration) / duration) * FRAMES);

      if (frame !== previous) {
        path.current?.setNativeProps({ d: framePath(frame) });
        previous = frame;
      }

      animation = requestAnimationFrame(tick);
    };

    animation = requestAnimationFrame(tick);

    return () => cancelAnimationFrame(animation);
  }, [active, busy, motionAllowed]);

  return (
    <View
      style={styles.mark}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    >
      <Svg width={SIZE} height={SIZE} viewBox="0 0 40 40">
        <Path ref={path} d={framePath(0)} fill="#f5a65b" />
      </Svg>
    </View>
  );
}

const styles = StyleSheet.create({ mark: { width: SIZE, height: SIZE } });
