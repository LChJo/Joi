/* global createMailState, scenes */
/* exported makeMobileData */
'use strict';

function makeMobileData() {
  const group = (name, members, time, summary) => ({
    name,
    members,
    time,
    summary,
    tasks: [],
    current: '',
    archived: false,
  });
  const groups = {
    weekly: group('灵感周刊', ['lime', 'tangerine', 'rose'], '09:41', '正文和封面在同时准备'),
    site: group('官网改版', ['mint', 'tangerine'], '09:38', '移动端订阅页'),
    research: group('读者研究', ['violet'], '09:32', '上次投票，近六成读者选了 AI 协作'),
    meet: group('项目例会', ['note', 'action'], '09:16', '本周待办已整理，周四交稿'),
    insights: group('增长分析', ['blue', 'rose'], '昨天', '上周新增 86 位订阅者'),
    trip: group('周末出行', ['route', 'budget'], '周一', '周六沿着西湖骑一圈，全程约 16 公里'),
    book: group('读书会', ['violet', 'blue', 'lime'], '周日', '这次读《看不见的城市》'),
  };
  const tasks = {};
  const add = (id, owner, title, status, prompt, result, extra = {}) => {
    tasks[id] = { id, owner, title, status, prompt, result, messages: [], replies: [], ...extra };
    groups[owner].tasks.unshift(id);
    return tasks[id];
  };
  add(
    'issue6',
    'weekly',
    '第 06 期 · 城市散步',
    'done',
    '整理上期的发布结果。',
    '第 06 期收到 32 封回信，大家最喜欢清晨的菜市场。',
    { archived: true },
  );
  add('copy', 'weekly', '订阅页文案', 'running', '订阅页再写一版短一点的开场。', '每周五，带走一个能试一试的新点子。', {
    lead: 'rose',
    detail: '我在对照首页和邮件标题，避免重复。',
  });
  add(
    'story',
    'weekly',
    '第 07 期 · AI 协作',
    'running',
    '就写 AI 协作吧，周五发。',
    '从一次真实的改稿讲起，记录编辑、插画与发布怎样接力。',
    { lead: 'lime', detail: '三份访谈里，有两位编辑都提到了改稿。\n我想从他们交接初稿的那一刻写起。' },
  );
  add(
    'mobile',
    'site',
    '移动端订阅页',
    'question',
    '检查一下手机上的订阅流程。',
    '点一次就能打开订阅表单，入口已移到首屏。',
    { lead: 'mint' },
  );
  add(
    'poll',
    'research',
    '读者选题投票',
    'done',
    '上次投票，大家最想看什么？',
    '128 位读者参加投票，76 位想看 AI 协作。建议用一篇稿子的诞生过程串起这一期。',
    { versions: 2 },
  );
  add(
    'notes',
    'meet',
    '本周待办',
    'done',
    '把例会结论整理成待办。',
    '周三确认选题，周四 16:00 交齐稿件与封面，周五 10:00 发布。',
  );
  add('stats', 'insights', '每周增长', 'done', '看看上周新增订阅。', '上周新增 86 位订阅者，其中 52 位来自朋友转发。');
  add(
    'ride',
    'trip',
    '西湖骑行',
    'done',
    '规划一条适合新手的路线。',
    '从北山街出发，经苏堤到花港观鱼，沿湖折返约 16 公里。',
  );
  add(
    'novel',
    'book',
    '下次共读书目',
    'done',
    '根据投票排好下一次共读。',
    '《看不见的城市》以 12 票入选，计划分两周共读。',
  );
  const questions = {
    home: { title: '周刊的投票结果要发给谁？', options: ['只发给编辑部', '也发给官网改版群'], author: 'joi' },
    mobile: { title: '订阅按钮放在哪里？', options: ['首屏就能看到', '读完介绍再显示'], author: 'mint' },
    copy: { title: '文案先写给哪一类读者？', options: ['第一次来访的读者', '已订阅的老读者'], author: 'joi' },
  };
  const mail = createMailState((sent, response) => {
    const task = tasks[sent.origin.taskId];
    if (!task || task.owner !== sent.from || task.replies.includes(response.id)) return;
    task.replies.push(response.id);
  });
  const draft = {
    id: 'example',
    from: 'weekly',
    to: 'site',
    subject: '周五的发布入口',
    body: '请把本期链接放在订阅页上方。',
    files: [],
  };
  const send = (from, to, subject, body, at, extra = {}) => mail.send({ from, to, subject, body, stamp: at, ...extra });
  const available = (id) => !!groups[id] && !groups[id].archived;
  const old = send('book', 'joi', '开场问候', '帮我润色一句开场问候。', '昨天');
  mail.tick(33000, available);
  old.directReply.body = '晚上好。书里的哪座城市，最像你待过的地方？';
  old.directReply.stamp = '昨天';
  mail.read(old);
  mail.read(old.directReply);
  const proof = send('weekly', 'research', '读者最关心的细节', '投票时，读者还提到了哪些协作细节？', '09:19', {
    origin: { taskId: 'story' },
    title: '核对投票留言',
  });
  mail.tick(66000, available);
  mail.finish(proof.job, '**分工交接**是读者最关心的一步。建议从编辑交出第一稿、插画师接手封面的时刻讲起。');
  proof.job.reply.stamp = '09:28';
  mail.read(proof);
  mail.tick(396000, available);
  const external = send(
    'feishu',
    'joi',
    '周刊几点发出？',
    '第 07 期周刊具体几点能读到？我想把链接转给同事。',
    '09:28',
    { external: '飞书', title: '确认周刊发布时间' },
  );
  mail.tick(429000, available);
  mail.finish(
    external.job,
    '第 07 期将在 **周五 10:00** 发布。\n\n## 这期聊什么\n从一份初稿写起，看看编辑和设计师怎样用 AI 协作。',
  );
  external.job.reply.stamp = '09:30';
  send('meet', 'joi', '上周的订阅增长', '核对一下上周增长数据，主要来源是什么？', '09:37');
  mail.tick(462000, available);
  const cover = send('site', 'weekly', '订阅页横版封面', '能把本期封面做成横版吗？首页会放在标题右边。', '09:40', {
    bundle: 'cover',
    title: '适配横版封面',
    files: [{ name: '订阅页示意.png', size: 246800 }],
  });
  send('site', 'weekly', '封面署名', '请在横版封面的右下角保留插画署名。', '09:40', { bundle: 'cover' });
  send('insights', 'weekly', '活动角标', '等横版封面定稿后，帮我加一个活动角标。', '09:41', { after: cover.id });
  const state = {
    groups,
    tasks,
    questions,
    scenes,
    add,
    mail,
    available,
    external,
    owner: 'all',
    folder: 'inbox',
    search: '',
    mailSearch: '',
    groupFilter: 'all',
    current: {},
    pages: [],
    panel: null,
    drafts: {},
    mailDrafts: [draft],
    route: 'auto',
    blank: false,
    offline: false,
    legacy: false,
    reports: ['poll'],
    history: [],
    elapsed: 0,
    nextId: 1,
    selectedReport: 1,
    options: {},
    newGroup: { body: '', people: [] },
    archiveTab: 'tasks',
  };
  return state;
}
