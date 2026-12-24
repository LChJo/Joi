/* global $, mailUI, activeChat, addressedWork, button, context, drafts, esc, flowKey, followUpMember, fromAgent,
   groupId, icon, jobText, message, mine, msg, people, recordMemberNote, refreshMemberChat, reopenGoal,
   selected, tasks, touch */
/* exported resumeMessages, settleMessages, showFoldSample, toggleDiscussion */

'use strict';

// Task details and transient bubbles reference the same exchange. Only its presentation changes.
const readingTime = 6000;
const activeClocks = new Map();

function recordExchange(t, entry, at) {
  const job = t.work.find((w) => !w.preparing && (at ? w.agent === at : t.work.length === 1));
  const author = at && !entry.delivery ? 'joi' : job?.agent || 'joi';
  const exchange = {
    ...entry,
    id: t.notes.length,
    task: t.id,
    version: t.history.length,
    agent: author === 'joi' ? 'Joi' : people[author][0],
    author,
    anchor: job?.id || 'goal',
    time: new Date().toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' }),
    pending: true,
  };
  t.notes.push(exchange);
  t.clock = { left: readingTime };
  msg(flowKey(t), { exchange });
  if (job) recordMemberNote(t, job, exchange);
  return exchange;
}
function recordAnswer(t, choice) {
  mailUI.keep(t);
  const question = t.summary;
  const text = t.choices[choice];
  t.state = 'running';
  t.summary = '按你的选择继续 · ' + text;
  t.work[0].progress = t.summary;
  recordExchange(t, { kind: '回答', question, text });
}
function recordSupplement(t, text, at) {
  mailUI.keep(t);
  const note = (at ? '@' + people[at][0] + '&emsp;' : '') + text;
  if (t.state === 'done') {
    msg(flowKey(t), mine(note));
    return reopenGoal(t, text, at);
  }
  if (t.state === 'failed' || t.state === 'stopped') {
    msg(flowKey(t), mine(note), { event: '已保留留言，任务恢复后一起处理。' });
    return;
  }
  const work = at && addressedWork(t, at);
  if (t.state === 'running' && work?.done) {
    msg(flowKey(t), mine(note));
    return followUpMember(t, work, text);
  }
  if (t.state === 'running' && work && !work.preparing) {
    const keepQuote =
      t.id === 'story' && !t.history.length && at === 'lime' && /^开头保留受访者的?原话[。！!]?$/.test(text);
    const entry = recordExchange(t, { kind: '补充', text: note, delivery: 'waiting', keepQuote }, at);
    return simulateReception(t, entry, work);
  }
  const reply = at ? '已记下给' + people[at][0] + '的留言。' : '收到，已补充到「' + t.title + '」。';
  recordExchange(t, { kind: '补充', text: note, reply }, at);
}
function deliveryText(e) {
  if (e.delivery === 'waiting')
    return tasks[e.task].state === 'running' ? 'Joi 已记录 · 等' + e.agent + '接收' : 'Joi 已记录 · 等任务恢复';
  if (e.delivery === 'received') return e.agent + '已接收 · Joi 等待交付';
  if (e.delivery === 'reviewed') return e.reply ? 'Joi 已核对补充与交付' : 'Joi 已核对 · 未直接送达，待核实';
  return '';
}
// Demo receipts belong to one assignment. A late callback cannot acknowledge another round.
function simulateReception(t, entry, job) {
  clearTimeout(entry.timer);
  entry.timer = setTimeout(() => {
    if (
      t.state !== 'running' ||
      job.done ||
      entry.delivery !== 'waiting' ||
      !t.work.includes(job) ||
      entry.version !== t.history.length
    )
      return;
    entry.delivery = 'received';
    entry.reply = entry.keepQuote
      ? '好，我会把受访者的原话放在开头，背景介绍移到第二段。'
      : /进度|进展|做到哪|写到哪|怎么样了/.test(entry.text)
        ? jobText(t, job)
        : '看到了，我会对照这条补充检查手上的工作。';
    if (entry.pending) t.clock = { left: readingTime };
    if (selected !== t) return;
    if (activeChat?.job === job) refreshMemberChat();
    const stream = $('#stream');
    const pinned = stream && stream.scrollHeight - stream.scrollTop - stream.clientHeight < 2;
    const row = $(`#stream .exchange[data-note="${entry.id}"]`);
    if (row) row.outerHTML = exchangeBubbles(entry);
    for (const node of document.querySelectorAll(`[data-receipt="${entry.id}"]`))
      node.innerHTML = receiptLog(entry);
    if (pinned) stream.scrollTop = stream.scrollHeight;
    syncDiscussions();
  }, 1600);
}
function resumeMessages(t) {
  for (const e of t.notes) {
    const job = t.work.find((w) => w.id === e.anchor);
    if (job && !job.done && e.delivery === 'waiting') simulateReception(t, e, job);
  }
}
function settleMessages(t, job) {
  for (const e of t.notes) {
    if (!e.delivery || e.anchor !== job.id || e.delivery === 'reviewed') continue;
    clearTimeout(e.timer);
    if (e.keepQuote && e.delivery === 'received') {
      job.result = '已保留受访者的原话作为导语，三个协作案例的引用和署名已核对。';
      job.detail = '第一段保留受访者对交接稿件的描述，第二段再交代三个人的分工。正文按起草、资料核实和校对展开。';
    }
    e.delivery = 'reviewed';
    if (e.pending) t.clock = { left: readingTime };
  }
}
function showFoldSample(t) {
  if (t.notes.length || t.state !== 'wait' || t.archive) return;
  recordAnswer(t, 0);
  recordSupplement(t, '也请检查一下窄屏上的按钮会不会挡住正文。');
  touch(t.group);
}
function exchangeBubbles(entry) {
  const t = tasks[entry.task];
  if (!entry.pending || t.archive) return '';
  const ref = (entry.question ? '回答 · ' : '补充给 · ') + t.title;
  const control =
    t.notes.at(-1) === entry
      ? button(
          'fold:' + t.id,
          icon('ArrowUp') + '<span>稍后收进任务卡</span><span>立即收进任务卡</span>',
          'fold-now',
          '立即收进任务卡，停留阅读时暂停自动收起',
        )
      : '';
  return `<div class="exchange" data-exchange="${t.id}" data-for="${entry.anchor}" data-note="${entry.id}">
    ${message({ ...mine(entry.text), ref })}
    ${entry.delivery ? `<div class="delivery" role="status">${esc(deliveryText(entry))}</div>` : ''}
    ${entry.reply ? fromAgent(entry.author, `<div class="bubble">${esc(entry.reply)}</div>${control}`) : control}
  </div>`;
}
function receiptLog(e) {
  const line = (who, text) => `<div class="log-line"><b>${esc(who)}</b><span>${esc(text)}</span></div>`;
  return `<div class="log-kind">${e.kind} <time>${e.time}</time></div>
    ${e.question ? line(e.agent, e.question) : ''}${line('我', e.text)}${e.reply ? line(e.agent, e.reply) : ''}
    ${e.delivery ? `<small>${esc(deliveryText(e))}</small>` : ''}`;
}
function discussionLog(entries) {
  return `<ol class="discussion-log">${entries.map((e) => `<li data-receipt="${e.id}">${receiptLog(e)}</li>`).join('')}</ol>`;
}
function discussionSlot(t, anchor) {
  const entries = t.notes.filter((e) => !e.pending && e.anchor === anchor);
  if (!entries.length) return '';
  const open = !!t.openNotes?.[anchor];
  return `<div class="discussion">
    <button type="button" class="discussion-toggle" data-do="discussion:${t.id}:${anchor}" aria-expanded="${open}" aria-controls="discussion-${t.id}-${anchor}">
      ${icon('ChatsCircle')}<b>${entries.length} 轮对话</b>
      <span>${open ? '收起' : esc(entries.at(-1).text)}</span>${icon('CaretDown')}
    </button>
    <div id="discussion-${t.id}-${anchor}" ${open ? '' : 'hidden'}>${open ? discussionLog(entries) : ''}</div>
  </div>`;
}
function toggleDiscussion(t, anchor) {
  t.openNotes ??= {};
  t.openNotes[anchor] = !t.openNotes[anchor];
  const card = $(`[data-anchor="${anchor}"]`);
  const slot = card.querySelector('.discussion');
  const y = slot.getBoundingClientRect().top;
  const stream = $('#stream');
  slot.outerHTML = discussionSlot(t, anchor);
  const toggle = card.querySelector('.discussion-toggle');
  stream.scrollTop += toggle.parentElement.getBoundingClientRect().top - y;
  toggle.focus({ preventScroll: true });
}

