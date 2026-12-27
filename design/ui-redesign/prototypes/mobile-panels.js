/* global mobile, mobileChat, people, joiArt */
'use strict';

mobile.panels = (key, id) => {
  const { s, icon, esc, ib, btn, row, face, cluster, name, person, validGroups, currentTask, listTasks, mail } = mobile;
  const c = mobileChat,
    t = currentTask(),
    g = s.groups[s.current.group];
  const note = (text) => '<p class="m-note">' + esc(text) + '</p>';
  const list = (ids, fn) => ids.map(fn).join('');
  const options = (items) => items.map(([a, i, text, sub]) => row(a, icon(i), text, sub)).join('');
  const check = (ok) => (ok ? icon('Check') : '');
  const input = (value, hint) =>
    '<input class="m-input" id="entry" value="' +
    esc(value) +
    '" placeholder="' +
    hint +
    '" aria-label="' +
    hint +
    '">';
  const action = (a, label, style = '') => btn(a, label, 'm-primary full ' + style);
  const planTitle = (target) => s.tasks[target]?.title || '默认';
  const planOwner = (target) => s.tasks[target]?.owner || target?.replace(/^default-/u, '');
  const planList = () =>
    Object.entries(s.plans)
      .map(([k, plan]) =>
        row(
          'edit-plan:' + k,
          icon('CalendarBlank'),
          plan.label,
          name(planOwner(plan.target)) + ' · ' + planTitle(plan.target) + ' · 每周五 ' + plan.at,
        ),
      )
      .join('');
  const menu = {
    index: () => ['原型导览', mobile.studio.actions() + mobile.studio.links()],
    diag: () => [
      '连接诊断',
      row('connection', icon('Monitor'), '书房电脑', s.offline ? '最近连接失败' : '当前设备已配对') +
        '<div class="diagnosis"><p>连接方式　' +
        (s.offline ? '等待网络' : '局域网直连') +
        '</p><p>上次同步　09:41</p><p>手机凭据　已保存</p></div>' +
        note('如果无法恢复，请确认电脑上的 Joi 正在运行，且已开启设备连接。') +
        action('reconnect', '重新连接'),
    ],
    manual: () => [
      '输入连接码',
      note('离线演示可直接使用 DEMO，请勿输入真实凭据。') +
        '<input class="m-input" id="pair-code" aria-label="演示连接码" placeholder="DEMO" autocomplete="off"><p id="pair-error" role="alert"></p>' +
        action('pair:connect', '连接电脑'),
    ],
    scan: () => [
      '扫码配对',
      '<div class="scanner">' +
        icon('Scan') +
        '</div>' +
        note('将电脑上的配对二维码放入取景框。演示不会调用摄像头。') +
        action('pair:connect', '模拟扫码成功') +
        btn('pair:expired', '模拟二维码已过期', 'm-link full'),
    ],
    expired: () => ['二维码已过期', note('请在电脑的「设备连接」中生成新的二维码。') + action('pair:scan', '重新扫描')],
    appearance: () => [
      '外观',
      list(['auto', 'light', 'dark'], (v) =>
        row(
          'theme:' + v,
          icon({ auto: 'DeviceMobile', light: 'Sun', dark: 'Moon' }[v]),
          { auto: '跟随系统', light: '浅色', dark: '深色' }[v],
          '',
          check(s.theme === v),
        ),
      ),
    ],
    plus: () => [
      '发消息',
      options([
        ['routes', 'ArrowsSplit', '指定本次去向'],
        ['new-group', 'UsersThree', '新建群聊'],
        ...(s.legacy ? [] : [['write-joi', 'EnvelopeSimple', '以 Joi 的身份写邮件']]),
      ]),
    ],
    routes: () => [
      '把这条需求交给谁？',
      row('route:auto', joiArt(34), 'Joi 自动判断', '日常聊天留在这里', check(s.route === 'auto')) +
        list(validGroups(), (k) =>
          row('route:' + k, cluster(k, 35), name(k), s.groups[k].members.map(name).join('、'), check(s.route === k)),
        ),
    ],
    presets: () => ['选择场景', list(Object.keys(s.scenes), c.presetRow)],
    people: () => [
      '查看伙伴',
      note('伙伴随场景预装，可以在群任务中 @ 他们。') +
        list(Object.keys(people), (k) => row('bio:' + k, face(k, 36), name(k), people[k][1])),
    ],
    bio: () => [
      name(id),
      '<div class="m-row">' +
        person(id, 54) +
        '</div>' +
        note(people[id][2]) +
        list(
          validGroups().filter((k) => s.groups[k].members.includes(id)),
          (k) => row('room:' + k, cluster(k, 32), name(k), '进入群聊'),
        ),
    ],
    'pick-people': () => [
      '指定伙伴',
      '<div class="people-options">' +
        list(Object.keys(people), (k) =>
          row('pick:' + k, face(k, 35), name(k), people[k][1], check(s.newGroup.people.includes(k))),
        ) +
        '</div>' +
        action('close', '选好了'),
    ],
    who: () => [
      '提及',
      '<h3>本群伙伴</h3>' +
        list(g.members, (k) => row('mention:' + k, face(k, 36), name(k), people[k][1], icon('At'))) +
        (s.legacy
          ? ''
          : '<div class="divider"></div><h3>其他群聊</h3>' +
            note('以本群名义发邮件，回信写入' + (!t || c.draft().fresh ? '新任务。' : '当前任务。')) +
            list(
              validGroups().filter((k) => k !== s.current.group),
              (k) => row('to:' + k, cluster(k, 35), name(k), '', icon('EnvelopeSimple')),
            )),
    ],
    goal: () => ['当前目标', c.goal(t)],
    info: () => [
      '群资料',
      '<div class="m-row">' +
        cluster(s.current.group, 48) +
        '<b class="grow">' +
        esc(g.name) +
        '</b>' +
        ib('rename-group', 'PencilSimple', '编辑群名') +
        '</div>' +
        '<h3>群里有 ' +
        g.members.length +
        ' 位伙伴</h3>' +
        list(g.members, (k) => row('bio:' + k, face(k, 34), name(k), people[k][1])) +
        '<div class="divider"></div>' +
        options([
          ['archive-group', 'Archive', '归档群聊'],
          ['remove-group', 'Trash', '删除群聊'],
        ]),
    ],
    tools: () => [
      '群工具',
      options([
        ['goal', 'Stack', '目标', t?.title || '还没有任务'],
        ['tasks', 'ListBullets', '全部任务'],
        ['workspace', 'FolderOpen', '工作区', '查看交付信息'],
        ['info', 'UsersThree', '群资料'],
      ]) +
        (t ? '<div class="divider"></div>' + row('task-menu:' + t.id, icon('DotsThree'), '管理当前任务', t.title) : ''),
    ],
    tasks: () => [
      '全部任务',
      btn('new-task', icon('Plus') + '新任务', 'm-link') + list(listTasks(s.current.group), (k) => c.taskRow(k)),
    ],
    'task-menu': () => [
      s.tasks[id].title,
      options([
        ['rename-task:' + id, 'PencilSimple', '编辑标题'],
        ['schedule:' + id, 'ClockClockwise', '定时任务', '绑定此任务续聊'],
        ...(s.tasks[id].job?.reply ? [['hide-job:' + id, 'EyeSlash', '立即隐藏']] : []),
        ['archive-task:' + id, 'Archive', '归档任务'],
        ['remove-task:' + id, 'Trash', '删除任务'],
      ]),
    ],
    workspace: () => [
      '工作区',
      note('仅显示交付信息。打开文件、切换目录或查看更改，请回到电脑。') +
        (t?.id === 'story'
          ? c.fileRow('一起写作.png', '封面') + c.fileRow('访谈摘录.md', '初稿')
          : t?.status === 'done'
            ? c.fileRow(t.title + '.md', '已交付')
            : note('还没有交付文件。')),
    ],
    export: () => [
      '导出报告',
      note('正式 App 在手机本地生成文件。演示仅预览导出选择。') +
        options([
          ['format:pdf', 'FilePdf', 'A4 文档', 'PDF'],
          ['format:png', 'ImageSquare', '分段长图', 'PNG · 1080 px'],
        ]),
    ],
    schedule: () => [
      '定时任务',
      id
        ? row('report-task:' + id, cluster(s.tasks[id].owner, 36), name(s.tasks[id].owner), s.tasks[id].title, '') +
          note('按时续聊这项任务，计划由电脑执行。') +
          action('plan-task:' + id, '添加续聊计划')
        : btn('plan:new', icon('Plus') + '新建定时任务', 'm-link') + planList(),
    ],
    plan: () => ['选择群聊', list(validGroups(), (k) => row('plan-room:' + k, cluster(k, 36), name(k), ''))],
    'plan-room': () => {
      const tasks = listTasks(id);
      return [
        '选择任务',
        note(name(id)) +
          (tasks.length
            ? list(tasks, (t) => row('plan-task:' + t.id, icon('Stack'), t.title, ''))
            : row('plan-task:default-' + id, icon('Stack'), '默认', '首次运行自动创建并绑定，以后续聊这个任务。')),
      ];
    },
    'edit-plan': () => {
      const plan = s.editing || {},
        target = id || plan.target;
      const owner = planOwner(target);
      return [
        plan.id ? '编辑定时任务' : '新建定时任务',
        row('plan:change', cluster(owner, 36), name(owner), planTitle(target)) +
          (!s.tasks[target] ? note('首次运行自动创建任务并绑定，后续始终续聊。') : '') +
          '<label class="m-field">名称' +
          input(plan.label || planTitle(target), '定时任务名称') +
          '</label>' +
          '<label class="m-field">每周五<input class="m-input" type="time" id="plan-time" value="' +
          esc(plan.at || '16:00') +
          '"></label>' +
          '<label class="m-field">提示词<textarea id="plan-text" rows="3" class="m-input">' +
          esc(plan.text ?? '整理这周的进展和剩余事项。') +
          '</textarea></label>' +
          action('save-plan:' + target, '保存计划'),
      ];
    },
    'rename-group': () => ['编辑群名', input(g.name, '群名称') + action('save-group', '保存')],
    'rename-task': () => ['编辑任务标题', input(s.tasks[id].title, '任务标题') + action('save-task:' + id, '保存')],
    'remove-task': () => [
      '删除这项任务？',
      note('「' + s.tasks[id].title + '」的记录会从该群中移除。这个操作无法撤销。') +
        action('delete-task:' + id, '删除任务', 'red'),
    ],
    'remove-group': () => [
      '删除这个群？',
      note('「' + g.name + '」及其 ' + g.tasks.length + ' 项任务将被移除。此操作不可撤销。') +
        action('delete-group', '删除群聊', 'red'),
    ],
    stop: () => [
      '停止这项任务？',
      note('只停止「' + t.title + '」。已交付内容和其他任务不受影响。') + action('stop-now:' + id, '停止任务', 'red'),
    ],
    owners: () => ['切换邮箱', mail.ownerList('owners')],
    senders: () => ['选择发件人', note('切换时将当前内容存回原发件人的草稿。') + mail.ownerList('senders')],
    recipients: () => ['选择收件人', mail.ownerList('recipients')],
    'drop-draft': () => ['丢弃这封草稿？', note('正文和已选附件也会移除。') + action('discard', '丢弃草稿', 'red')],
  };
  const [title, body] = menu[key]();
  return (
    '<div class="sheet-head"><h2 id="sheet-title">' +
    esc(title) +
    '</h2>' +
    ib('close', 'X', '关闭') +
    '</div><section class="sheet-inner">' +
    body +
    '</section>'
  );
};
