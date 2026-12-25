/* exported createLetterList */
'use strict';

// One instance belongs to one key. Only the recent view is bounded.
function createLetterList() {
  const messages = new Map();
  const pending = new Set();
  let latest = [];
  function put(item) {
    if (messages.has(item.id)) return messages.get(item.id);
    messages.set(item.id, item);
    if (item.step !== 2) pending.add(item);
    latest = [item, ...latest].sort((a, b) => b.started - a.started).slice(0, 100);
    return item;
  }
  function sync(now) {
    const changes = [];
    for (const item of pending) {
      item.beats = Math.max(0, Math.floor((now - item.started) / 3000));
      const next = item.beats >= 5 ? 2 : item.beats >= 2 ? 1 : 0;
      if (item.step >= next) continue;
      item.step = next;
      if (next === 2) {
        item.unread = true;
        pending.delete(item);
      }
      changes.push(item);
    }
    return changes;
  }
  return { put, sync, recent: () => latest, get: id => messages.get(id) };
}