function reading(nodes) {
  const selection = document.getSelection();
  return nodes.some(
    (node) =>
      node.matches(':focus-within') ||
      node.querySelector('.bubble:hover,.fold-now:hover,.author:hover,.byline:hover') ||
      (selection && !selection.isCollapsed && selection.containsNode(node, true)),
  );
}
// Only the current group's visible conversation owns countdowns. A new reply resets its own clock.
function syncDiscussions() {
  const now = performance.now();
  for (const [clock, timer] of activeClocks) {
    clearTimeout(timer.handle);
    clock.left = Math.max(0, timer.end - now);
  }
  activeClocks.clear();
  if (document.hidden || !groupId || $('#dialog').open || $('#shell main')?.inert) return;
  const waiting = new Map();
  for (const el of document.querySelectorAll('#stream [data-exchange]')) {
    const t = tasks[el.dataset.exchange];
    if (!waiting.has(t)) waiting.set(t, []);
    waiting.get(t).push(el);
  }
  for (const [t, nodes] of waiting) {
    const clock = t.clock;
    if (
      !clock ||
      t.notes.some((e) => e.pending && e.delivery === 'waiting') ||
      reading(nodes) ||
      (drafts[context]?.at && !drafts[context].newTask)
    )
      continue;
    activeClocks.set(clock, {
      end: now + clock.left,
      handle: setTimeout(() => {
        if (clock === t.clock && groupId === t.group && !reading(nodes)) foldDiscussion(t);
        else syncDiscussions();
      }, clock.left),
    });
  }
}
for (const event of ['pointerover', 'pointerout', 'focusin', 'focusout']) {
  document.addEventListener(event, (e) => {
    if (e.target.closest?.('.exchange')) queueMicrotask(syncDiscussions);
  });
}
document.addEventListener('selectionchange', syncDiscussions);
document.addEventListener('visibilitychange', syncDiscussions);
document.addEventListener('close', syncDiscussions, true);
window.addEventListener('resize', syncDiscussions);

