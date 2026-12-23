import { useState, useSyncExternalStore } from "react";
function subscribe(onChange: () => void) {
  window.addEventListener("resize", onChange);
  return () => window.removeEventListener("resize", onChange);
}
export const useWidth = () => useSyncExternalStore(subscribe, () => window.innerWidth);

type Panel = "rail" | "drawer" | "settings-nav" | "journey-art";
const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));
export function usePanelSizes(open: boolean) {
  const width = useWidth();
  const [saved, set] = useState<Partial<Record<Panel, number>>>({});
  const floating = width <= 810;
  const wide = width > 1170;
  const railStart = floating ? Math.min(310, width * 0.88) : width <= 900 ? 258 : clamp(width * 0.22, 270, 320);
  const railMax = floating ? Math.max(0, width - 20) : width - 480 - (open && wide ? 320 : 0);
  const rail = clamp(saved.rail ?? railStart, Math.min(246, railMax), railMax);
  const rightMin = wide ? 320 : Math.min(284, width);
  const rightMax = wide ? width - rail - 480 : width;
  const drawer = clamp(saved.drawer ?? (wide ? clamp(width * 0.27, 340, 425) : Math.min(395, width)), rightMin, rightMax);
  const make = (panel: Panel, value: number, min: number, max: number) => ({
    panel,
    value,
    min,
    max,
    change: (next?: number) => set((prior) => ({ ...prior, [panel]: next === undefined ? undefined : clamp(next, min, max) })),
  });
  return {
    rail: make("rail", rail, Math.min(246, railMax), open && wide ? width - drawer - 480 : railMax),
    drawer: make("drawer", drawer, rightMin, rightMax),
    settings: make("settings-nav", clamp(saved["settings-nav"] ?? 218, 188, width - 480), 188, Math.max(188, width - 480)),
    journey: make(
      "journey-art",
      clamp(saved["journey-art"] ?? width * (width <= 1100 ? 0.45 : 0.46), 340, width - (width <= 1100 ? 455 : 540)),
      340,
      Math.max(340, width - (width <= 1100 ? 455 : 540)),
    ),
  };
}
