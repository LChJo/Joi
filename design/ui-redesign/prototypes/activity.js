/* global $, availableModel, button, deliveryText, esc, face, go, groupRoute, ib, icon, jobRoute,
   jobState, jobText, memberHeading, offline, people, pill, recordSupplement, render, requestModel,
   selected, surveyWork, taskRoute, touch */
/* exported liveActivity, livePreview, memberChat, recordMemberNote, sendMember */

'use strict';

// Each demo line is one public message. Text fragments extend the same message in both views.
const samples = {
  story: {
    lime: [
      ['读完三份访谈了，三个人讲到了同一次交稿。', '已读 3 份访谈'],
      ['开头从这篇稿子第一次交到同事手里写起。', '起草周刊正文'],
      ['“我把第一稿交出去时，标题还是空的。”', '写入 · 周刊正文.md'],
      ['接手的人先划出一句没有出处的引语。'],
      ['她把录音倒回两分钟，找到了原话。', '核对访谈记录'],
      ['到第三个人手上，稿子里多了两条批注。'],
      ['一条标着原始出处，一条写着备选标题。', '更新 · 周刊正文.md'],
      ['结尾回到那个空白标题，讲三人怎样定稿。', '校对引用与署名'],
    ],
    tangerine: [
      ['封面用三个角色，分别对应写作、核实和校对。', '已读封面简报'],
      ['把稿纸放在画面中央，让视线跟着它走。', '绘制构图草案'],
      ['左侧人物刚落笔，中间的人伸手接稿。'],
      ['右侧人物拿着铅笔，给最后一处改动做记号。', '绘制 · 封面草图.svg'],
      ['刊名放在左上角，给期号留一行位置。'],
      ['用浅米色做底，深绿色突出接力的动作。', '调整封面配色'],
      ['缩到手机宽度，仍能看清三个人的手势。', '预览小尺寸封面'],
    ],
    rose: [
      ['正文篇幅已定，可以预留周五的发布时段。', '整理发布渠道'],
      ['上午核对链接，下午发给订阅者。', '编排发布清单'],
      ['封面确认后，把缩略图补进预览邮件。', '更新 · 发布计划.md'],
    ],
  },
  parallel: {
    lime: [
      ['订阅页先说清楚每周五能收到什么。', '已读订阅亮点'],
      ['第一版标题是「每周五，读一个创作故事」。', '写入 · 订阅页文案.md'],
      ['另一版从读者能带走的方法写起。'],
      ['「从真实故事里，带走一份创作清单。」', '比对两个版本'],
    ],
  },
};
const conversations = new WeakMap();
let activeChat, outputTimer;
const memberChatRoute = (t, job) => groupRoute(t.group, 'chat/' + t.id + '/' + job.id);
function conversation(t, job) {
  if (conversations.has(job)) return conversations.get(job);
  const script = job.script || samples[t.id]?.[job.agent];
  const demo = job.id.startsWith('r0a') && !job.done && !job.preparing ? script : null;
  const session = {
    task: t,
    job,
    items: [],
    draft: '',
    top: null,
    queue: demo?.slice(2) || [],
    due: performance.now() + 3500 + (job.agent === 'tangerine' ? 1250 : 0),
  };
  if (demo) for (const [text, tool] of demo.slice(0, 2)) session.items.push({ text, tool });
  else if (job.progress && !job.done && !job.preparing) session.items.push({ text: job.progress });
  conversations.set(job, session);
  return session;
}
function recordMemberNote(t, job, note) {
  conversation(t, job).items.push({ note });
}
const recentLines = (s) => s.items.filter((item) => item.text).slice(-2);
const latestActivity = (s) => s.items.findLast((item) => item.tool)?.tool;
function previewLines(s) {
  const lines = recentLines(s);
  return lines.length
    ? lines.map((item) => `<span class="live-line">${esc(item.text)}</span>`).join('')
    : `<span class="live-line">${esc(jobText(s.task, s.job))}</span>`;
}
function livePreview(t, job) {
  return button(
    'go:' + memberChatRoute(t, job),
    previewLines(conversation(t, job)),
    'live-preview',
    '查看与' + people[job.agent][0] + '的对话',
  );
}
function liveActivity(t, job) {
  const activity = latestActivity(conversation(t, job));
  return activity ? `<small class="live-tool">${icon('FileText')}<span>${esc(activity)}</span></small>` : '';
}
function chatBubble(s, side, text) {
  if (!text) return '';
  const { agent } = s.job;
  const person = side === 'agent' ? face(agent, 24) : side === 'joi' ? face('joi', 24) : '';
  return `<div class="chat-turn chat-${side}">${person}<div class="chat-bubble">${esc(text)}</div></div>`;
}
function chatItem(s, item) {
  if (item.note) {
    const e = item.note;
    return (
      chatBubble(s, 'agent', e.question) +
      chatBubble(s, 'user', e.text) +
      (e.delivery ? `<small class="chat-delivery">${esc(deliveryText(e))}</small>` : '') +
      chatBubble(s, e.author === 'joi' ? 'joi' : 'agent', e.reply)
    );
  }
  return (
    (item.tool ? `<small class="chat-tool">${icon('FileText')}${esc(item.tool)}</small>` : '') +
    chatBubble(s, 'agent', item.text)
  );
}
function memberChat(t, job) {
  const s = (activeChat = conversation(t, job)),
    name = people[job.agent][0],
    state = jobState(t, job);
  const start = job.request;
  const history = s.items.map((item, i) => `<div data-turn="${i}">${chatItem(s, item)}</div>`).join('');
  const ending = job.done && job.surveyNotes ? surveyWork(s) : job.done
    ? chatBubble(s, 'agent', job.result) + (job.detail ? chatBubble(s, 'agent', job.detail) : '')
    : state !== 'running'
      ? chatBubble(s, 'agent', jobText(t, job))
      : '';
  const compose =
    state === 'running'
      ? `<div class="member-composer">
    <textarea class="chat-input" rows="1" placeholder="给${esc(name)}发消息…" aria-label="给${esc(name)}发消息">${esc(s.draft)}</textarea>
    ${ib('sendMember', 'ArrowUp', '发送给' + name, 'send')}</div>`
      : `<div class="chat-end">${job.done ? go(jobRoute(t, job), '查看结论', 'pill primary') + pill('address:' + job.agent, '@' + esc(name)) : go(taskRoute(t), '回到当前目标', 'pill')}</div>`;
  return `<section class="member-chat" aria-label="与${esc(name)}的对话">
    ${memberHeading(t, job)}
    <div class="chat-log" role="log" aria-label="成员对话">
      ${chatBubble(s, job.delegated || job.surveyNotes ? 'joi' : 'user', start)}
      <div class="chat-turns">${history}</div>${ending}
    </div>
    <button data-do="latest" class="latest-message pill" hidden>${icon('ArrowUp')}回到最新</button>
    ${compose}
  </section>`;
}
function sendMember() {
  const s = activeChat;
  const text = s?.draft.trim();
  if (!text) return $('.chat-input')?.focus();
  if (!availableModel()) return requestModel();
  if (selected !== s.task || s.task.state !== 'running' || s.job.done || !s.task.work.includes(s.job)) return;
  recordSupplement(s.task, text, s.job.agent);
  s.draft = '';
  s.top = null;
  touch(s.task.group);
  render(true);
  $('.chat-input')?.focus();
}
function goLatest() {
  const log = $('.chat-log');
  if (!log) return;
  activeChat.top = null;
  log.scrollTop = log.scrollHeight;
  $('.latest-message').hidden = true;
}
function refreshMemberChat() {
  const s = activeChat,
    log = $('.chat-log');
  if (!log || !s) return;
  const list = log.querySelector('.chat-turns');
  s.items.forEach((item, i) => {
    let node = list.children[i];
    if (!node) {
      node = document.createElement('div');
      node.dataset.turn = i;
      list.append(node);
      node.innerHTML = chatItem(s, item);
    } else if (item.note) {
      if (node.dataset.delivery !== item.note.delivery) {
        node.innerHTML = chatItem(s, item);
        node.dataset.delivery = item.note.delivery;
      }
    } else {
      const bubble = node.querySelector('.chat-bubble');
      if (bubble.textContent !== item.text) bubble.textContent = item.text;
    }
  });
  if (s.top === null) goLatest();
  else $('.latest-message').hidden = false;
}
function advanceOutput(s, now) {
  if (now < s.due) return;
  const [text, tool] = s.queue[0];
  if (!s.partial) {
    s.partial = { text: '', tool };
    s.items.push(s.partial);
  }
  const item = s.partial;
  const reduced = matchMedia('(prefers-reduced-motion:reduce)').matches;
  item.text = reduced ? text : text.slice(0, item.text.length + 3);
  const card = $(`#stream [data-job="${s.job.id}"]`),
    preview = card?.querySelector('.live-preview');
  if (preview) {
    if (item.text.length <= 3 || reduced) {
      preview.innerHTML = previewLines(s);
      if (!reduced)
        for (const line of preview.children)
          line.animate(
            [
              { transform: 'translateY(100%)', opacity: 0.3 },
              { transform: 'none', opacity: 1 },
            ],
            { duration: 260 },
          );
    } else preview.lastElementChild.textContent = item.text;
    const status = card.querySelector('.live-tool span');
    if (tool && status) status.textContent = tool;
  }
  if (s === activeChat) refreshMemberChat();
  if (item.text === text) {
    s.partial = null;
    s.queue.shift();
    s.due = now + 4400;
  } else s.due = now + 140;
}
function syncOutputs() {
  clearTimeout(outputTimer);
  const log = $('.chat-log');
  if (!log) activeChat = null;
  else {
    const s = activeChat;
    log.scrollTop = s.top ?? log.scrollHeight;
    const update = () => {
      s.top = log.scrollHeight - log.clientHeight - log.scrollTop < 2 ? null : log.scrollTop;
      $('.latest-message').hidden = s.top === null;
    };
    log.onscroll = update;
    update();
  }
  if (!selected || selected.state !== 'running' || document.hidden || offline) return;
  const sessions = selected.work
    .filter((w) => !w.preparing && !w.done)
    .map((w) => conversation(selected, w))
    .filter((s) => s.queue.length);
  function tick() {
    const now = performance.now();
    for (const s of sessions) if (s.queue.length) advanceOutput(s, now);
    const next = Math.min(...sessions.filter((s) => s.queue.length).map((s) => s.due));
    if (Number.isFinite(next)) outputTimer = setTimeout(tick, Math.max(1, next - now));
  }
  tick();
}
document.addEventListener('visibilitychange', syncOutputs);
