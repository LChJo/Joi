/* global activeChat, addressedWork, agentCard, answerJoi, askedForGroup, availableModel, bookExample,
   closeItemMenu, complete, completionMessage, connectionNote, createFromChat, createTask, createdLink,
   deskTabs, discussionSlot, displayTitles, drawerContent, editQuestion, enablePanels, enterHome,
   exchangeBubbles, firstHome, bindFlowBar, flowBar, flowHint, flowKey, flowRoute, focusQuestion, foldDiscussion,
   fullPage, goLatest, goalOverview, groupComposer, groupOpening, groupOption, hideGoals:writable, icons,
   itemAction, joiArt, joiQuestion, journey, journeyAction, locateQuestion, moreButton, offerDispatch,
   pendingHomeQuestion, people, questionDemo, questionRow, recordAnswer, recordSupplement, refineTitles,
   requestModel, resumeMessages, sceneDispatch, scenes, selectFlow, selected:writable, sendChoices, sendMember,
   showFoldSample, showItemMenu, showReportHistory, startJob, submitGroup, submitView, surveyAction,
   syncDiscussions, syncJourney, syncOutputs, taskCredit, taskFaces, taskRow, taskStatus,
   toggleDiscussion, validGroupEntry, weeklyExample, wideGoals, mailUI */
/* exported badge, cover, options */

'use strict';

// Local review data. IDs stay stable when names, team sizes or the selected view change.
const groups = {
  weekly: {
    name: '灵感周刊',
    members: ['lime', 'tangerine', 'rose'],
    scope: '编辑、插画与每周发布',
    time: '14:32',
  },
  research: { name: '读者研究', members: ['violet'], scope: '访谈、问卷与选题反馈', time: '14:20' },
  site: { name: '官网改版', members: ['mint', 'tangerine'], scope: '订阅页与移动端体验', time: '11:04' },
  insights: { name: '增长分析', members: ['blue', 'rose'], scope: '订阅和留存数据', time: '昨天' },
  trip: { name: '周末出行', members: ['route', 'budget'], scope: '短途旅行计划与备忘', time: '周一' },
  book: { name: '读书会', members: ['blue', 'violet', 'lime'], scope: '共读笔记与讨论', time: '周日' },
};
const tasks = {};
const timeline = { joi: [] };
const drafts = {};
const states = {
  running: '进行中',
  wait: '等你回答',
  done: '已完成',
  stopped: '已停止',
  failed: '需要处理',
  idle: '准备就绪',
  preparing: '准备中',
};
const nextId = (() => {
  let n = 0;
  return () => 'item' + ++n;
})();
const keys = Object.keys;
const $ = (s) => document.querySelector(s);
const esc = (value) =>
  String(value ?? '').replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
  );
const icon = (name) => icons[name] || '';
function button(action, content, cls = '', title = '') {
  return `<button type="button" class="${cls}" data-do="${esc(action)}"${title ? ` aria-label="${esc(title)}" title="${esc(title)}"` : ''}>${content}</button>`;
}
const ib = (action, i, title, cls = '') => button(action, icon(i), 'icon ' + cls, title);
const go = (path, label, cls = '') => button('go:' + path, label, cls);
const row = (path, label, sub = '', leading = '', end = icon('CaretRight')) =>
  go(path, `${leading}<span class="grow"><strong>${label}</strong><small>${sub}</small></span>${end}`, 'row');
const blank = (title, body = '', extra = '') =>
  `<div class="blank"><strong>${title}</strong><p>${body}</p>${extra}</div>`;
const pill = (a, text) => button(a, text, 'pill');
const primary = (a, text) => button(a, text, 'pill primary');
const msg = (where, ...items) => (timeline[where] ??= []).push(...items);
const mine = (text) => ({ by: 'me', text });
function seed() {
  createTask(
    'issue',
    'weekly',
    'lime',
    '第 06 期 · 让灵感落地',
    'done',
    '采访了 4 位独立创作者，整理出 3 种管理灵感的方法。',
    { file: '灵感周刊 06.pdf', archive: true },
  );
  createTask(
    'mobile',
    'site',
    'mint',
    '检查移动端订阅页',
    'wait',
    '小屏上订阅按钮会挡住正文。底部按钮应该怎么放？',
    { choices: ['跟随正文', '固定在底部'] },
  );
  createTask('chart', 'insights', 'blue', '本周订阅变化', 'done', '新增订阅 86 人，主要来自读者转发。', {
    file: '订阅趋势.csv',
  });
  createTask('ride', 'trip', 'route', '周六骑行路线', 'done', '沿河往返 16 公里，已标出两处休息点。', {
    file: '骑行路线.md',
  });
  bookExample();
  weeklyExample();
  msg('joi', { event: '今天&emsp;14:20' }, mine('上次投票，大家最想看什么？'));
  createTask(
    'survey',
    'research',
    'violet',
    '读者选题投票',
    'done',
    '近六成读者想看 AI 协作。建议下期从三人接力写稿的故事讲起。',
    {
      objective: '根据读者投票确定下期周刊选题。',
      evidence: '76 票占总票数的 59.4%。从三人接力写稿讲起，读者能看到 AI 如何参与起草、查证和校对。',
      file: '选题投票.csv',
      body: '128 位读者参与了投票，其中 76 位选择了「AI 协作」，占 59.4%。这个选题获得了过半支持。\n\n建议下期聚焦一次真实的三人接力写稿经历，从谁起草、谁补充资料到谁做最后校对，讲清楚 AI 在每一步帮上了什么忙。',
      fileBody: '选题，票数，占比\nAI 协作，76，59.4%\n其他选题合计，52，40.6%\n合计，128，100%',
      work: [
        {
          agent: 'violet',
          title: '读者选题投票',
          surveyNotes: true,
          request: '请核对投票结果，整理读者的选题建议。',
          result: '128 位读者参与，76 位想了解 AI 协作。',
          detail: 'AI 协作占 59.4%，其余选题共 52 票，占 40.6%。这次投票能反映参与读者的偏好，未覆盖所有订阅者。',
        },
      ],
    },
  );
  msg('joi', mine('这期写 AI 协作。用三份访谈写稿，配好封面，周五发布。'), {
    by: 'joi',
    text: '交给「灵感周刊」了。小墨和小绘同时准备正文和封面，小播负责排期。',
    receipt: ['story'],
  });
}
seed();
let page,
  groupId,
  panel,
  target,
  context,
  route,
  lastChat = 'joi',
  filter = '',
  drawerOpen = false,
  offline = false;
