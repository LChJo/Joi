/* global $, resizeInput, wideGoals */
/* exported enablePanels */

'use strict';

// Store the preferred widths separately from the space available in this window.
const panelWidths = new Map();
function panelBounds(id, initialLayout = false) {
  const wide = wideGoals.matches;
  const viewport = document.documentElement.clientWidth;
  if (id === 'settings-nav') {
    return { min: 188, max: Math.max(188, $('.settings').clientWidth - 444), initial: 218 };
  }
  if (id === 'journey-art') {
    const width = $('.journey').clientWidth;
    const compact = viewport <= 1100;
    return {
      min: 340,
      max: Math.max(340, width - (compact ? 455 : 540)),
      initial: width * (compact ? 0.45 : 0.46),
    };
  }
  if (id === 'rail') {
    const floating = viewport <= 810;
    const initial = floating
      ? Math.min(310, viewport * 0.88)
      : viewport <= 900
        ? 258
        : Math.max(270, Math.min(320, viewport * 0.22));
    // Leave room for the task tabs and the right sidebar while both panels are visible.
    const reserved = wide && $('#drawer') ? (initialLayout ? 320 : $('#drawer').offsetWidth) : 0;
    const max = floating ? viewport - 20 : viewport - 480 - reserved;
    return { min: Math.min(246, max), max, initial };
  }
  return wide
    ? {
        min: 320,
        max: viewport - $('#rail').offsetWidth - 480,
        initial: Math.max(340, Math.min(425, viewport * 0.27)),
      }
    : { min: Math.min(284, viewport), max: viewport, initial: Math.min(395, viewport) };
}
function sizePanel(handle, requested, initialLayout = false) {
  const id = handle.getAttribute('aria-controls');
  const { min, max, initial } = panelBounds(id, initialLayout);
  const width = Math.max(min, Math.min(max, requested ?? panelWidths.get(id) ?? initial));
  if (requested != null) panelWidths.set(id, width);
  const host = handle.parentElement;
  const layout = id === 'settings-nav' || id === 'journey-art' ? host.parentElement : host;
  layout.style.setProperty('--panel-width', width + 'px');
  if (id === 'drawer') $('#shell').style.setProperty('--drawer-width', width + 'px');
  handle.setAttribute('aria-valuemin', String(Math.round(min)));
  handle.setAttribute('aria-valuemax', String(Math.round(max)));
  handle.setAttribute('aria-valuenow', String(Math.round(width)));
}
function syncPanels() {
  const handles = document.querySelectorAll('.split-handle');
  for (const handle of handles) sizePanel(handle, undefined, true);
  if (handles.length === 2) handles[0].setAttribute('aria-valuemax', panelBounds('rail').max);
}
function enablePanels() {
  const panels = { rail: '聊天列表', drawer: '右侧信息栏', 'settings-nav': '设置导航', 'journey-art': '引导插画' };
  for (const [id, label] of Object.entries(panels)) {
    const host = document.getElementById(id);
    if (!host) continue;
    const handle = document.createElement('div');
    handle.className = 'split-handle';
    handle.tabIndex = 0;
    handle.setAttribute('role', 'separator');
    handle.setAttribute('aria-controls', id);
    handle.setAttribute('aria-orientation', 'vertical');
    handle.setAttribute('aria-label', '调整' + label + '宽度');
    handle.title = '拖动或用左右键调整宽度，双击恢复默认';
    host.append(handle);
    const sign = id === 'drawer' ? -1 : 1;
    let drag;
    const resize = (width) => {
      const stream = $('#stream');
      const atEnd = stream && stream.scrollHeight - stream.scrollTop - stream.clientHeight < 2;
      sizePanel(handle, width);
      const other = $(id === 'drawer' ? '#rail .split-handle' : '#drawer .split-handle');
      if (other) other.setAttribute('aria-valuemax', panelBounds(other.getAttribute('aria-controls')).max);
      if (stream) {
        resizeInput();
        if (atEnd) stream.scrollTop = stream.scrollHeight;
        $('.flow-tabs [aria-current]')?.scrollIntoView({ inline: 'nearest', block: 'nearest' });
      }
    };
    handle.onpointerdown = (e) => {
      if (!e.isPrimary || e.button !== 0) return;
      e.preventDefault();
      handle.setPointerCapture(e.pointerId);
      drag = { x: e.clientX, width: host.getBoundingClientRect().width, id: e.pointerId };
      handle.classList.add('dragging');
    };
    handle.onpointermove = (e) => {
      if (drag?.id === e.pointerId) resize(drag.width + sign * (e.clientX - drag.x));
    };
    handle.onlostpointercapture = () => {
      drag = null;
      handle.classList.remove('dragging');
    };
    handle.ondblclick = () => {
      panelWidths.delete(id);
      resize();
    };
    handle.onkeydown = (e) => {
      const { min, max } = panelBounds(id);
      const step = sign * (e.shiftKey ? 40 : 12);
      const width = host.getBoundingClientRect().width;
      const values = { ArrowLeft: width - step, ArrowRight: width + step, Home: min, End: max };
      if (!Object.hasOwn(values, e.key)) return;
      e.preventDefault();
      resize(values[e.key]);
    };
  }
  syncPanels();
}
window.addEventListener('resize', syncPanels);
