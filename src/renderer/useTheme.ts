import { useEffect, useState } from "react";

export type Appearance = "light" | "dark" | "system";
export type JoiMotion = "system" | "on" | "off";

export function useTheme() {
  const [motion, setMotion] = useState<JoiMotion>(() => {
    try {
      const saved = localStorage.getItem("joi.motion");
      return saved === "on" || saved === "off" ? saved : "system";
    } catch { return "system"; }
  });
  const chooseMotion = (mode: JoiMotion) => {
    setMotion(mode);
    try { localStorage.setItem("joi.motion", mode); } catch { /* Apply in this window. */ }
  };
  const [value, set] = useState<Appearance>(() => {
    try {
      const saved = localStorage.getItem("joi.appearance");
      return saved === "dark" || saved === "system" ? saved : "light";
    } catch {
      return "light";
    }
  });
  const [dark, setDark] = useState(
    () => typeof window.matchMedia === "function" && window.matchMedia("(prefers-color-scheme: dark)").matches,
  );
  useEffect(() => {
    if (typeof window.matchMedia !== "function") return;
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const change = () => setDark(media.matches);
    media.addEventListener("change", change);
    return () => media.removeEventListener("change", change);
  }, []);
  const choose = (theme: Appearance) => {
    set(theme);
    try {
      localStorage.setItem("joi.appearance", theme);
    } catch {
      /* The preference still applies to this window. */
    }
  };
  return { value, choose, motion, chooseMotion, dark: value === "dark" || (value === "system" && dark) };
}