let timer;
const orders = keys(groups);
const draft = () => (drafts[context] ??= { text: '', files: [], skills: [], model: '跟随群设置', agents: true });
const list = (id) =>
  Object.values(tasks).filter((t) => !t.mail?.hidden && !t.archive && !groups[t.group].archive && (!id || t.group === id));
const running = (id) => list(id).filter((t) => t.state === 'running');
const waiting = (id) => list(id).filter((t) => ['wait', 'failed'].includes(t.state));
const groupRoute = (g, tail = '') => 'group/' + g + (tail ? '/' + tail : '');
const taskRoute = (t) => groupRoute(t.group, 'task/' + t.id);
const memberRoute = (g, id) => groupRoute(g, 'member/' + id);
const current = () => (selected ? flowRoute(selected) : groupId ? groupRoute(groupId) : 'joi');
function face(id, size = 36, state = 'idle') {
  if (id === 'joi') return joiArt(size, state);
  const p = people[id];
  if (!p) return icon('UsersThree');
  return `<span class="face ${p[4] || id} ${state}" style="--size:${size}px" aria-hidden="true"><i class="shape"></i><i class="eyes"></i><i class="prop"></i></span>`;
}
function cluster(g, size = 42, working = false) {
  const members = groups[g].members.slice(0, 3);
  return `<span class="cluster count${members.length}"${working ? ' data-working="true"' : ''} style="--side:${size}px" aria-hidden="true">${members.length ? members.map((id) => face(id, Math.round(size * (members.length === 1 ? 0.8 : members.length === 2 ? 0.66 : 0.57)))).join('') : icon('UsersThree')}${members.length === 1 ? `<i>${icon('UsersThree')}</i>` : ''}</span>`;
}
function badge(s) {
  const i = {
    preparing: 'ClockCounterClockwise',
    done: 'CheckCircle',
    running: 'CircleNotch',
    stopped: 'StopCircle',
    wait: 'Question',
    failed: 'WarningCircle',
  }[s];
  return `<span class="status ${s}">${icon(i)}${states[s]}</span>`;
}
const demoVersion = '0.2.0';
const preferencesIcon = `<svg viewBox="0 0 24 24" width="1em" height="1em" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
  <path d="M9.9 3.3a2.35 2.35 0 0 1 4.2 0l.45.91a2.5 2.5 0 0 0 2.61 1.34l1.08-.15a2.35 2.35 0 0 1 2.38 3.41l-.52 1a2.5 2.5 0 0 0 .32 2.91l.72.85a2.35 2.35 0 0 1-1.35 3.83l-1.12.2a2.5 2.5 0 0 0-2.01 2.02l-.2.86a2.35 2.35 0 0 1-3.42 1.38l-.2-.11a2.5 2.5 0 0 0-2.35 0l-.2.11a2.35 2.35 0 0 1-3.42-1.38l-.2-.86a2.5 2.5 0 0 0-2.01-2.02l-1.12-.2a2.35 2.35 0 0 1-1.35-3.83l.72-.85a2.5 2.5 0 0 0 .32-2.91l-.52-1a2.35 2.35 0 0 1 2.38-3.41l1.08.15a2.5 2.5 0 0 0 2.61-1.34Z"/>
  <circle cx="12" cy="12" r="3.2"/></svg>`;
