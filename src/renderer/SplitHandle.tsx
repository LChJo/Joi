import { useRef, useState, type PointerEvent } from "react";
import type { usePanelSizes } from "./usePanelSizes";
import { t } from "./i18n";

const labels = {
  rail: "desk.resizeRail",
  drawer: "desk.resizeDrawer",
  "settings-nav": "desk.resizeSettings",
  "journey-art": "desk.resizeJourney",
} as const;
export function SplitHandle({ panel, value, min, max, change }: ReturnType<typeof usePanelSizes>["rail"]) {
  const start = useRef<{ x: number; value: number } | null>(null);
  const [moving, setMoving] = useState(false);
  const direction = panel === "drawer" ? -1 : 1;
  const stop = (event: PointerEvent<HTMLDivElement>) => {
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
    start.current = null;
    setMoving(false);
  };
  return (
    <div
      role="separator"
      tabIndex={0}
      aria-orientation="vertical"
      aria-label={t(labels[panel])}
      aria-controls={panel}
      aria-valuemin={Math.round(min)}
      aria-valuemax={Math.round(max)}
      aria-valuenow={Math.round(value)}
      className={"split-handle" + (moving ? " dragging" : "")}
      onDoubleClick={() => change()}
      onPointerDown={(event) => {
        if (event.button !== 0) return;
        event.currentTarget.setPointerCapture(event.pointerId);
        start.current = { x: event.clientX, value };
        setMoving(true);
      }}
      onPointerMove={(event) => {
        if (start.current && event.currentTarget.hasPointerCapture(event.pointerId))
          change(start.current.value + direction * (event.clientX - start.current.x));
      }}
      onPointerCancel={stop}
      onPointerUp={stop}
      onLostPointerCapture={stop}
      onKeyDown={(event) => {
        const distance = event.shiftKey ? 40 : 12;
        if (event.key === "Home") change(min);
        else if (event.key === "End") change(max);
        else if (event.key === "ArrowLeft") change(value - distance * direction);
        else if (event.key === "ArrowRight") change(value + distance * direction);
        else return;
        event.preventDefault();
      }}
    />
  );
}
