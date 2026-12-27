/* global mobile,joiArt,people,signature */
/* exported mobileChat */
'use strict';

const mobileChat = (() => {
  const {
    s,
    esc,
    btn,
    ib,
    icon,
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
    currentTask,
    listTasks,
    stamp,
    showTime,
    pending,
    search,
    tab,
    scroll,
    empty,
    dot,
    signal,
  } = mobile;
  const groupLink = (t, label = '进入群聊') =>
    btn(
      'room:' + t.owner + ':' + t.id,
      cluster(t.owner, 30) +
        '<b class="grow">' +
        esc(name(t.owner)) +
        '</b><small>' +
        label +
        '</small>' +
        icon('ArrowUpRight'),
      'm-linkline',
    );
  const bubble = (text, time = stamp()) =>
    '<div class="m-msg self"><div class="m-bubble">' + esc(text) + showTime(time) + '</div></div>';
  const joi = (html, right = false, mood = 'idle') =>
    '<div class="m-msg assistant ' +
    (right ? 'as-right' : '') +
    '">' +
    '<span class="chat-portrait">' +
    joiArt(30, mood) +
    '</span><div class="m-msg-body">' +
    html +
    '</div></div>';
  const say = (text, right = false, time = stamp()) =>
    joi('<div class="m-bubble">' + esc(text) + showTime(time) + '</div>', right);
  const resultBars = () =>
    '<div class="poll-rows">' +
    [
      ['AI 协作', 76],
      ['创作工具', 33],
      ['其他', 19],
    ]
      .map(
        ([label, n]) =>
          '<div><span>' +
          label +
          '</span><i><b style="width:' +
          (n / 128) * 100 +
          '%"></b></i><strong>' +
          n +
          '</strong></div>',
      )
      .join('') +
    '</div>';
  const poll = () =>
    joi(
      '<section class="m-card poll-card">' +
        groupLink(s.tasks.poll, '') +
        '<h2>近六成读者想看 AI 协作</h2>' +
        resultBars() +
        '<div class="m-foot"><small>128 人投票' +
        showTime('09:32') +
        '</small>' +
        btn('report:poll', '查看报告' + icon('CaretRight'), 'm-link') +
        '</div></section>',
      false,
      'ready',
    );
  const receipt = (t, at = stamp(), intro = '') =>
    joi(
      '<section class="m-card receipt">' +
        (intro ? '<p>' + esc(intro) + '</p>' : '') +
        btn(
          'room:' + t.owner + ':' + t.id,
          cluster(t.owner, 39, t.status === 'running') +
            '<span class="grow"><b>' +
            esc(name(t.owner)) +
            '</b><small>' +
            esc(t.title) +
            '</small></span>' +
            arrow(),
          'goto-group',
        ) +
        '<div class="m-foot">' +
        badge(t.status, status[t.status]) +
        showTime(at) +
        '</div></section>',
    );
  const reportCard = (t, home) =>
    joi(
      '<div class="m-card summary">' +
        (home ? groupLink(t) : '<div class="m-by">Joi · 完成报告</div>') +
        '<h2>' +
        esc(t.title) +
        '</h2><p>' +
        esc(t.result) +
        '</p><div class="m-foot">' +
        (home ? '' : showTime(t.completedAt || t.at || '09:32')) +
        btn('report:' + t.id, '查看报告', 'm-primary compact') +
        (home ? showTime(t.completedAt || t.at || '09:32') : '') +
        '</div></div>',
      !home,
      'ready',
    );
  const errorCard = (key, home = false) =>
    joi(
      '<section class="m-card m-problem"><div class="m-by">' +
        icon('WarningCircle') +
        ' Joi · 本轮未完成</div><p>没有拿到完整回复。已完成的稿件和封面都还在。</p>' +
        (!home ? '' : groupLink(s.tasks.story)) +
        '<div class="m-foot">' +
        btn('retry:' + key, '重试', 'm-primary compact') +
        showTime('09:39') +
        '</div>' +
        '<details><summary>查看明细</summary><p>分工结果未提交 · 已重试 1 次</p><small>joi_turn_outcome_uncommitted</small></details></section>',
      !home,
      'private',
    );

  function question(key) {
    const q = s.questions[key];
    if (!q) return '';
    const side = key !== 'home' && q.author === 'joi';
    const header = q.author === 'joi' ? 'Joi' : name(q.author);
    const body =
      '<section class="m-card q-card" data-question="' +
      key +
      '"><div class="m-by">' +
      esc(header) +
      ' · ' +
      (q.answered ? '已回答' : '等你回答') +
      '</div>' +
      '<h2>' +
      esc(q.title) +
      '</h2>' +
      (q.answered
        ? '<p>' + icon('CheckCircle') + esc(q.answered) + '</p>'
        : q.options
            .map((text, i) =>
              btn(
                'answer:' + key + ':' + i,
                icon(q.choice === i ? 'CheckCircle' : 'Circle') + esc(text),
                'option ' + (q.choice === i ? 'chosen' : ''),
                '',
                'aria-pressed="' + (q.choice === i) + '"',
              ),
            )
            .join('') +
          '<input class="m-input" data-question-text="' +
          key +
          '" value="' +
          esc(q.extra) +
          '" placeholder="也可以直接回答" aria-label="补充回答">' +
          '<div class="m-foot">' +
          showTime(key === 'home' && !s.ask ? '09:24' : '09:40') +
          btn(
            'confirm:' + key,
            '确认回答',
            'm-primary compact',
            '',
            s.offline || (!q.extra?.trim() && q.choice === undefined) ? 'disabled' : '',
          ) +
          '</div>') +
      '</section>';
    return q.author === 'joi' ? joi(body, side) : '<div class="m-msg">' + face(q.author, 30) + body + '</div>';
  }
  function message(m, t) {
    if (m.type === 'joi') return say(m.text, !!t, m.at);
    if (m.type === 'sent') return receipt(s.tasks[m.task], m.at, m.text);
    if (m.type === 'mail') {
      const l = m.letter,
        reply = l.job?.reply || l.directReply;
      return (
        '<div class="m-msg self">' +
        btn(
          'read:' + l.id + ':' + l.from,
          '<span class="m-by">' +
            icon('EnvelopeSimple') +
            ' 发给' +
            esc(name(l.to)) +
            arrow() +
            '</span><span>' +
            esc(l.body) +
            '</span>' +
            (reply ? '<span class="mini-reply">' + esc(reply.body.replaceAll('**', '')) + '</span>' : '') +
            '<span class="m-foot"><small>' +
            (reply ? (t?.replies.includes(reply.id) ? '已写入任务上下文' : '已回信') : l.job ? '处理中' : '已发送') +
            '</small>' +
            showTime(m.at) +
            '</span>',
          'm-card m-mini',
        ) +
        '</div>'
      );
    }
    if (m.type === 'mention') {
      if (m.folded) return '';
      return (
        bubble('@' + name(m.to) + ' ' + m.text, m.at) +
        '<div class="m-msg">' +
        face(m.to, 30) +
        '<div class="m-bubble">收到，我会把这一点也考虑进去。' +
        showTime(m.at) +
        '</div></div>'
      );
    }
    if (m.type === 'preparing')
      return joi('<div class="m-bubble preparing">我在准备这一轮<i></i><i></i><i></i></div>', !!t, 'thinking');
    return bubble(m.text, m.at);
  }
  function home() {
    const count = s.blank ? 0 : pending().length;
    const head =
      '<header class="m-head m-home-head">' +
      btn(
        'connection',
        joiArt(43) +
          '<span><h1>' +
          signature +
          '</h1><small><i></i>' +
          (s.offline ? '离线' : '已连接') +
          icon('CaretDown') +
          '</small></span>',
        'm-brand',
        'Joi · 设备连接',
      ) +
      '<div class="grow"></div>' +
      btn('activity', icon('Stack') + '动态' + (count ? '<b>' + count + '</b>' : ''), 'm-activity') +
      ib('more', 'SquaresFour', '更多') +
      '</header>';
    const past = s.tasks[s.external.job.id];
    const recent = s.blank
      ? ''
      : '<div class="m-date">今天</div>' +
        (!s.ask ? question('home') : '') +
        (past && !past.job.hidden && !s.legacy ? reportCard(past, true) : '') +
        '<div class="m-date">今天 09:31</div>' +
        bubble('上次投票，大家最想看什么？', '09:31') +
        poll() +
        bubble('就写这个，周五发。', '09:37') +
        receipt(s.tasks.story, '09:38', '交给灵感周刊了。小墨写稿，小绘做封面，小播负责排期。');
    const output =
      (s.error ? errorCard('home', true) : '') +
      (s.ask ? question('home') : '') +
      s.history.map((m) => message(m)).join('') +
      s.reports
        .filter((id) => !s.legacy && id !== 'poll' && id !== past?.id && s.tasks[id] && !s.tasks[id].job?.hidden)
        .map((id) => reportCard(s.tasks[id], true))
        .join('');
    const title = empty(
      '今天想一起做什么？',
      '直接告诉我，或者先选一个群聊。',
      btn('routes', '选择群聊' + icon('CaretRight'), 'm-secondary'),
      joiArt(82, 'ready'),
    );
    return head + scroll(recent + output || title, 'chat-flow home-flow') + composer();
  }
  function groupRows() {
    const term = s.search.toLocaleLowerCase().trim();
    return (
      validGroups()
        .filter((id) => {
          const g = s.groups[id];
          return (
            (g.name + ' ' + g.members.map(name).join(' ')).toLocaleLowerCase().includes(term) &&
            (s.groupFilter === 'all' || listTasks(id).some((t) => t.status === s.groupFilter))
          );
        })
        .map((id) => {
          const g = s.groups[id],
            tasks = listTasks(id);
          const busy = tasks.filter((t) => t.status === 'running');
          const awaiting = tasks.find((t) => t.status === 'question');
          const summary = awaiting
            ? '<span class="warm">等你回答</span> · ' + esc(awaiting.title)
            : busy.length
              ? '<span class="accent">' + busy.length + ' 项进行中</span> · ' + esc(busy[0].title)
              : esc(g.summary);
          return (
            '<div class="room-row">' +
            btn(
              'room:' + id,
              cluster(id, 50, busy.length > 0) +
                '<span class="grow">' +
                '<span class="room-heading"><b>' +
                esc(g.name) +
                '</b>' +
                showTime(g.time) +
                '</span><small>' +
                summary +
                '</small></span>',
              'm-room',
            ) +
            (!s.legacy && signal(id)
              ? ib(
                  'mailbox:' + id,
                  'EnvelopeSimple',
                  '打开' + g.name + '的邮箱' + mobile.signalText(signal(id)),
                  'row-env',
                )
              : '') +
            '</div>'
          );
        })
        .join('') ||
      empty('没有找到群聊', '换个关键词，或直接创建一个新群。', btn('new-group', '新建群聊', 'm-secondary'))
    );
  }
  function groups() {
    return (
      titleBar('群聊', btn('new-group', icon('Plus') + '新建群聊', 'm-link'), '', 'root-head') +
      '<div class="m-hpad">' +
      search(s.search, '搜索群聊或伙伴') +
      '</div>' +
      '<div class="m-filter">' +
      [
        ['all', '全部'],
        ['running', '进行中'],
        ['question', '等我回答'],
      ]
        .map(([id, label]) => tab('filter:' + id, label, s.groupFilter === id))
        .join('') +
      '</div>' +
      scroll('<div id="rooms">' + groupRows() + '</div>', 'rooms')
    );
  }

  function draft() {
    const p = s.current;
    const base =
      p.view === 'home'
        ? 'home'
        : p.view === 'partner'
          ? 'partner:' + p.task + ':' + p.agent
          : p.task || 'first:' + p.group;
    const fresh = p.view === 'group' && !!p.task && s.options[p.task] === 'new';
    const key = fresh ? 'new:' + p.group + ':' + p.task : base;
    return (s.drafts[key] ??= { body: '', files: [], fresh });
  }
  function composer() {
    const p = s.current,
      d = draft(),
      home = p.view === 'home',
      t = currentTask();
    const placeholder = home
      ? '和 Joi 聊聊…'
      : p.view === 'partner'
        ? '发给' + name(p.agent) + '…'
        : d.to
          ? '写给' + name(d.to) + '…'
          : d.member
            ? '补充给' + name(d.member) + '…'
            : !t || d.fresh
              ? '说说想完成的新任务…'
              : '接着聊，或补充要求…';
    const target = d.member || d.to;
    const hint = target
      ? '<div class="destination">' +
        (d.to ? icon('EnvelopeSimple') : icon('At')) +
        '<b>@' +
        esc(name(target)) +
        '</b><small>' +
        (d.to
          ? d.fresh || !t
            ? '群邮件 · 回信写入新任务'
            : '群邮件 · 回信写入当前任务'
          : d.fresh || !t
            ? '开启新任务'
            : '在当前任务中对话') +
        '</small>' +
        ib('unmention', 'X', '取消提及') +
        '</div>'
      : '';
    const modes = home
      ? btn(
          'routes',
          (s.route === 'auto' ? icon('Sparkle') + '自动' : esc(name(s.route))) + icon('CaretDown'),
          'send-dest',
          '选择消息去向',
        )
      : p.view === 'partner'
        ? ''
        : ib('who', 'At', '提及伙伴或群聊') +
          (!t || d.to
            ? ''
            : '<div class="compose-mode">' +
              tab('mode:follow', '续聊', !d.fresh) +
              tab('mode:new', icon('Plus') + '新任务', d.fresh) +
              '</div>');
    const extra = d.to
      ? ib('attach', 'Paperclip', '添加邮件附件') + '<input type="file" id="files" hidden multiple>'
      : home
        ? ib('plus', 'Plus', '更多发送选项')
        : p.view === 'partner'
          ? ''
          : ib('goal', 'Stack', '查看当前目标');
    const files = d.to ? mobile.mail.files(d) : '';
    return (
      '<div id="composer" class="' +
      (home ? 'for-joi' : 'for-group') +
      '">' +
      hint +
      files +
      '<div class="m-compose-box"><textarea id="draft" rows="1" placeholder="' +
      esc(placeholder) +
      '" aria-label="消息">' +
      esc(d.body) +
      '</textarea>' +
      '<div class="controls">' +
      extra +
      modes +
      '<span class="grow"></span>' +
      btn(
        'send',
        icon(d.to ? 'PaperPlaneTilt' : 'ArrowUp'),
        'm-send',
        d.to ? '发送群邮件' : '发送',
        'id="submit" ' + (s.offline || !d.body.trim() ? 'disabled' : ''),
      ) +
      '</div></div></div>'
    );
  }
  const cover = () =>
    '<div class="cover-art" role="img" aria-label="周刊第 07 期封面，编辑和插画师一起工作">' +
    '<div class="cover-number">07<span>灵感周刊</span></div><div><b>一起写作</b><span>人与 AI 的协作现场</span></div>' +
    '<div class="cover-team">' +
    face('lime', 59, 'done') +
    face('tangerine', 60) +
    '</div></div>';
  function taskRoles(t) {
    if (t.id === 'story')
      return [
        ['lime', '撰写协作故事', t.status],
        ['tangerine', '设计周刊封面', 'done'],
        ['rose', '安排周五发布', 'ready'],
      ];
    const list = t.assignments || [t.lead || s.groups[t.owner].members[0]];
    return list.map((id, i) => [id, i === 0 ? t.title : people[id][1], t.status]);
  }
  function partnerCard(t, [id, work, phase]) {
    const done = phase === 'done';
    const lines =
      phase === 'ready'
        ? '已记下你的补充，等正文和封面定稿后开始。'
        : t.id === 'story' && done
          ? '第一版用了暖黄色，手机上也能看清标题。'
          : done
            ? t.result
            : t.detail || '我在整理已有材料，核对这次要交付的内容。';
    const notes = t.messages.filter((m) => m.to === id && m.type === 'mention' && m.folded);
    return (
      '<div class="m-msg partner-msg">' +
      face(id, 32, done ? 'done' : 'idle') +
      '<div class="m-msg-body"><div class="author"><b>' +
      name(id) +
      '</b><span>' +
      people[id][1] +
      '</span></div>' +
      '<section class="m-card work-card">' +
      btn(
        'partner:' + id,
        '<span class="m-work-title"><b>' +
          esc(work) +
          '</b>' +
          badge(phase, status[phase]) +
          arrow() +
          '</span>' +
          (t.id === 'story' && done ? cover() : '<span class="work-lines">' + esc(lines) + '</span>'),
        'work-open',
        '查看' + name(id) + '的对话',
      ) +
      (notes.length
        ? '<details><summary>' +
          notes.length +
          ' 轮对话</summary>' +
          notes.map((n) => '<p>' + esc(n.text) + '</p><small>' + name(id) + ' · 已收到</small>').join('') +
          '</details>'
        : '') +
      '<div class="m-foot"><span class="work-buttons">' +
      (done ? btn('conclusion:' + id, '查看结论', 'm-primary compact') : '') +
      btn('mention:' + id, '@' + name(id), 'm-secondary compact') +
      '</span>' +
      showTime(t.completedAt || t.at || (done ? '09:40' : '09:39')) +
      '</div></section></div></div>'
    );
  }
  function dispatch(t) {
    const work = taskRoles(t);
    if (t.job) {
      const job = t.job,
        from = job.brief.from;
      const origin =
        name(from) +
        (job.brief.to === 'joi' ? ' · Joi 转交' : '') +
        (job.sources.length > 1 ? ' · 合并 ' + job.sources.length + ' 封' : '');
      return joi(
        '<section class="m-card dispatch mail-dispatch">' +
          btn(
            'return-letter',
            icon('EnvelopeSimple') + '<b class="grow">来自' + esc(origin) + '</b>' + arrow(),
            'm-by',
            '查看来信',
          ) +
          '<p>' +
          esc(job.sources.map((l) => l.body).join(' ')) +
          '</p><div class="m-foot">' +
          btn('goal', esc(name(work[0][0])) + '负责' + icon('CaretRight'), 'm-link') +
          showTime(t.at) +
          '</div></section>',
        true,
      );
    }
    return joi(
      '<section class="m-card dispatch"><div class="m-by">' +
        icon('ArrowsSplit') +
        ' Joi · 本次分工</div>' +
        '<p>' +
        esc(
          t.id === 'story'
            ? '小墨和小绘同时准备正文与封面，定稿后交给小播排期。'
            : work.map((m) => name(m[0])).join('、') + '负责' + t.title + '。',
        ) +
        '</p><div class="m-foot">' +
        btn('goal', '查看分工' + icon('CaretRight'), 'm-link') +
        showTime(t.at || '09:38') +
        '</div></section>',
      true,
    );
  }
  function taskFlow(t) {
    if (!t) return empty('从第一件事开始', '给这个群发条消息，伙伴们就能开工。', '', cluster(s.current.group, 74));
    if (t.request)
      return t.messages.map((m) => message(m, t)).join('') + (t.status === 'done' ? reportCard(t, false) : '');
    const job = t.job;
    const intro = job ? '' : '<div class="m-date">今天</div>' + bubble(t.prompt, t.at || '09:37');
    return (
      intro +
      dispatch(t) +
      taskRoles(t)
        .filter((r) => r[2] !== 'ready' || t.messages.some((m) => m.type === 'mention' && m.to === r[0]))
        .map((item) => partnerCard(t, item))
        .join('') +
      (t.status === 'question' || s.questions[t.id]?.answered ? question(t.id) : '') +
      (t.status === 'failed' ? errorCard(t.id) : '') +
      (t.status === 'paused'
        ? joi('<div class="m-bubble">这项任务已暂停。' + btn('resume:' + t.id, '继续任务', 'm-link') + '</div>', true)
        : '') +
      (t.status === 'done' || t.prior ? reportCard(t, false) : '') +
      t.messages.map((m) => message(m, t)).join('')
    );
  }
  function room() {
    const t = currentTask(),
      id = s.current.group,
      g = s.groups[id],
      list = listTasks(id);
    const head =
      '<header class="m-head room-head">' +
      back() +
      btn(
        'info',
        cluster(id, 36) +
          '<span><h1>' +
          esc(g.name) +
          '</h1><small>' +
          g.members.length +
          ' 位伙伴 ' +
          icon('CaretDown') +
          '</small></span>',
        'room-name',
        '群资料 · ' + g.name,
      ) +
      (s.legacy
        ? ''
        : btn(
            'mailbox:' + id,
            icon('EnvelopeSimple') + dot(signal(id)),
            'mi',
            '群邮箱' + mobile.signalText(signal(id)),
          )) +
      ib('tools', 'SquaresFour', '群工具') +
      '</header>';
    const tabs = !list.length
      ? ''
      : '<div class="m-taskbar"><div id="tasks">' +
        list
          .map((it) =>
            tab(
              'task:' + it.id,
              (it.job ? icon('EnvelopeSimple') : '<i class="task-mark ' + it.status + '"></i>') +
                '<span>' +
                esc(it.title) +
                '</span>',
              t?.id === it.id,
            ),
          )
          .join('') +
        '</div>' +
        ib('tasks', 'CaretDown', '全部任务') +
        '</div>';
    return (
      head + tabs + scroll(taskFlow(t), 'chat-flow group-flow') + (t?.job ? mobile.mail.jobBar(t.job) : '') + composer()
    );
  }

  function taskRow(t, where = 'list') {
    const active = t.id === s.current.task;
    const item = taskRoles(t)[0];
    return (
      '<div class="task-entry">' +
      row(
        where === 'activity' ? 'locate:' + t.id : 'task:' + t.id,
        where === 'activity' ? cluster(t.owner, 40) : t.job || t.request ? icon('EnvelopeSimple') : face(item[0], 32),
        t.title,
        (where === 'activity' ? name(t.owner) + ' · ' : '') + status[t.status],
        active ? icon('Check') : '',
      ) +
      (where === 'list' ? ib('task-menu:' + t.id, 'DotsThree', '管理' + t.title) : arrow()) +
      '</div>'
    );
  }
  function activity() {
    const tasks = validGroups().flatMap(listTasks);
    const section = (title, items) =>
      items.length ? '<h3>' + title + '<small>' + items.length + '</small></h3>' + items.join('') : '';
    return (
      titleBar('全部动态') +
      scroll(
        section('等你处理', [
          ...(!s.questions.home.answered ? [row('locate:home', joiArt(40), '投票结果发给谁？', 'Joi · 等你回答')] : []),
          ...tasks.filter((t) => ['question', 'failed'].includes(t.status)).map((t) => taskRow(t, 'activity')),
        ]) +
          section(
            '进行中',
            tasks.filter((t) => t.status === 'running').map((t) => taskRow(t, 'activity')),
          ) +
          section(
            '最近完成',
            tasks.filter((t) => t.status === 'done').map((t) => taskRow(t, 'activity')),
          ),
        'm-pad activity-list',
      )
    );
  }

  function goal(t) {
    if (!t) return empty('还没有任务', '发出第一条需求后，分工会显示在这里。');
    if (t.request) {
      const l = t.request;
      return (
        '<div class="goal-intro">' +
        badge(t.status, status[t.status]) +
        '<h2>' +
        esc(t.title) +
        '</h2></div>' +
        row(
          'read:' + l.id + ':' + l.from,
          cluster(l.to, 36),
          name(l.to),
          t.delivered ? '回信已写入任务' : l.job ? '正在处理邮件' : '已发出，等待回信',
        ) +
        (t.delivered ? btn('report:' + t.id, '查看报告', 'm-primary full') : '')
      );
    }
    const roles = taskRoles(t);
    const entry = ([id, label, state]) =>
      row('partner:' + id, face(id, 36), name(id), label, badge(state, status[state]));
    const later = roles.filter((r) => r[2] === 'ready');
    return (
      '<div class="goal-intro">' +
      badge(t.status, status[t.status]) +
      '<h2>' +
      esc(t.title) +
      '</h2><p>' +
      esc(t.id === 'story' ? '完成正文、封面和周五的发布安排。' : t.prompt) +
      '</p></div>' +
      '<section class="branch">' +
      roles
        .filter((r) => r[2] !== 'ready')
        .map(entry)
        .join('') +
      '</section>' +
      (later.length
        ? '<div class="branch-stem"></div><section class="branch ready">' + later.map(entry).join('') + '</section>'
        : '') +
      (t.replies.length
        ? '<h3>群邮件</h3>' +
          t.replies
            .map((id) => {
              const l = s.mail.letters.find((m) => m.id === id);
              return row(
                'read:' + id + ':' + t.owner,
                icon('EnvelopeSimple'),
                l?.subject || '回信',
                '已写入任务上下文',
              );
            })
            .join('')
        : '') +
      (t.status === 'done' ? btn('report:' + t.id, '查看报告', 'm-primary full') : '') +
      (t.status === 'running' ? btn('stop:' + t.id, '停止这项任务', 'm-link full m-danger') : '')
    );
  }
  function handoff(t, id) {
    if (t.formatted) return '<h2>' + esc(t.title) + '</h2>' + mobile.mail.markdown(t.formatted);
    if (t.id === 'story' && id === 'tangerine')
      return (
        cover() +
        '<h2>封面 · 一起写作</h2><p>把两位创作者放在标题右边，缩略图里也能看清他们的分工。</p><h3>已交付两个尺寸</h3><ul><li>竖版封面，适合邮件正文。</li><li>横版配图，适合订阅页。</li></ul>'
      );
    return '<h2>' + esc(t.title) + '</h2><p>' + esc(t.result) + '</p>' + (t.id === 'poll' ? resultBars() : '');
  }
  function partner(conclusion = false) {
    const t = currentTask(),
      id = s.current.agent,
      who = name(id);
    const role = taskRoles(t).find((r) => r[0] === id) || [id, t.title, t.status];
    const header =
      '<header class="m-head room-head">' +
      back() +
      face(id, 36) +
      '<div class="grow"><h1>' +
      who +
      '</h1><small>' +
      esc(conclusion ? '本次结论' : role[1]) +
      '</small></div>' +
      badge(role[2], status[role[2]]) +
      '</header>';
    if (conclusion)
      return (
        header +
        scroll('<article class="md">' + handoff(t, id) + '</article>', 'm-pad') +
        '<div class="m-actions">' +
        btn('partner:' + id, '伙伴对话', 'm-secondary') +
        btn('target:' + id, '@' + who, 'm-primary') +
        '</div>'
      );
    const records = t.messages.filter((m) => m.type === 'mention' && m.to === id);
    const tool =
      role[2] === 'ready'
        ? ''
        : '<details class="tool-log"><summary>' +
          icon('CheckCircle') +
          ' 已读取 2 份资料 ' +
          icon('CaretDown') +
          '</summary>' +
          '<div>周刊简报.md <small>读取完成</small></div><div>读者反馈.csv <small>读取完成</small></div></details>';
    const work =
      role[2] === 'ready'
        ? '前序交付后开始排期。'
        : role[2] === 'done'
          ? '已交付本轮结果。'
          : t.detail || '我正在整理相关资料，确认交接要求。';
    const writing = t.id === 'story' && id === 'lime';
    const assignment = writing ? '把三份访谈写成一篇周刊。用一个真实片段，讲清楚编辑和设计师怎么协作。' : role[1];
    const excerpt = writing
      ? '<section class="m-card excerpt"><div class="m-by">' +
        icon('FileText') +
        ' 正在写 · 开场</div>' +
        '<h2>从一句「这版可以画了」开始</h2><p>周三下午，编辑把初稿发了过来。封面还没动笔，小绘却先圈起文中两个互相矛盾的词。</p>' +
        '<div class="m-foot"><small>小墨 · 初稿</small>' +
        showTime('09:40') +
        '</div></section>'
      : '';
    return (
      header +
      scroll(
        '<div class="m-date">本次分工</div>' +
          joi('<div class="m-bubble">' + esc(assignment) + showTime(t.at || '09:38') + '</div>', true) +
          tool +
          '<div class="m-msg">' +
          face(id, 32) +
          '<div class="m-bubble">' +
          esc(work) +
          showTime(t.completedAt || t.at || '09:39') +
          '</div></div>' +
          excerpt +
          (role[2] === 'done' ? '<article class="m-card md">' + handoff(t, id) + '</article>' : '') +
          records
            .map(
              (m) =>
                bubble(m.text, m.at) +
                '<div class="m-msg">' +
                face(id, 30) +
                '<div class="m-bubble">收到，我会把这一点也考虑进去。' +
                showTime(m.at) +
                '</div></div>',
            )
            .join(''),
        'chat-flow',
      ) +
      composer()
    );
  }
  const fileRow = (file, meta = '') =>
    '<div class="file-row">' +
    icon('FileText') +
    '<span class="grow">' +
    esc(file) +
    '</span><small>' +
    esc(meta) +
    '</small></div>';
  function report() {
    const t = currentTask(),
      poll = t.id === 'poll',
      latest = s.selectedReport === (t.versions || 1);
    return (
      titleBar('完成报告', ib('export', 'Export', '导出报告')) +
      scroll(
        '<div class="m-versions">' +
          Array.from({ length: t.versions || 1 }, (_, i) => (t.versions || 1) - i)
            .slice(0, 99)
            .map((v) => tab('version:' + v, '第 ' + v + ' 版', s.selectedReport === v))
            .join('') +
          '</div>' +
          groupLink(t) +
          '<article class="md"><h2>' +
          esc(t.title) +
          '</h2>' +
          (t.formatted
            ? mobile.mail.markdown(t.formatted)
            : '<p>' + esc(poll && !latest ? '首轮收到 92 份回复，51 位读者选了 AI 协作。' : t.result) + '</p>') +
          (poll && latest
            ? resultBars() +
              '<h3>从一次交接开始</h3><p>把同一份初稿交给编辑和设计师。记录他们在哪里用了 AI，在哪里亲自改动，再展示定稿。</p>' +
              '<blockquote>我想知道，一张封面是怎样跟一篇文章一起长出来的。</blockquote><h3>投票明细</h3>' +
              '<div class="table-x" tabindex="0"><table><thead><tr><th>选题</th><th>票数</th><th>占比</th><th>首选形式</th></tr></thead><tbody>' +
              '<tr><td>AI 协作</td><td>76</td><td>59.4%</td><td>采访</td></tr><tr><td>创作工具</td><td>33</td><td>25.8%</td><td>教程</td></tr><tr><td>其他</td><td>19</td><td>14.8%</td><td>短评</td></tr></tbody></table></div>'
            : '') +
          '<h3>交付文件</h3>' +
          fileRow(poll ? '选题投票.csv' : t.title + '.md', '电脑端可打开') +
          '</article>',
        'm-pad',
      )
    );
  }

  function newGroup() {
    const g = s.newGroup;
    return (
      titleBar('新建群聊') +
      scroll(
        '<div class="new-intro">' +
          joiArt(65, 'ready') +
          '<h2>想让大家一起做什么？</h2></div>' +
          '<div class="new-box"><textarea id="brief" rows="4" aria-label="群聊用途" placeholder="比如，帮我每周把会议纪要整理成待办，列出负责人和截止时间。">' +
          esc(g.body) +
          '</textarea>' +
          btn(
            'pick-people',
            icon('UserPlus') + (g.people.length ? g.people.map(name).join('、') : '指定伙伴'),
            'm-link',
          ) +
          '</div>' +
          '<div class="preset-heading"><h3>试试这些场景</h3>' +
          btn('presets', '全部 12 个' + icon('CaretRight'), 'm-link') +
          '</div>' +
          ['editorial', 'meeting', 'travel'].map(presetRow).join('') +
          '<p class="m-note">建好后再发第一条任务。需要绑定工作目录时，在电脑端选择。</p>',
        'm-pad',
      ) +
      '<div class="m-actions">' +
      btn(
        'create',
        '创建群聊' + icon('ArrowRight'),
        'm-primary full',
        '',
        g.body.trim() && !s.offline ? '' : 'disabled',
      ) +
      '</div>'
    );
  }
  function presetRow(key) {
    const p = s.scenes[key];
    return row('preset:' + key, face(p.members[0], 36), p.name, p.members.map(name).join('、') + ' · ' + p.hint);
  }
  function archive() {
    const tasks = Object.values(s.tasks).filter((t) => t.archived && !t.deleted);
    const rooms = Object.entries(s.groups).filter(([, g]) => g.archived && !g.deleted);
    const list =
      s.archiveTab === 'tasks'
        ? tasks.map((t) => row('restore-task:' + t.id, cluster(t.owner, 34), t.title, name(t.owner), '恢复'))
        : rooms.map(([id, g]) =>
            row('restore-group:' + id, cluster(id, 36), g.name, g.members.length + ' 位伙伴', '恢复'),
          );
    return (
      titleBar('归档') +
      '<div class="m-filter">' +
      tab('archive-tab:tasks', '任务', s.archiveTab === 'tasks') +
      tab('archive-tab:groups', '群聊', s.archiveTab === 'groups') +
      '</div>' +
      scroll(list.join('') || empty('暂无归档', '归档后可以在这里恢复。'), 'm-pad')
    );
  }
  return {
    home,
    groups,
    groupRows,
    room,
    draft,
    taskRoles,
    taskRow,
    activity,
    goal,
    partner,
    report,
    newGroup,
    presetRow,
    archive,
    fileRow,
  };
})();