function globalTools() {
  return `<div class="rail-foot">${button('menu', icon('SquaresFour') + '全部功能', 'feature-menu')}
    <span class="spacer"></span>${go('settings/version', 'v' + demoVersion, 'app-version')}</div>`;
}
function primaryTool() {
  return (
    !panel || ['goal', 'task', 'layer', 'tasks', 'info'].includes(panel) || deskTabs.some(([key]) => key === panel)
  );
}
function groupTools(open) {
  const section =
    panel === 'tasks'
      ? 'tasks'
      : deskTabs.some(([key]) => key === panel)
        ? 'files'
        : ['member', 'info', 'context', 'evolution'].includes(panel)
          ? 'info'
          : 'goal';
  const items = [
    ['goal', 'Sidebar', '目标', '当前目标'],
    ['tasks', 'Stack', '全部任务', '全部任务'],
    ['files', 'FolderOpen', '工作区', '群工作区'],
    ['info', 'UsersThree', '群资料', '群资料'],
  ];
  return `<nav class="group-tools" aria-label="群工具">${items
    .map(([id, i, label, title]) => {
      const collapse = open && section === id && primaryTool();
      const action = collapse
        ? 'collapseTools'
        : id === 'goal' && selected
          ? 'toggleGoal'
          : 'go:' + groupRoute(groupId, id);
      return `<button data-do="${action}" title="${collapse ? '收起' : ''}${title}" aria-label="${title}" aria-pressed="${open && section === id}">${icon(i)}<span>${label}</span></button>`;
    })
    .join('')}</nav>`;
}
let activityCollapsed = false;
function activityPanel() {
  const section = (label, items) => (items.length ? `<h3>${label}</h3>${items.map(taskRow).join('')}` : '');
  const home = pendingHomeQuestion(),
    pending = waiting(),
    pendingCount = pending.length + Number(!!home),
    active = running();
  const completed = timeline.joi.flatMap((message) => {
    const t = tasks[message.report];
    return t?.state === 'done' && !t.mail?.hidden && !t.archive && !groups[t.group].archive && message.version === t.history.length
      ? [t]
      : [];
  });
  const sections =
    (pendingCount
      ? `<h3>等你处理 · ${pendingCount}</h3>${home ? questionRow(home) : ''}${pending.map((t) => (t.state === 'wait' && t.question ? questionRow(t.question, t) : taskRow(t))).join('')}`
      : '') +
    section('进行中 · ' + active.length, active) +
    section('最近完成', completed.reverse());
  return `<div class="line drawer-head activity-heading"><h2 class="grow">
    <button data-do="collapseActivity" aria-expanded="true" aria-controls="activity-items" title="收起全部动态">全部动态 ${icon('CaretDown')}</button>
    </h2></div>
    <div id="activity-items" class="drawer-body">${sections || blank('还没有新动态', '群里有新进展时，会显示在这里。')}</div>`;
}
function sidebar() {
  return `<aside id="rail" aria-label="聊天"><div class="rail-head">
    <button type="button" data-do="chatJoi" class="pinned" aria-label="和 Joi 聊聊" ${page === 'joi' ? 'aria-current="page"' : ''}>
      ${face('joi', 60)}<span class="grow"><b>Joi</b><small>和我聊聊 ${icon('ArrowRight')}</small></span>
      <span class="chat-mark">${icon('ChatsCircle')}</span></button>
    <div class="search">${icon('MagnifyingGlass')}<input type="search" id="search" placeholder="搜索群聊" aria-label="搜索群聊" value="${esc(filter)}"></div>
    <div class="line label"><span>群聊</span>${button('newGroup', icon('Plus') + '新建群聊', 'start-chat', '新建群聊')}</div></div>
    <nav id="groups">${groupRows()}</nav>${globalTools()}</aside>`;
}
function groupRows() {
  return (
    orders
      .filter((id) => !groups[id].archive && groups[id].name.toLowerCase().includes(filter.toLowerCase()))
      .map((id) => {
        const g = groups[id],
          items = list(id),
          w = waiting(id),
          r = running(id),
          last = items.find((item) => item.id === g.selected) || items.at(-1);
        const owner = last?.title || '';
        const sub =
          w.length && r.length
            ? `<em>${w.length} 项等你</em> · <em class="live">${r.length} 项进行中</em>`
            : w.length
              ? `<em>${w.length} 项等你</em> · ${esc(w[0].title)}`
              : r.length
                ? `<em class="live">${r.length} 项进行中</em> · ${esc((r.find((item) => item.id === g.selected) || r[0]).title)}`
                : last
                  ? esc(
                      owner +
                        ' · ' +
                        (last.state === 'done' ? last.summary : last.title + ' · ' + states[last.state]),
                    )
                  : g.created
                    ? esc(g.scope || '群聊已创建')
                    : '还没有消息';
        return `<div class="group-item">${go(
          groupRoute(id),
          `${cluster(id, 42, r.length > 0)}<span class="grow"><span class="line"><strong>${esc(g.name)}</strong><time>${g.time}</time></span><small>${sub}</small></span>`,
          'group ' + (id === groupId ? 'selected' : ''),
        )}${mailUI.shortcut(id)}${moreButton('group', id)}</div>`;
      })
      .join('') ||
    (filter
      ? blank('没有找到群聊', '可以直接找 Joi 聊。', pill('clearFilter', '清空搜索'))
      : '<p class="rail-hint">把事情交给 Joi 后，相关群聊会出现在这里。</p>')
  );
}
function header(open) {
  if (page === 'new')
    return `<header>${ib('rail', 'List', '聊天列表', 'mobile')}<b>新建群聊</b><span class="spacer"></span>${button('cancelGroup', '取消', 'link')}</header>`;
  const g = groups[groupId],
    count = waiting().length + Number(!!pendingHomeQuestion());
  const title = g
    ? `<div class="room-title">${button(
        'go:' + groupRoute(groupId, 'info'),
        `${cluster(groupId, 32)}<b>${esc(g.name)}</b><small>${g.members.length} 位伙伴</small>${icon('CaretDown')}`,
        'room-link',
        g.name + ' · 群资料',
      )}${moreButton('group', groupId)}</div>`
    : '<b>Joi</b>';
  const tools = g && !open ? groupTools(false) : '';
  const showingActivity = page === 'joi' && open && panel !== 'report';
  const shortcut =
    showingActivity && !count
      ? ''
      : button(
          'showActivity',
          icon('Tray') +
            (showingActivity ? '' : '全部动态') +
            (count ? `<span>${count} 项等你</span>` : '') +
            (showingActivity ? '' : icon('CaretDown')),
          'inbox ' + (count ? 'attention' : 'activity-empty'),
          showingActivity ? '定位待处理任务' : '展开全部动态',
        );
  return `<header>${ib('rail', 'List', '聊天列表', 'mobile')}${title}
    <span class="spacer"></span>
    ${!g ? shortcut : ''}
    ${tools}${mailUI.entry(groupId || 'joi')}</header>${g && selected ? flowBar(selected) : ''}`;
}
function cover(size = '') {
  return `<span role="img" aria-label="灵感周刊第 07 期，协作的乐趣" class="cover ${size}"><span>灵感周刊&emsp;/&emsp;07</span><b>协作的乐趣</b><i>${face('lime', 52)}${face('tangerine', 56)}${face('blue', 55)}</i></span>`;
}
function fromAgent(id, content, state = 'idle', role = '') {
  if (id === 'joi') {
    const home = page === 'joi';
    const avatar = face('joi', 28, state === 'done' ? 'ready' : state);
    const label = role ? `<small>${esc(role)}</small>` : '';
    const signed = home ? `${avatar}<b>Joi</b>${label}` : `${label}<b>Joi</b>${avatar}`;
    return `<div class="incoming joi-turn ${home ? 'home-turn' : 'group-turn'}">
    <div class="stack">${button('chatJoi', signed, 'byline joi-signature', role ? 'Joi · ' + role + '，和 Joi 聊聊' : '和 Joi 聊聊')}${content}</div>
    </div>`;
  }
  const p = people[id],
    path = memberRoute(groupId, id);
  return `<div class="incoming">${button('go:' + path, face(id, 34, state), 'author', '查看 ' + p[0])}<div class="stack">
    ${go(path, `<b>${esc(p[0])}</b><small>${esc(role || p[1])}</small>`, 'byline')}
    ${content}</div></div>`;
}
function decisionNote(note) {
  if (!note) return '';
  return `<details class="joi-decision"><summary>${esc(note.label)}${icon('CaretDown')}</summary><p>${esc(note.text)}</p></details>`;
}
function receiptHead(t) {
  const group = groups[t.group];
  const destination = group.archive ? 'archive/groups' : t.archive ? 'archive' : flowRoute(t);
  const label = group.archive || t.archive ? '查看归档' : '进入群聊';
  return go(
    destination,
    cluster(t.group, 32) +
      `<strong>${esc(group.name)}</strong><span class="spacer"></span>${label} ${icon('ArrowUpRight')}`,
    'receipt-head',
  );
}
function receipt(ids) {
  const t = tasks[ids[0]],
    g = groups[t.group];
  if (g.archive) return row('archive/groups', esc(g.name), '群聊已归档', cluster(t.group, 30));
  return `<div class="receipt">${receiptHead(t)}
    ${ids
      .map((id) => {
        const item = tasks[id];
        return button(
          item.archive ? 'go:archive' : 'go:' + flowRoute(item),
          `${taskFaces(item, 23)}<span>${esc(taskCredit(item))}&emsp;${esc(item.title)}</span><span class="spacer"></span>${item.archive ? '已归档' : taskStatus(item)}`,
          'receipt-row',
        );
      })
      .join('')}</div>`;
}
function message(m) {
  if (m.outgoingMail) return mailUI.mini(m.outgoingMail);
  if (m.question) return joiQuestion(m.question);
  if (m.exchange) return exchangeBubbles(m.exchange);
  if (m.created) return createdLink(m.created);
  if (m.report) return completionMessage(tasks[m.report], m.version);
  if (m.task) return agentCard(tasks[m.task], m.job);
  if (m.event) return `<div class="event">${esc(m.event)}</div>`;
  if (m.by === 'me' && !/[^\s\p{Default_Ignorable_Code_Point}]/u.test(m.text || '')) return '';
  if (m.by === 'me')
    return `<div class="mine"><div class="bubble">${m.ref ? `<small>${esc(m.ref)}</small>` : ''}${esc(m.text)}</div></div>`;
  const why = m.receipt?.length === 1 && tasks[m.receipt[0]].arrangement;
  const decision = m.decision || (why ? { label: '分工依据', text: why } : null);
  return fromAgent(
    m.by,
    `<div class="bubble">${esc(m.text)}${decisionNote(decision)}</div>${m.receipt ? receipt(m.receipt) : ''}${m.choice ? offerDispatch(m.choice) : ''}`,
    'idle',
    m.role,
  );
}
function stream() {
  if (page === 'new') return groupComposer();
  const items = (timeline[context] || []).map(message).join('');
  const g = groups[groupId];
  if (!items && g?.created) return groupOpening(groupId) + composer();
  if (!items && !g) return '<section id="stream" class="greeting">' + firstHome() + '</section>' + composer();
  const notes = selected
    ? `<div class="flow-notes" data-anchor="goal">${discussionSlot(selected, 'goal')}</div>`
    : '';
  return `<section id="stream" aria-label="消息"><div class="thread">${
    items
      ? `<div class="stamp">${selected?.mail ? mailUI.time(selected.mail.sources[0]) : journey.fresh || selected?.id.startsWith('item') ? '刚刚' : page === 'joi' ? '更早' : '今天&emsp;14:20'}</div>${items}`
      : blank(
          g ? '在这里开始聊吧' : '你好，我是 Joi',
          g ? '在群里直接说需求，也可以 @ 指定成员。' : '有问题就问我，需要协作时我来联系群里。',
          g ? pill('invite:' + groupId, '邀请伙伴') : pill('sample', '试试分发给群聊'),
        )
  }
    ${notes}</div></section>${selected?.mail ? mailUI.taskBar(selected) : ''}${composer()}`;
}
function mentionTag(t, d) {
  const name = people[d.at][0];
  const job = t && addressedWork(t, d.at);
  const target =
    !t || d.newTask
      ? '新任务'
      : t.state === 'done' || (t.state === 'running' && job?.done)
        ? '开启新一轮'
        : t.state === 'running' && job && !job.preparing
          ? '补充当前工作'
          : '留言';
  return (
    button('unmention', face(d.at, 20) + '@' + esc(name) + icon('X'), 'pill mention-tag', '取消提及' + name) +
    `<small>${target}</small>`
  );
}
function composer() {
  const d = draft(),
    g = groups[groupId];
  const mode = d.to ? '指定群聊' : d.direct ? '只和 Joi 聊' : 'Joi 自动判断';
  const hint = d.mailTo ? '写给「' + (groups[d.mailTo]?.name || '其他群聊') + '」的邮件…' : g ? flowHint(selected, d, g) : '和 Joi 聊聊，或交给她安排…';
  return `<footer>${connectionNote()}<div class="composer${g && d.newTask ? ' new-mode' : ''}">
    ${g && d.newTask ? `<div class="send-intent">${icon('ArrowsSplit')} 发送后新开对话，当前任务保持不变</div>` : ''}
    ${d.to || d.at || d.mailTo || d.files.length ? `<div class="attachments">${d.to ? pill('unroute', esc(groups[d.to].name) + icon('X')) : ''}${d.at ? mentionTag(selected, d) : ''}${d.mailTo ? mailUI.tag(d.mailTo, selected) : ''}${d.files.map((f, i) => pill('unfile:' + i, esc(f) + icon('X'))).join('')}</div>` : ''}
    <textarea aria-label="输入消息" id="text" rows="1" placeholder="${esc(hint)}">${esc(d.text)}</textarea>
    <div class="line controls">${ib('attach', 'Paperclip', '添加附件')}<input type="file" hidden multiple id="file">
      ${g ? ib('mention', 'At', '提及伙伴或其他群聊') + ib('options', 'SlidersHorizontal', '本群对话设置') : ''}
      ${d.mailTo ? '' : g ? sendChoices(selected, d) : button('route', icon('UsersThree') + mode + icon('CaretDown'), 'mode')}
      <span class="spacer"></span>${g && selected?.state === 'running' && !d.mailTo && !d.newTask ? ib('stop:' + selected.id, 'StopCircle', '停止此任务') : ''}${ib('send', d.mailTo ? 'PaperPlaneTilt' : 'ArrowUp', d.mailTo ? '发送群邮件' : '发送消息', 'send')}</div>
    </div></footer>`;
}

