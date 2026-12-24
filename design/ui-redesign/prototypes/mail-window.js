/* global sizePanel */
/* exported installMailWindow */
'use strict';

// A smaller host may constrain the visible rectangle without replacing the user's normal bounds.
function createMailFrame() {
  let normal, maximized = false;
  const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
  function bounds(area) {
    if (maximized) return { x: 0, y: 0, ...area };
    const compact = area.width <= 760;
    const defaultWidth = compact ? area.width - 20 : Math.min(1240, area.width * 0.91);
    const defaultHeight = compact ? area.height - 42 : Math.min(820, area.height * 0.86);
    const width = clamp(normal?.width ?? Math.round(defaultWidth), 320, area.width);
    const height = clamp(normal?.height ?? Math.round(defaultHeight), 360, area.height);
    return {
      x: clamp(normal?.x ?? Math.round((area.width - width) / 2), 0, area.width - width),
      y: clamp(normal?.y ?? Math.round((area.height - height) / 2), 0, area.height - height),
      width, height,
    };
  }
  function adjust(start, edge, dx, dy, area) {
    if (maximized) return;
    if (edge === 'move') {
      normal = { ...start, x: start.x + dx, y: start.y + dy };
    } else {
      let { x, y } = start;
      let right = x + start.width, bottom = y + start.height;
      if (edge.includes('w')) x = clamp(x + dx, 0, Math.max(0, right - 320));
      if (edge.includes('n')) y = clamp(y + dy, 0, Math.max(0, bottom - 360));
      if (edge.includes('e')) right = clamp(right + dx, x + 320, area.width);
      if (edge.includes('s')) bottom = clamp(bottom + dy, y + 360, area.height);
      normal = { x, y, width: right - x, height: bottom - y };
    }
    normal = bounds(area);
  }
  function toggle(area) {
    if (!maximized) normal ??= bounds(area);
    maximized = !maximized;
  }
  return { bounds, adjust, toggle, get maximized() { return maximized; } };
}

function installMailWindow(dialog) {
  const frame = createMailFrame();
  const area = () => ({ width: document.documentElement.clientWidth, height: document.documentElement.clientHeight });
  let drag;
  function layout() {
    const { x, y, width, height } = frame.bounds(area());
    Object.assign(dialog.style, { left: x + 'px', top: y + 'px', width: width + 'px', height: height + 'px' });
  }
  function refresh() {
    const control = dialog.querySelector('.mail-size');
    dialog.classList.toggle('maximized', frame.maximized);
    const label = frame.maximized ? '还原邮箱' : '最大化邮箱';
    control.title = label;
    control.setAttribute('aria-label', label);
    layout();
  }
  function toggle() {
    frame.toggle(area());
    refresh();
  }
  function endDrag() {
    drag = null;
    dialog.classList.remove('mail-dragging');
  }
  dialog.addEventListener('pointerdown', event => {
    if (!event.isPrimary || event.button !== 0 || event.target.closest('button')) return;
    const handle = event.target.closest('[data-edge], .mail-caption');
    if (!handle) return;
    event.preventDefault();
    handle.setPointerCapture(event.pointerId);
    drag = { edge: handle.dataset.edge || 'move', start: frame.bounds(area()),
      x: event.clientX, y: event.clientY, id: event.pointerId };
    dialog.classList.add('mail-dragging');
  });
  dialog.addEventListener('pointermove', event => {
    if (drag?.id !== event.pointerId) return;
    const dx = event.clientX - drag.x, dy = event.clientY - drag.y;
    if (frame.maximized) {
      if (drag.edge !== 'move' || Math.hypot(dx, dy) < 4) return;
      // Restore under the same horizontal point on the title bar.
      frame.toggle(area());
      const restored = frame.bounds(area());
      restored.x = drag.x - drag.x / drag.start.width * restored.width;
      restored.y = 0;
      drag.start = restored;
      refresh();
    }
    frame.adjust(drag.start, drag.edge, dx, dy, area());
    layout();
  });
  dialog.addEventListener('lostpointercapture', endDrag);
  dialog.addEventListener('dblclick', event => {
    if (event.target.closest('.mail-caption') && !event.target.closest('button')) toggle();
  });
  window.addEventListener('resize', () => { if (dialog.open) layout(); });
  new ResizeObserver(() => {
    if (!dialog.open) return;
    for (const handle of dialog.querySelectorAll('.split-handle')) sizePanel(handle);
  }).observe(dialog);
  return function mount() {
    endDrag();
    dialog.querySelector('.mail-size').onclick = toggle;
    for (const edge of ['n', 'e', 's', 'w', 'ne', 'se', 'sw', 'nw']) {
      const grip = document.createElement('div');
      grip.dataset.edge = edge;
      grip.className = 'mail-grip';
      grip.setAttribute('aria-hidden', 'true');
      dialog.append(grip);
    }
    refresh();
  };
}
