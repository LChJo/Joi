import { createContext, useContext, useRef, useState, type PointerEvent, type ReactNode } from "react";
import { usePanelSizes } from "./usePanelSizes";
import type { JoiMotion } from "./useTheme";
import { t } from "./i18n";

const Layout = createContext<ReturnType<typeof usePanelSizes> | null>(null);

// The handles and CSS widths own drag updates. Keep the conversation subtree stable while resizing.
export function DesktopFrame({ open, dark, motion = "system", children }: { open: boolean; dark: boolean; motion?: JoiMotion; children: ReactNode }) {
  const sizes = usePanelSizes(open);
  return (
    <Layout.Provider value={sizes}>
      <div className={"desktop-ui" + (dark ? " dark" : "")} data-joi-motion={motion}>{children}</div>
    </Layout.Provider>
  );
}

export function ChatPanel({ panel, children, close }: {
  panel: "rail" | "drawer";
  children: ReactNode;
  close?: () => void;
}) {
  const sizes = useContext(Layout);
  const size = sizes?.[panel];
  const handle = size && <SplitHandle {...size} />;
  return (
    <>
      {panel === "drawer" && (
        <button type="button" className="backdrop" style={{ right: size?.value }} aria-label={t("desk.close")} onClick={close} />
      )}
      <aside id={panel} aria-label={t(panel === "rail" ? "desk.chat" : "desk.drawer")} style={{ width: size?.value }}>
        {panel === "drawer" && handle}
        {children}
        {panel === "rail" && handle}
      </aside>
    </>
  );
}

const labels = {
  "mail-nav": "mail.navWidth",
  "mail-list": "mail.listWidth",
  rail: "desk.resizeRail",
  drawer: "desk.resizeDrawer",
  "settings-nav": "desk.resizeSettings",
  "journey-art": "desk.resizeJourney",
} as const;
export function SplitHandle({ panel, value, min, max, change }: Omit<ReturnType<typeof usePanelSizes>["rail"],"panel"> & { panel: keyof typeof labels }) {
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
