import { useLayoutEffect, useRef, type MouseEvent, type PointerEvent } from "react";

/** Keep the selected item visible without moving the surrounding chat or report vertically. */
export function useHorizontalSelection<T extends HTMLElement>(selectedId: string | undefined, count: number, selectedIndex?: number) {
  const strip = useRef<T>(null);
  useLayoutEffect(() => {
    const container = strip.current;
    if (!container) return;
    const active = container.querySelector<HTMLElement>('[aria-selected="true"], [aria-pressed="true"]');
    if (!active) {
      container.scrollLeft = 0;
      return;
    }
    const reveal = () => {
      const row = container.getBoundingClientRect();
      const item = active.getBoundingClientRect();
      if (item.left < row.left) container.scrollLeft += item.left - row.left;
      else if (item.right > row.right) container.scrollLeft += item.right - row.right;
    };
    reveal();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(reveal);
    observer.observe(container);
    return () => observer.disconnect();
  }, [selectedId, count, selectedIndex]);
  return strip;
}

/** Overflow takes the primary drag gesture. The picker and Alt-drag still support manual ordering. */
export function useTabPan() {
  const start = useRef<{ pointer: number; x: number; left: number } | null>(null);
  const moved = useRef(false);
  function end(event: PointerEvent<HTMLElement>) {
    if (start.current?.pointer !== event.pointerId) return;
    start.current = null;
    delete event.currentTarget.dataset.panning;
  }
  return {
    onPointerDown(event: PointerEvent<HTMLElement>) {
      const bar = event.currentTarget;
      if (event.button !== 0 || !event.isPrimary) return;
      moved.current = false;
      if (event.pointerType === "touch" || event.altKey || bar.scrollWidth <= bar.clientWidth) return;
      const target = event.target instanceof Element ? event.target.closest("button") : null;
      event.preventDefault();
      (target ?? bar).setPointerCapture(event.pointerId);
      start.current = { pointer: event.pointerId, x: event.clientX, left: bar.scrollLeft };
    },
    onPointerMove(event: PointerEvent<HTMLElement>) {
      const origin = start.current;
      if (origin?.pointer !== event.pointerId) return;
      const delta = event.clientX - origin.x;
      if (!moved.current && Math.abs(delta) < 4) return;
      if (!moved.current) event.currentTarget.dataset.panning = "true";
      moved.current = true;
      event.currentTarget.scrollLeft = origin.left - delta;
    },
    onPointerUp: end,
    onPointerCancel: end,
    onLostPointerCapture: end,
    onClickCapture(event: MouseEvent<HTMLElement>) {
      if (!moved.current || !event.detail) return;
      moved.current = false;
      event.preventDefault();
      event.stopPropagation();
    },
  };
}
