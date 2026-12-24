/* global mailUI, $, button, closeModal, displayTitles, drafts, esc, filter:writable, flowKey, groupId, groupRoute,
   groups, icon, modal, namedGroup, navigate, orders, pill, positions, proposals, refineTitles, render,
   routineForm, routines, selected, tasks, timeline, titleRequests, toast, uniqueTaskTitle */
/* exported itemAction, moreButton, saveTitle, showItemMenu */

'use strict';

function moreButton(kind, id) {
  const name = kind === 'group' ? groups[id].name : tasks[id].title;
  return `<button class="item-more" data-do="more:${kind}:${id}" popovertarget="item-menu" aria-controls="item-menu" aria-expanded="false" aria-label="${esc(name)}的更多操作">
    <svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor" aria-hidden="true"><circle cx="5" cy="12" r="1.9"/><circle cx="12" cy="12" r="1.9"/><circle cx="19" cy="12" r="1.9"/></svg>
  </button>`;
}

let itemTrigger;
const itemMenu = document.querySelector('#item-menu');
function closeItemMenu() {
  if (itemMenu.matches(':popover-open')) itemMenu.hidePopover();
}
itemMenu.addEventListener('beforetoggle', (e) => {
  if (e.newState === 'closed') {
    itemTrigger?.setAttribute('aria-expanded', 'false');
    itemTrigger = null;
  }
});
function showItemMenu(trigger) {
  if (itemTrigger === trigger) return closeItemMenu();
  closeItemMenu();
  itemTrigger = trigger;
  const [, kind, id] = trigger.dataset.do.split(':');
  const key = kind + ':' + id;
  itemMenu.setAttribute('aria-label', trigger.getAttribute('aria-label'));
  itemMenu.innerHTML = kind === 'task' && tasks[id]?.mail ? mailUI.menu(tasks[id]) : [
    ['edit', 'PencilSimple', '编辑'],
    ['scheduleItem', 'ClockClockwise', '定时任务'],
    ['archiveItem', 'Archive', '归档'],
    ['deleteItem', 'Trash', '删除'],
  ]
    .map(([action, symbol, name]) =>
      button(action + ':' + key, icon(symbol) + name, action === 'deleteItem' ? 'danger' : ''),
    )
    .join('');
  itemMenu.showPopover({ source: trigger });
  trigger.setAttribute('aria-expanded', 'true');
  const box = trigger.getBoundingClientRect();
  const { offsetWidth: w, offsetHeight: h } = itemMenu;
  itemMenu.style.left = Math.max(8, Math.min(box.right - w, innerWidth - w - 8)) + 'px';
  itemMenu.style.top = Math.max(8, box.bottom + h + 12 > innerHeight ? box.top - h - 5 : box.bottom + 5) + 'px';
  itemMenu.firstElementChild.focus({ preventScroll: true });
}
window.addEventListener('resize', closeItemMenu);
document.addEventListener(
  'scroll',
  (e) => {
    if (itemTrigger && e.target.contains(itemTrigger)) closeItemMenu();
  },
  true,
);
itemMenu.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    e.preventDefault();
    e.stopPropagation();
    itemTrigger?.focus({ preventScroll: true });
    closeItemMenu();
  }
  if (['ArrowDown', 'ArrowUp'].includes(e.key)) {
    e.preventDefault();
    const items = Array.from(itemMenu.children);
    items[(items.indexOf(e.target) + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length].focus();
  }
});

function renameGroup(group, name, scope) {
  if (name === (group.fullName || group.name)) return;
  const title = namedGroup(name, displayTitles(name + ' ' + (scope || ''), group.scene).group);
  titleRequests.delete(group);
  if (group.project === group.name) group.project = title.name;
  Object.assign(group, { fullName: undefined }, title);
  if (title.fullName) refineTitles({ group, brief: title.fullName });
}
function saveTitle(form, name) {
  const { kind, id } = form.dataset;
  if (!name.trim()) return form.elements.namedItem('name').focus();
  if (kind === 'group') {
    renameGroup(groups[id], name.trim(), groups[id].scope);
    if (!groups[id].name.toLowerCase().includes(filter.toLowerCase())) filter = '';
  } else {
    const task = tasks[id];
    titleRequests.delete(task);
    task.title = uniqueTaskTitle(task.group, name.trim(), task);
  }
  closeModal();
  render();
}
function itemAction(action, kind, id) {
  closeItemMenu();
  const group = kind === 'group';
  const item = group ? groups[id] : tasks[id];
  if (!item) return;
  if (action === 'scheduleItem') return group ? routineForm(null, undefined, id) : routineForm(item);
  const label = group ? '群聊' : '任务';
  const name = esc(group ? item.fullName || item.name : item.title);
  if (action === 'edit') {
    modal(
      '编辑' + label,
      `<form id="edit-title" data-kind="${kind}" data-id="${id}">
      <label>${group ? '群名称' : '任务标题'}<input required name="name" value="${name}"></label>
      <div class="actions">${pill('close', '取消')}<button class="pill primary">保存</button></div></form>`,
    );
    return $('#edit-title input').select();
  }
  const affected = group ? Object.values(tasks).filter((t) => t.group === id) : [item];
  if (action === 'deleteItem') {
    const impact = group
      ? '群内 ' + affected.length + ' 项任务（含已归档）及其对话和报告将一起删除。'
      : '这项任务的对话和报告将一起删除，群内其他任务会保留。';
    const scheduled = routines.some((r) => (group ? r.g === id : r.goal === id));
    return modal(
      '删除' + label + '？',
      `<p>「${name}」</p><p>${impact}${scheduled ? '关联的定时任务将暂停。' : ''}删除后无法从归档恢复。</p>
      <div class="actions">${pill('close', '取消')}${button('removeItem:' + kind + ':' + id, '确认删除', 'pill destructive')}</div>`,
    );
  }
  const currentItem = group ? groupId === id : selected?.id === id;
  if (action === 'archiveItem') item.archive = true;
  else if (action === 'removeItem') removeItems(group ? id : null, affected);
  closeModal();
  if (currentItem) navigate(group ? 'joi' : groupRoute(item.group));
  else render();
  toast(action === 'archiveItem' ? '已归档，可在「全部功能」中恢复' : '已删除' + label);
}

// The prototype removes only the selected records and their references in the in-memory demo.
function removeItems(group, items) {
  const ids = new Set(items.map((t) => t.id));
  for (const task of items) {
    titleRequests.delete(task);
    for (const note of task.notes) clearTimeout(note.timer);
    task.clock = null;
    const key = flowKey(task);
    delete tasks[task.id];
    delete timeline[key];
    delete drafts[key];
    delete positions[key];
  }
  if (group) {
    titleRequests.delete(groups[group]);
    orders.splice(orders.indexOf(group), 1);
    delete groups[group];
    delete drafts[group];
    delete timeline[group];
    delete positions[group];
    for (const proposal of Object.values(proposals)) if (proposal.created === group) delete proposal.created;
    for (const d of Object.values(drafts)) if (d.to === group) d.to = null;
  }
  for (const plan of routines) {
    if (ids.has(plan.goal) || (group && plan.g === group)) {
      plan.on = false;
      plan.goal = '';
      if (group) plan.g = '';
      plan.reassign = true;
    }
  }
  for (const [key, messages] of Object.entries(timeline)) {
    timeline[key] = messages.filter((m) => {
      if (ids.has(m.report) || (group && m.created === group)) return false;
      if (!m.receipt) return true;
      m.receipt = m.receipt.filter((id) => !ids.has(id));
      return m.receipt.length > 0;
    });
  }
}
