/* global makeMobileData, icons, joiArt, people, signature */
/* exported mobile */
'use strict';

const mobile = (() => {
  const s = makeMobileData();
  const $ = (query) => document.querySelector(query);
  const esc = (value) =>
    String(value ?? '')
      .replaceAll('&', '&amp;')
      .replaceAll('<', '&lt;')
      .replaceAll('>', '&gt;')
      .replaceAll('"', '&quot;')
      .replaceAll("'", '&#39;');
  const icon = (name) => icons[name] || '';
  const btn = (a, text, kind = '', label = '', attrs = '') =>
    '<button type="button" data-a="' +
    esc(a) +
    '" class="' +
    kind +
    '"' +
    (label ? ' aria-label="' + esc(label) + '" title="' + esc(label) + '"' : '') +
    ' ' +
    attrs +
    '>' +
    text +
    '</button>';
  const ib = (a, symbol, label, cls = '') => btn(a, icon(symbol), 'mi ' + cls, label);
  const back = () => ib('back', 'ArrowLeft', '返回');
  const arrow = () => '<span class="arrow">' + icon('CaretRight') + '</span>';
  const row = (action, art, title, sub = '', trailing = arrow(), extra = '') =>
    btn(
      action,
      (art ? '<span class="r-art">' + art + '</span>' : '') +
        '<span class="grow"><b>' +
        esc(title) +
        '</b>' +
        (sub ? '<small>' + esc(sub) + '</small>' : '') +
        '</span>' +
        trailing,
      'm-row ' + extra,
    );
  const titleBar = (title, end = '', start = back(), cls = '') =>
    '<header class="m-head ' + cls + '">' + start + '<h1>' + esc(title) + '</h1>' + end + '</header>';
  const badge = (state, label) => '<span class="state ' + state + '"><i></i>' + esc(label) + '</span>';
  const status = {
    running: '进行中',
    done: '已完成',
    ready: '准备中',
    question: '等你回答',
    failed: '未完成',
    paused: '已暂停',
  };
  const face = (id, n = 36, mood = 'idle') =>
    id === 'joi'
      ? joiArt(n, mood)
      : '<span class="face ' +
        id +
        ' ' +
        mood +
        '" aria-hidden="true" style="--size:' +
        n +
        'px"><i class="shape"></i><i class="eyes"></i><i class="prop"></i></span>';
  function cluster(id, n = 46, live = false) {
    if (id === 'joi') return joiArt(n);
    if (id === 'feishu')
      return '<span class="remote-avatar" style="--side:' + n + 'px">' + icon('PaperPlaneTilt') + '</span>';
    const ids = s.groups[id]?.members.slice(0, 3) || [];
    return (
      '<span class="cluster count' +
      ids.length +
      (live ? ' alive' : '') +
      '" style="--side:' +
      n +
      'px" aria-hidden="true">' +
      ids.map((person) => face(person, Math.round(n * [0, 0.85, 0.68, 0.57][ids.length]))).join('') +
      (ids.length === 1 ? '<i>' + icon('UsersThree') + '</i>' : '') +
      '</span>'
    );
  }
  const name = (id) =>
    id === 'joi' ? 'Joi' : id === 'feishu' ? '飞书来信' : s.groups[id]?.name || people[id]?.[0] || '原群';
  const validGroups = () => Object.keys(s.groups).filter(s.available);
  const identities = () => ['joi', ...validGroups()];
  const currentTask = () => s.tasks[s.current.task];
  const listTasks = (owner) =>
    s.groups[owner].tasks.map((id) => s.tasks[id]).filter((t) => !t.archived && !t.job?.hidden && !(s.legacy && t.job));
  const currentGroup = (owner, task) => {
    const room = s.groups[owner],
      visible = listTasks(owner);
    const active = visible.find((t) => t.id === task) || visible.find((t) => t.id === room.current) || visible[0];
    return { view: 'group', group: owner, task: active?.id };
  };
  const mood = () => (s.offline ? '离线' : '已连接');
  const stamp = () => {
    const minutes = 9 * 60 + 41 + Math.floor(s.elapsed / 60000);
    return [Math.floor(minutes / 60) % 24, minutes % 60].map((n) => String(n).padStart(2, '0')).join(':');
  };
  const showTime = (v = stamp()) => '<time>' + esc(v) + '</time>';
  const clockBar = () =>
    '<span>' +
    stamp().replace(/^0/u, '') +
    '</span><span>' +
    icon('CellSignalFullFill') +
    icon(s.offline ? 'WifiSlash' : 'WifiHighFill') +
    icon('BatteryFullFill') +
    '</span>';
  const pending = () =>
    ['home', ...Object.keys(s.tasks)].filter(
      (key) =>
        s.questions[key] &&
        !s.questions[key].answered &&
        (key === 'home' ||
          (s.tasks[key].status === 'question' && !s.tasks[key].archived && s.available(s.tasks[key].owner))),
    );
  const search = (value, hint, id = 'search') =>
    '<label class="m-search">' +
    icon('MagnifyingGlass') +
    '<input id="' +
    id +
    '" type="search" autocomplete="off" placeholder="' +
    hint +
    '" aria-label="' +
    hint +
    '" value="' +
    esc(value) +
    '"></label>';
  const tab = (action, title, selected, cls = '') =>
    btn(action, title, 'm-tab ' + cls, '', 'aria-pressed="' + selected + '"');
  const scroll = (html, cls = '') => '<div class="m-scroll ' + cls + '" id="feed" tabindex="-1">' + html + '</div>';
  const empty = (title, text, action = '', art = joiArt(76, 'ready')) =>
    '<div class="m-empty">' + art + '<h2>' + esc(title) + '</h2><p>' + esc(text) + '</p>' + action + '</div>';
  const person = (id, n = 40) =>
    face(id, n) + '<span class="grow"><b>' + name(id) + '</b><small>' + people[id][1] + '</small></span>';
  const signal = (id) => s.mail.signal(id);
  const signalText = (level) =>
    ({ pending: '，有待处理邮件', running: '，有邮件处理中', done: '，有回信未读' })[level] || '';
  const dot = (level) => (level ? '<i class="signal ' + level + '" aria-hidden="true"></i>' : '');
  function bottom() {
    const alarm = s.mail.letters.filter((m) => identities().includes(m.to) && s.mail.phase(m) !== 'read');
    const phase = ['pending', 'running', 'done'].find((p) => alarm.some((m) => s.mail.phase(m) === p));
    const tabs = [
      ['home', 'Joi', 'ChatsCircle'],
      ['groups', '群聊', 'UsersThree'],
      ['mail', '邮件', 'EnvelopeSimple'],
    ];
    return (
      '<nav class="m-bottom" aria-label="主要入口">' +
      tabs
        .map(([id, label, glyph]) => {
          const on = s.current.view === id;
          const tip = id === 'mail' && !s.legacy ? dot(phase) : '';
          return btn(
            'root:' + id,
            '<span>' + icon(glyph + (on ? 'Fill' : '')) + tip + '</span><b>' + label + '</b>',
            'm-dest',
            label + (tip ? signalText(phase) : ''),
            on ? 'aria-current="page"' : '',
          );
        })
        .join('') +
      '</nav>'
    );
  }
  const connection = () =>
    titleBar('设备连接', ib('diag', 'Question', '连接诊断')) +
    scroll(
      '<div class="device-hero">' +
        joiArt(84, s.offline ? 'thinking' : 'ready') +
        '<h2>' +
        mood() +
        '</h2><p>书房电脑 · ' +
        (s.offline ? '上次同步 09:41' : '局域网直连') +
        '</p></div>' +
        (s.offline ? btn('reconnect', '重新连接', 'm-primary full') : '') +
        '<h3>本机</h3>' +
        row('diag', icon('DeviceMobile'), '我的手机', '已与书房电脑配对') +
        row('diag', icon('Plugs'), '连接诊断', s.offline ? '网络不可用，稍后重试' : '最近同步成功') +
        row('pair:open', icon('QrCode'), '配对另一台电脑', '须在电脑上确认新配对') +
        '<p class="m-note">在电脑上的「全部功能 → 设备连接」里可以查看和撤销已配对的设备。</p>',
      'm-pad',
    );
  const pairing = () =>
    titleBar('连接 Joi', ib('diag', 'Question', '连接帮助'), s.pages.length ? back() : '') +
    scroll(
      '<div class="pair-art">' +
        joiArt(118, s.pairing ? 'thinking' : 'idle') +
        signature +
        '<h2>把电脑里的 Joi 带在身边</h2>' +
        '<p>在电脑上打开「全部功能 → 设备连接」，用手机扫描配对二维码。</p></div>' +
        '<div class="pair-actions">' +
        btn('pair:scan', icon('QrCode') + ' 扫码配对', 'm-primary full') +
        btn('pair:manual', '输入连接码', 'm-secondary full') +
        '<small>离线演示，请勿输入真实连接码</small></div>',
      'm-pad m-pair',
    );
  const modeSymbols = { light: 'Sun', dark: 'Moon', auto: 'DeviceMobile' };
  const more = () =>
    titleBar('更多') +
    scroll(
      row('connection', icon('Monitor'), '书房电脑', mood() + ' · 设备连接') +
        '<h3>工作</h3>' +
        row('people', icon('UsersThree'), '查看伙伴', '12 个场景 · 18 位伙伴') +
        row('archive', icon('Archive'), '归档', '任务和群聊') +
        row('schedule', icon('ClockClockwise'), '定时任务', '查看安排与关联任务') +
        '<h3>偏好</h3>' +
        row(
          'appearance',
          icon(modeSymbols[s.theme]),
          '外观',
          { auto: '跟随系统', dark: '深色', light: '浅色' }[s.theme],
        ) +
        row('index', icon('Compass'), '原型导览', '切换场景与推进演示时间'),
      'm-pad',
    );
  return {
    s,
    $,
    esc,
    icon,
    btn,
    ib,
    back,
    arrow,
    row,
    titleBar,
    badge,
    status,
    face,
    cluster,
    name,
    validGroups,
    identities,
    currentTask,
    currentGroup,
    listTasks,
    mood,
    stamp,
    showTime,
    clockBar,
    pending,
    search,
    tab,
    scroll,
    empty,
    person,
    signal,
    signalText,
    dot,
    bottom,
    connection,
    pairing,
    more,
  };
})();