function foldDiscussion(t, manual = false) {
  if (!t.clock || t.group !== groupId || t.archive) return;
  const anchors = new Map(
    Array.from(document.querySelectorAll('#stream [data-anchor]'), (el) => [el.dataset.anchor, el]),
  );
  const nodes = Array.from(document.querySelectorAll(`#stream [data-exchange="${t.id}"]`));
  if (!nodes.length || nodes.some((el) => !anchors.has(el.dataset.for))) return;
  const stream = $('#stream');
  const bounds = stream.getBoundingClientRect();
  const pinned = stream.scrollHeight - stream.scrollTop - stream.clientHeight < 2;
  const visible = (r) => r.bottom > bounds.top && r.top < bounds.bottom;
  const before = Array.from(stream.querySelectorAll('.thread > *'), (el) => [el, el.getBoundingClientRect()]);
  const anchor = before.find(([el, r]) => !nodes.includes(el) && visible(r));
  const restoreFocus = nodes.some((el) => el.contains(document.activeElement));
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const oldAnchor = stream.style.overflowAnchor;
  stream.style.overflowAnchor = 'none';

  for (const entry of t.notes) entry.pending = false;
  t.clock = null;
  for (const node of nodes) node.remove();
  const targets = new Map();
  for (const anchor of new Set(nodes.map((el) => el.dataset.for))) {
    const card = anchors.get(anchor),
      previous = card.querySelector('.discussion');
    const logTop = card.querySelector('.discussion-log')?.scrollTop;
    const focused = previous?.matches(':focus-within');
    if (previous) previous.outerHTML = discussionSlot(t, anchor);
    else card.insertAdjacentHTML('beforeend', discussionSlot(t, anchor));
    const toggle = card.querySelector('.discussion-toggle');
    if (logTop != null) card.querySelector('.discussion-log').scrollTop = logTop;
    if (focused) toggle.focus({ preventScroll: true });
    for (const node of nodes) if (node.dataset.for === anchor) targets.set(node, toggle);
  }
  const target = targets.get(nodes.at(-1));
  if (pinned) stream.scrollTop = stream.scrollHeight;
  else if (anchor) stream.scrollTop += anchor[0].getBoundingClientRect().top - anchor[1].top;
  stream.style.overflowAnchor = oldAnchor;
  if (manual || restoreFocus) target.focus({ preventScroll: true });
  if (manual && !visible(target.getBoundingClientRect())) target.scrollIntoView({ block: 'nearest' });
  $('#fold-status').textContent = `${nodes.length} 轮对话已收进「${t.title}」，可在任务卡里展开。`;
  if (!reduced) animateFold(stream, bounds, before, targets, target);
  syncDiscussions();
}