const proposals = {};
function deliver(text, g, viaJoi, at, files = []) {
  const team = groups[g],
    owner = at || team.members[0] || 'lime';
  if (!team.members.length) team.members.push(owner);
  const id = nextId();
  const content =
    (at ? '@' + people[at][0] + '&emsp;' : '') + text + (files.length ? '\n附件 · ' + files.join('、') : '');
  const job = {
    agent: owner,
    title: viaJoi ? '整理需求' : '处理本次需求',
    progress: '正在参考群里的资料整理回复。',
  };
  const title = displayTitles(text, team.scene).task;
  createTask(id, g, owner, title, 'running', job.progress, {
    request: content,
    fromJoi: viaJoi,
    files,
    work: [job],
  });
  refineTitles({ task: tasks[id], brief: text });
  if (viaJoi)
    msg('joi', {
      by: 'joi',
      text: '已经交给「' + team.name + '」的' + people[owner][0] + '。你可以留在这里，或去群里接着聊。',
      receipt: [id],
    });
  touch(g);
  return tasks[id];
}
function touch(g) {
  const i = orders.indexOf(g);
  if (i !== -1) orders.splice(i, 1);
  orders.unshift(g);
  groups[g].time = '刚刚';
}
function send() {
  const d = draft(),
    text = d.text.trim();
  if (page === 'new') return submitGroup(d, availableModel() ? text : d.localName.trim());
  if (!text) {
    $('#text').focus();
    return toast('先写下这次的需求');
  }
  if (groupId && d.mailTo) {
    if (!mailUI.request(groupId, selected, d, text)) return;
    drafts[context] = { ...d, text: '', files: [], mailTo: null, newTask: false };
    touch(groupId);
    render(true);
    return focusText();
  }
  if (!d.at && !d.to && !d.files.length && askedForGroup(text)) return createFromChat(d, text);
  if (!availableModel()) return requestModel();
  if (groupId) {
    if (selected && !d.newTask) {
      const note = text + (d.files.length ? '\n附件 · ' + d.files.join('、') : '');
      recordSupplement(selected, note, d.at);
      touch(groupId);
    } else {
      const created = deliver(text, groupId, false, d.at, d.files);
      drafts[context] = { ...d, text: '', files: [], at: null, newTask: false };
      drafts[flowKey(created)] = { ...drafts[context], files: [] };
      groups[groupId].selected = created.id;
      journey.focus = true;
      return navigate(flowRoute(created));
    }
  } else {
    msg('joi', mine(text + (d.files.length ? '\n附件 · ' + d.files.join('、') : '')));
    const named = orders.find((id) => !groups[id].archive && text.includes(groups[id].name));
    const picked = keys(scenes).find((k) => text === scenes[k].example);
    const existing = orders.find(
      (id) => !groups[id].archive && groups[id].scene && scenes[groups[id].scene].matches.test(text),
    );
    const matched = [
      ['周刊|封面|稿件', 'weekly'],
      ['调研|访谈|问卷', 'research'],
      ['官网|网页|订阅页', 'site'],
      ['增长|分析', 'insights'],
      ['旅行|出行', 'trip'],
      ['读书', 'book'],
    ].find(([regex, id]) => new RegExp(regex).test(text) && groups[id] && !groups[id].archive);
    const g = d.to || named || existing || matched?.[1];
    const scenario = picked || keys(scenes).find((k) => scenes[k].matches.test(text));
    if (d.to && groups[d.to].archive) return showArchivedDraft();
    const request =
      !d.direct &&
      !/你能.*(什么|啥)/.test(text) &&
      /帮我|请你|交给|分发|安排|做一|写一|发到|整理|派给|设计一|生成|制作|起草|准备一/.test(text);
    if (!d.direct && !d.to && scenario && request && (picked || (!named && (!g || groups[g].scene === scenario))))
      sceneDispatch(scenario, text, d.files);
    else if (d.to || (g && request)) deliver(text, g, true, null, d.files);
    else if (!g && request) {
      const id = nextId();
      proposals[id] = { text, files: d.files };
      msg('joi', { by: 'joi', text: '这件事交给哪个群比较合适？', choice: id });
    } else
      msg('joi', {
        by: 'joi',
        text: /你能.*(什么|啥)/.test(text)
          ? '可以一起理思路、改文案，也能把事情交给群里的伙伴。比如开完会，把笔记发来，小记整理结论，小办跟进待办。'
          : /你好|嗨|在吗/.test(text)
            ? '我在，今天想聊点什么？'
            : !journey.fresh && /周刊|选题|投票/.test(text)
              ? '上次最受欢迎的选题是 AI 协作，得到了 76 票。'
              : '我在。想先聊聊思路，还是让我请群里的伙伴一起做？',
      });
  }
  drafts[context] = { ...d, text: '', files: [], at: null, to: null, newTask: false, direct: false };
  render(true);
  focusText();
}
function showArchivedDraft() {
  timeline.joi.pop();
  draft().to = null;
  render();
  toast('原群已归档，草稿已保留，请重新选择。');
}
function pickGroup(id, proposal) {
  if (proposal) {
    const p = proposals[proposal];
    if (!p) return;
    if (!availableModel()) return requestModel();
    timeline.joi = timeline.joi.filter((m) => m.choice !== proposal);
    deliver(p.text, id, true, null, p.files);
    delete proposals[proposal];
    closeModal();
    render(true);
    return;
  }
  draft().to = id;
  draft().direct = false;
  editDraft();
}
function chooseGroup(proposal = '') {
  modal(
    '分发到群聊',
    `<p>${proposal ? '选好群后，Joi 会接着处理这条需求。' : '选定后，下条消息交给这个群。也可以直接和 Joi 聊。'}</p>
    <input id="pickerSearch" type="search" placeholder="搜索已有群聊" aria-label="搜索已有群聊">
    <div id="pickerList">${orders
      .filter((g) => !groups[g].archive)
      .map((g) => button('pick:' + g + ':' + proposal, cluster(g, 32) + esc(groups[g].name), 'row'))
      .join('')}</div>
    ${!proposal ? button('examples', icon('UsersThree') + '从预装场景试试', 'row') : ''}
    <div class="actions">${pill(proposal ? 'newFor:' + proposal : 'newTarget', icon('Plus') + '新建群聊') + (proposal ? pill('dismiss:' + proposal, '只和 Joi 聊') : pill('direct', '只和 Joi 聊') + pill('unroute', 'Joi 自动判断'))}</div>`,
  );
}
function options(pairs, selected) {
  return pairs
    .map(
      ([value, label]) =>
        `<option value="${esc(value)}" ${value === selected ? 'selected' : ''}>${esc(label)}</option>`,
    )
    .join('');
}
function menu() {
  const links = [
    ['agents', 'UsersThree', '查看伙伴'],
    ['models', 'Plugs', '模型连接'],
    ['routines', 'ClockClockwise', '定时任务'],
    ['stats', 'ChartBar', '用量统计'],
    ['archive', 'Archive', '归档'],
    ['settings', 'GearSix', '设置'],
  ];
  modal(
    '全部功能',
    links.map(([p, i, s]) => row(p, s, '', p === 'settings' ? preferencesIcon : icon(i))).join('') +
      row('guide', '原型导览', '页面索引与模拟状态', icon('Compass')),
  );
}
function toast(message) {
  const el = $('#notice');
  el.textContent = message;
  el.className = 'show';
  clearTimeout(timer);
  timer = setTimeout(() => (el.className = ''), 2800);
}
function modal(title, html) {
  const dlg = $('#dialog');
  dlg.classList.toggle('expanded', html.includes('cover big'));
  dlg.innerHTML = `<div class="line modal-title"><h2>${esc(title)}</h2>${ib('close', 'X', '关闭弹窗')}</div>${html}`;
  if (!dlg.open) dlg.showModal();
  syncDiscussions();
}
function closeModal() {
  if ($('#dialog').open) $('#dialog').close();
}
function focusText() {
  const el = $('#text');
  if (el) {
    el.focus();
    el.setSelectionRange(el.value.length, el.value.length);
  }
}
function editDraft() {
  closeModal();
  if (panel) {
    navigate(current());
    requestAnimationFrame(focusText);
  } else {
    render();
    focusText();
  }
}
function navigate(path) {
  closeModal();
  drawerOpen = false;
  if (
    path.startsWith('group/') &&
    filter &&
    !groups[path.split('/')[1]]?.name.toLowerCase().includes(filter.toLowerCase())
  )
    filter = '';
  if (location.hash.slice(1) === path) render();
  else location.hash = path;
}
function resizeInput() {
  const el = $('#text');
  if (!el) return;
  el.style.height = 'auto';
  el.style.height = Math.min(136, el.scrollHeight) + 'px';
}
const positions = {};
function setOverlay() {
  const compact = matchMedia('(max-width:1170px)').matches;
  const overlay = compact && !!$('#drawer');
  const rail = $('#rail'),
    main = $('#shell main');
  if (!main) return;
  main.inert = overlay || (drawerOpen && matchMedia('(max-width:810px)').matches);
  rail.inert = overlay;
}
window.addEventListener('resize', setOverlay);
function render(end = false, baseRoute) {
  mailUI.sync();
  const destination = baseRoute || location.hash.slice(1) || 'joi';
  if (/^mail\/[a-z0-9/]+$/i.test(destination)) {
    const parts = destination.split('/');
    if (!$('#shell') || page === 'new') {
      const owner = parts[1];
      render(false, Object.hasOwn(groups, owner) && !groups[owner].archive ? groupRoute(owner) : 'joi');
    }
    closeItemMenu();
    return mailUI.show(parts, route);
  }
  const mailFocus = mailUI.dismiss();
  const streamEl = $('#stream'),
    old = context,
    activityScroll = $('#activity-items')?.scrollTop || 0,
    railScroll = $('#groups')?.scrollTop || 0;
  if (streamEl)
    positions[old] =
      streamEl.scrollHeight - streamEl.clientHeight - streamEl.scrollTop < 2 ? null : streamEl.scrollTop;
  route = destination;
  if (route === 'joi/activity') activityCollapsed = false;
  if (route === 'layers') route = 'group/book';
  if (route === 'welcome') {
    journey.returnTo = '';
    enterHome(true);
    return;
  }
  if (route === 'fold' && tasks.mobile && !groups.site.archive) {
    showFoldSample(tasks.mobile);
    route = 'group/site';
  }
  if (route === 'ask-home' || route === 'ask-group') route = questionDemo(route);
  if (route === 'parallel') route = 'group/weekly/flow/story';
  if (route === 'reports' && tasks.survey) {
    showReportHistory(tasks.survey);
    route = flowRoute(tasks.survey);
  }
  const parts = route.split('/');
  if (!/^[a-zA-Z0-9/]+$/.test(route)) return navigate('joi');
  [page, groupId, panel, target] = parts;
  if (page === 'group' && !Object.hasOwn(groups, groupId)) return navigate('joi');
  if (page === 'group' && groups[groupId].archive) return navigate('archive/groups');
  if (page === 'group' && ['task', 'report', 'work', 'chat', 'flow', 'layer'].includes(panel)) {
    if (tasks[target]?.group !== groupId) return navigate(groupRoute(groupId));
    if (tasks[target].mail?.hidden) return navigate(groupRoute(groupId));
    if (tasks[target].archive) return navigate('archive');
  }
  if (page === 'joi' && groupId === 'report' && (!Object.hasOwn(tasks, panel) || tasks[panel].mail?.hidden)) return navigate('joi');
  if (page !== 'group') {
    groupId = null;
    panel = parts[1];
    target = parts[2];
  }
  selected = groupId ? selectFlow(groupId, panel, target) : null;
  if (panel === 'flow') panel = null;
  const creating = page === 'new';
  if (creating && !validGroupEntry()) return navigate('joi');
  const chat = creating || page === 'joi' || page === 'group';
  context = creating ? route : chat ? (selected ? flowKey(selected) : groupId || 'joi') : null;
  if (chat && !creating) lastChat = current();
  if (creating && context !== old) journey.focus = true;
  let body;
  if (chat) {
    const activity =
      page === 'joi' && (panel === 'activity' || (!panel && wideGoals.matches && !activityCollapsed));
    const details = activity
      ? activityPanel()
      : panel
        ? drawerContent()
        : selected && wideGoals.matches && !hideGoals
          ? goalOverview(selected)
          : '';
    body = `<div id="shell" class="${drawerOpen ? 'show-rail' : ''}">${sidebar()}
      ${drawerOpen ? button('rail', '', 'shade', '收起聊天列表') : ''}
      <main>${header(!!details)}${offline ? `<div class="notice">状态更新已断开，显示上次的记录。${pill('reconnect', '重新连接')}</div>` : ''}${stream()}</main>
      ${details ? `${button('go:' + current(), '', 'backdrop', '返回当前聊天')}<aside id="drawer" aria-label="${activity ? '全部动态' : '详情'}">${groupId ? groupTools(true) : ''}${details}</aside>` : ''}</div>`;
  } else body = fullPage();
  closeItemMenu();
  $('#app').innerHTML = body;
  enablePanels();
  mailUI.clocks();
  syncJourney();
  document.title =
    (creating ? '新建群聊' : groupId ? groups[groupId].name : $('#app h1')?.textContent || '个人助理') +
    ' · Joi 原型';
  if (chat) {
    setOverlay();
    $('#groups').scrollTop = railScroll;
    if ($('#activity-items')) $('#activity-items').scrollTop = activityScroll;
    resizeInput();
    bindFlowBar();
    for (const tabs of document.querySelectorAll('.flow-tabs, .report-versions')) {
      tabs.querySelector('[aria-current], [aria-pressed="true"]')?.scrollIntoView({ inline: 'nearest', block: 'nearest' });
      tabs.onwheel = (event) => {
        if (event.ctrlKey || event.shiftKey || event.deltaX || tabs.scrollWidth <= tabs.clientWidth) return;
        tabs.scrollLeft += event.deltaY;
        event.preventDefault();
      };
    }
    if (!creating) {
      const stream = $('#stream');
      stream.scrollTop = end ? stream.scrollHeight : (positions[context] ?? stream.scrollHeight);
    }
    if (old !== context) $('#groups .selected')?.scrollIntoView({ block: 'nearest' });
  }
  syncDiscussions();
  syncOutputs();
  focusQuestion();
  if (mailFocus) Array.from(document.querySelectorAll('#shell [data-do]'))
    .find(el => el.dataset.do === mailFocus)?.focus({ preventScroll: true });
}
wideGoals.addEventListener('change', () => {
  if ((selected || page === 'joi') && !panel) render();
});
function action(command) {
  const [a, b, c] = command.split(':'),
    d = context ? draft() : {},
    t = tasks[b];
  switch (a) {
    case 'mail':
      return mailUI.act(b, c);
    case 'notesLeft':
    case 'notesRight':
    case 'notesSwitch':
    case 'notesOriginal':
    case 'notesExpand':
      return surveyAction(a, b);
    case 'locateQuestion':
      return locateQuestion(b);
    case 'joiOption':
      return editQuestion(b);
    case 'replyJoi':
      return answerJoi(b, c);
    case 'edit':
    case 'scheduleItem':
    case 'archiveItem':
    case 'deleteItem':
    case 'removeItem':
      return itemAction(a, b, c);
    case 'go':
      return navigate(b);
    case 'close':
      return closeModal();
    case 'collapseActivity':
      activityCollapsed = true;
      return navigate('joi');
    case 'showActivity':
      if (!$('#activity-items')) {
        activityCollapsed = false;
        return navigate(wideGoals.matches ? 'joi' : 'joi/activity');
      }
      $('#activity-items').scrollTop = 0;
      $('#activity-items .row')?.focus({ preventScroll: true });
      return;
    case 'menu':
      return menu();
    case 'rail':
      drawerOpen = !drawerOpen;
      return render();
    case 'clearFilter':
      filter = '';
      return render();
    case 'attach':
      return $('#file').click();
    case 'unfile':
      d.files.splice(+b, 1);
      return editDraft();
    case 'sendMember':
      return sendMember();
    case 'latest':
      return goLatest();
    case 'send':
      return send();
    case 'route':
      return chooseGroup();
    case 'resolve':
      return chooseGroup(b);
    case 'pick':
      return pickGroup(b, c);
    case 'dismiss':
      timeline.joi = timeline.joi.filter((m) => m.choice !== b);
      delete proposals[b];
      closeModal();
      msg('joi', { event: '已留在与 Joi 的对话中' });
      return render(true);
    case 'chatJoi':
      journey.focus = true;
      return navigate('joi');
    case 'newGroup':
      return navigate('new');
    case 'newFor':
      return navigate('new/request/' + b);
    case 'newTarget':
      return navigate('new/target');
    case 'createFor':
      return navigate('new/' + (b === 'scene' ? 'scene' : 'agent') + '/' + c);
    case 'cancelGroup':
      delete drafts[context];
      return navigate(lastChat);
    case 'groupOption':
      return groupOption(d, b, c);
    case 'direct':
      d.to = null;
      d.direct = true;
      return editDraft();
    case 'unroute':
      d.to = null;
      d.direct = false;
      return editDraft();
    case 'mention':
      return modal(
        '提及伙伴或群聊',
        groups[groupId].members
          .map((id) => button('at:' + id, face(id) + esc(people[id][0]) + ' · ' + esc(people[id][1]), 'row'))
          .join('') + pill('invite:' + groupId, '邀请伙伴') + mailUI.others(groupId),
      );
    case 'mailTo':
      d.at = null;
      d.newTask = false;
      d.mailTo = b;
      return editDraft();
    case 'address':
      d.mailTo = null;
      d.newTask = false;
      d.at = b;
      return editDraft();
    case 'at':
      d.mailTo = null;
      d.at = b;
      return editDraft();
    case 'unmention':
      d.mailTo = null;
      d.at = null;
      return editDraft();
    case 'mode':
      d.newTask = b === 'new';
      return editDraft();
    case 'toggleGoal':
      if (!wideGoals.matches) return navigate(taskRoute(selected));
      hideGoals = false;
      return navigate(current());
    case 'collapseTools':
      if (wideGoals.matches) hideGoals = true;
      return navigate(current());
    case 'fold':
      return foldDiscussion(t, true);
    case 'discussion':
      return toggleDiscussion(t, c);
    case 'answer':
      if (t.state !== 'wait' || !t.choices) return toast('已处理，当前状态已更新');
      recordAnswer(t, c);
      touch(t.group);
      return render(true);
    case 'stop':
      return modal(
        '停止此项？',
        `<p>将停止「${esc(t.title)}」，其他任务照常进行。已有记录会保留。</p>${primary('confirmStop:' + b, '停止此项')} ${pill('close', '取消')}`,
      );
    case 'confirmStop':
      t.suspendedSummary = t.summary;
      t.state = 'stopped';
      t.summary = '已停止，保留这次任务的记录。';
      closeModal();
      return render();
    case 'resume':
      t.state = 'running';
      resumeMessages(t);
      t.summary = t.suspendedSummary || '正在从已保留的进度继续。';
      return render();
    case 'advance':
      return startJob(t);
    case 'complete':
      if (t.mail && !t.mail.reply) return mailUI.act('finish', t.id);
      return complete(t);
    case 'reconnect':
      offline = false;
      render();
      return toast('已同步最新状态');
    default:
      return journeyAction(a, b, c);
  }
}
document.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-do]');
  if (btn?.classList.contains('item-more')) {
    e.preventDefault();
    return showItemMenu(btn);
  }
  if (btn) action(btn.dataset.do);
});
// Resolve a typed mention only if the full name and separator identify one recipient.
function readMention(field) {
  if (!groupId || field.id !== 'text' || draft().at || draft().mailTo) return;
  const value = field.value;
  if (!/^[@＠]/.test(value)) return;
  const choices = [
    ...groups[groupId].members.map(id => ({ id, label: people[id][0] })),
    ...mailUI.otherIds(groupId).map(id => ({ id, label: groups[id].name, mail: true })),
  ].filter(({ label }) => value.startsWith(label, 1) && /[\s,，]/u.test(value[label.length + 1] || ''));
  if (choices.length !== 1) return;
  const [recipient] = choices;
  const d = draft();
  if (recipient.mail) {
    d.mailTo = recipient.id;
    d.newTask = false;
  } else d.at = recipient.id;
  d.text = value.slice(2 + recipient.label.length).trimStart();
  const caret = Math.max(0, field.selectionStart - (value.length - d.text.length));
  render();
  const input = $('#text');
  input.focus();
  input.setSelectionRange(caret, caret);
}
document.addEventListener('input', (e) => {
  if (e.target.matches('.joi-question textarea')) editQuestion();
  if (e.target.id === 'text') {
    if (page === 'new' && !availableModel()) draft().localName = e.target.value;
    else draft().text = e.target.value;
    if (!e.isComposing) readMention(e.target);
    resizeInput();
  }
  if (e.target.matches('.chat-input')) activeChat.draft = e.target.value;
  if (e.target.id === 'search') {
    closeItemMenu();
    filter = e.target.value;
    $('#groups').innerHTML = groupRows();
  }
  if (e.target.id === 'pickerSearch')
    document
      .querySelectorAll('#pickerList button')
      .forEach((btn) => (btn.hidden = !btn.textContent.includes(e.target.value)));
});
document.addEventListener('change', (e) => {
  if (e.target.id === 'file') {
    draft().files.push(...Array.from(e.target.files, (f) => f.name));
    editDraft();
  }
});
document.addEventListener('submit', (e) => {
  e.preventDefault();
  const f = e.target,
    data = Object.fromEntries(new FormData(f));
  submitView(f, data);
});
document.addEventListener('keydown', (e) => {
  if (e.isComposing || e.keyCode === 229) return;
  if ($('#mail-window').open) return mailUI.keyboard(e);
  if (e.key === 'Escape' && $('#item-menu:popover-open')) return;
  if (e.key === 'Escape' && !$('#dialog').open) {
    if (drawerOpen) action('rail');
    else if (page === 'new' && draft().more && !draft().option) groupOption(draft(), 'more');
    else if (page === 'new' && draft().option) groupOption(draft(), 'done');
    else if (page === 'new') navigate(lastChat);
    else if ($('#activity-items')) action('collapseActivity');
    else if (groupId && $('#drawer') && primaryTool()) action('collapseTools');
    else if (context && panel) navigate(current());
  }
  if (e.target.matches('.chat-input') && e.key === 'Enter' && !e.shiftKey) {
    e.preventDefault();
    return sendMember();
  }
  if (e.target.id === 'text' && e.key === 'Enter' && !e.shiftKey) {
    e.preventDefault();
    send();
  }
});
window.addEventListener('hashchange', () => {
  closeModal();
  drawerOpen = false;
  render();
});