// Measure both layouts once. Animate only the displaced rows and move the old bubbles on a
// clipped, inert layer so the composer, caret, and other conversations never get rebuilt.
function animateFold(stream, bounds, before, targets, target) {
  const inside = (r) => r.bottom > bounds.top && r.top < bounds.bottom;
  const layer = document.createElement('div');
  layer.className = 'fold-layer';
  layer.inert = true;
  layer.style.top = bounds.top - stream.parentElement.getBoundingClientRect().top + 'px';
  layer.style.height = bounds.height + 'px';
  const ease = 'cubic-bezier(.22,.76,.18,1)';
  for (const [el, r] of before) {
    if (targets.has(el)) {
      if (!inside(r)) continue;
      const to = targets.get(el).getBoundingClientRect();
      layer.append(el);
      Object.assign(el.style, {
        left: r.left - bounds.left + 'px',
        top: r.top - bounds.top + 'px',
        width: r.width + 'px',
      });
      const x = to.left + to.width / 2 - r.left - r.width / 2;
      const y = to.top + to.height / 2 - r.top - r.height / 2;
      const dock = inside(to) && Math.abs(y) < bounds.height;
      el.animate(
        [
          { opacity: 1, transform: 'translate(0,0) scale(1)' },
          { opacity: 0, transform: dock ? `translate(${x}px,${y}px) scale(.18)` : 'translateY(-10px) scale(.97)' },
        ],
        { duration: dock ? 330 : 180, easing: 'cubic-bezier(.4,0,.42,1)', fill: 'forwards' },
      );
    } else {
      const after = el.getBoundingClientRect();
      if (Math.abs(after.top - r.top) < 1 || (!inside(r) && !inside(after))) continue;
      el.animate([{ transform: `translateY(${r.top - after.top}px)` }, { transform: 'translateY(0)' }], {
        delay: 100,
        duration: 350,
        easing: ease,
        fill: 'backwards',
      });
    }
  }
  if (layer.childElementCount) {
    stream.before(layer);
    Promise.allSettled(layer.getAnimations({ subtree: true }).map((a) => a.finished)).then(() => layer.remove());
  }
  if (inside(target.getBoundingClientRect()))
    target.animate(
      [
        { opacity: 0, transform: 'translateY(5px)' },
        { opacity: 1, background: 'color-mix(in srgb, var(--green) 13%, transparent)', offset: 0.45 },
        { opacity: 1, transform: 'none', background: 'transparent' },
      ],
      { delay: 210, duration: 530, fill: 'backwards', easing: 'ease-out' },
    );
}
