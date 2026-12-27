/* global mobile,mobileChat */
'use strict';

(() => {
  const { s, $, icon, currentGroup, currentTask, name, validGroups, stamp, mail, studio, btn } = mobile;
  const c = mobileChat;
  const screen = $('#screen'),
    sheet = $('#sheet');
  const rootViews = ['home', 'groups', 'mail'];
  const osTheme = matchMedia('(prefers-color-scheme: dark)');
  let toastTimer, focusReturn, foldTimeout;
  const sceneUrl = () => location.hash.slice(1) || 'home';
  const isRoot = () => rootViews.includes(s.current.view) && !s.current.scoped;
  const sceneName = () => (s.current.job ? 'mailtask' : s.current.view);
  const ownerMail = (owner) => ({ view: 'mail', scoped: true, owner });
  const letterPage = (m, owner) => ({ view: 'letter', letter: m.id, owner });
  const jobPage = (letter) => ({ ...currentGroup(letter.job.group, letter.job.id), letter: letter.id, job: true });
  const allowed = (task) => task && !task.archived && !task.job?.hidden && s.available(task.owner);
  const slugs = new Set(['pair', 'home', 'groups', 'mail', 'more', 'activity', 'connection', 'new', 'archive']);
  function notify(message) {
    const el = $('#toast');
    el.textContent = message;
    el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      el.hidden = true;
    }, 2300);
  }
  function remember() {
    const p = s.current;
    if (!p.view) return;
    const el = $('#feed');
    if (el) {
      const tail = el.scrollHeight - el.clientHeight - el.scrollTop;
      s.positions[posKey(p)] = el.classList.contains('chat-flow') && tail < 16 ? 'end' : el.scrollTop;
    }
    if (p.view === 'mail') {
      p.filters = { owner: s.owner, folder: s.folder, term: s.mailSearch };
      if (!p.scoped) s.globalBox = { owner: s.owner, folder: s.folder, mailSearch: s.mailSearch };
    }
  }
  function posKey(p) {
    return [p.view, p.task || p.group, p.letter, p.agent, p.view === 'mail' ? s.owner + '-' + s.folder : ''].join('/');
  }
  // Keep a single browser back step while the prototype has an internal return path.
  function reserveBack() {
    if (window.top !== window || history.state?.inner) return;
    if (sheet.open || s.pages.length) history.pushState({ mobile: true, inner: true }, '', location.href);
  }
  function replace(p, save = true) {
    if (save) remember();
    close(false);
    if (p.view === 'group') {
      if (!s.available(p.group)) p = { view: 'groups' };
      else if (!allowed(s.tasks[p.task])) p = currentGroup(p.group);
      if (p.view === 'group') s.groups[p.group].current = p.task;
    }
    if (p.view === 'mail' && p.filters) {
      s.owner = p.filters.owner;
      s.folder = p.filters.folder;
      s.mailSearch = p.filters.term;
    }
    s.current = p;
    s.scene = sceneName();
    reserveBack();
    render();
  }
  function go(p) {
    remember();
    s.pages.push(s.current);
    replace(p, false);
  }
  function root(view) {
    remember();
    s.pages = [];
    if (view === 'mail' && s.globalBox) Object.assign(s, s.globalBox);
    replace({ view }, false);
  }
  function close(refocus = true) {
    if (sheet.open) sheet.close();
    sheet.replaceChildren();
    s.panel = null;
    if (refocus && focusReturn?.isConnected) focusReturn.focus({ preventScroll: true });
  }
  function show(key, id) {
    if (key === 'goal' && !currentTask()) {
      notify('发出第一条任务后就可以查看目标。');
      return;
    }
    if (!sheet.open) focusReturn = document.activeElement;
    s.panel = { key, id };
    sheet.innerHTML = mobile.panels(key, id);
    if (!sheet.open) sheet.showModal();
    reserveBack();
    $('.sheet-inner').scrollTop = 0;
    $('#sheet-title').setAttribute('tabindex', '-1');
    $('#sheet-title').focus({ preventScroll: true });
  }
  function back() {
    if (sheet.open) {
      close();
      return;
    }
    if (s.current.view === 'compose') {
      mail.save();
      if (s.compose?.body || s.compose?.subject || s.compose?.files.length) notify('已存入草稿');
      s.compose = null;
    }
    const dest = s.pages.pop();
    if (dest) replace(dest);
    else if (s.current.view === 'group') root('groups');
    else root('home');
  }
  function theme(value) {
    s.theme = value;
    document.body.classList.toggle('dark', value === 'dark' || (value === 'auto' && osTheme.matches));
    studio.render();
  }
  function fit() {
    const input = $('#draft');
    if (!input) return;
    input.style.height = 'auto';
    input.style.height = Math.min(122, Math.max(26, input.scrollHeight)) + 'px';
    $('#submit').disabled = !input.value.trim() || s.offline;
  }
  function render(chase = false) {
    const p = s.current;
    const active = document.activeElement;
    const anchor = posKey(p);
    const writing =
      screen.dataset.anchor === anchor &&
      screen.contains(active) &&
      active.matches('textarea,input:not([type=file])') &&
      active.id;
    const caret = writing ? [active.selectionStart, active.selectionEnd, active.scrollTop] : null;
    screen.dataset.anchor = anchor;
    const builders = {
      home: c.home,
      groups: c.groups,
      group: c.room,
      partner: () => c.partner(),
      conclusion: () => c.partner(true),
      report: c.report,
      new: c.newGroup,
      activity: c.activity,
      archive: c.archive,
      connection: mobile.connection,
      pair: mobile.pairing,
      more: mobile.more,
      mail: mail.mailbox,
      compose: mail.compose,
      letter: mail.letter,
      loading: () =>
        mobile.titleBar('正在同步') +
        '<div class="skeleton" aria-label="正在获取最近对话">' +
        '<i></i><i></i><i></i><i></i></div>' +
        btn('scene:home', '完成演示同步', 'm-link'),
    };
    screen.dataset.view = p.view;
    const warning =
      s.offline && !['pair', 'connection'].includes(p.view)
        ? '<div class="offline-note">' +
          icon('WifiSlash') +
          '连接已断开 · 草稿已保留' +
          btn('reconnect', '重新连接', 'm-link') +
          '</div>'
        : '';
    screen.innerHTML = warning + builders[p.view]() + (isRoot() ? mobile.bottom() : '');
    studio.render();
    fit();
    const el = $('#feed'),
      pos = s.positions[posKey(p)];
    if (el)
      el.scrollTop =
        chase || pos === 'end' || (pos === undefined && el.classList.contains('chat-flow'))
          ? el.scrollHeight
          : pos || 0;
    if (caret) {
      const input = document.getElementById(writing);
      if (input) {
        input.focus({ preventScroll: true });
        if (caret[0] !== null) input.setSelectionRange(caret[0], caret[1]);
        input.scrollTop = caret[2];
      }
    }
    const on = $('#tasks [aria-pressed="true"]');
    if (on) {
      const holder = $('#tasks');
      if (on.offsetLeft + on.offsetWidth > holder.clientWidth)
        holder.scrollLeft = on.offsetLeft - holder.offsetLeft - 12;
    }
    clearTimeout(foldTimeout);
    const records = currentTask()?.messages.filter((m) => m.type === 'mention' && !m.folded);
    if (p.view === 'group' && records?.length)
      foldTimeout = setTimeout(function fold() {
        if (
          document.hidden ||
          sheet.open ||
          window.getSelection()?.toString() ||
          $('#draft') === document.activeElement
        ) {
          foldTimeout = setTimeout(fold, 1000);
          return;
        }
        remember();
        records.forEach((m) => {
          m.folded = true;
        });
        render();
      }, 6000);
  }
  function startScene(key) {
    close(false);
    $('#toast').hidden = true;
    s.blank = false;
    s.offline = false;
    s.legacy = false;
    s.error = false;
    s.ask = false;
    const p = s.tasks.copy;
    if (p.status === 'question' && !s.questions.copy.answered) p.status = 'running';
    s.pages = [];
    let next = { view: 'home' };
    const story = { ...currentGroup('weekly', 'story') };
    if (slugs.has(key)) next = { view: key };
    if (key === 'home') s.positions['home////'] = 'end';
    if (key === 'offline') s.offline = true;
    if (key === 'error') s.error = true;
    if (key === 'ask') {
      s.ask = true;
      s.questions.home.answered = '';
    }
    if (key === 'empty') s.blank = true;
    if (key === 'loading') next = { view: 'loading' };
    if (key === 'group' || key === 'goal') next = story;
    if (key === 'groupask') {
      p.status = 'question';
      s.questions.copy.answered = '';
      next = currentGroup('weekly', 'copy');
    }
    if (key === 'partner') next = { view: 'partner', task: 'story', group: 'weekly', agent: 'lime' };
    if (key === 'report') {
      next = { view: 'report', task: 'poll', group: 'research' };
      s.selectedReport = 2;
    }
    if (['mail', 'legacy', 'compose', 'letter', 'mailtask'].includes(key)) {
      s.owner = 'all';
      s.folder = 'inbox';
      s.mailSearch = '';
      s.globalBox = null;
      next = { view: 'mail' };
    }
    if (key === 'legacy') s.legacy = true;
    if (key === 'compose') {
      mail.start('joi');
      next = { view: 'compose' };
    }
    if (key === 'letter' || key === 'mailtask') {
      next = letterPage(s.external, 'joi');
      mailRead(s.external, 'joi');
      if (key === 'mailtask') {
        s.pages.push({ view: 'mail' }, next);
        s.mail.open(s.external);
        next = jobPage(s.external);
      }
    }
    if (!s.pages.length && !rootViews.includes(next.view) && !['pair', 'loading'].includes(key)) {
      if (['partner', 'group', 'goal', 'groupask'].includes(key)) s.pages.push({ view: 'groups' });
      else s.pages.push({ view: ['letter', 'compose'].includes(key) ? 'mail' : key === 'new' ? 'groups' : 'home' });
      if (key === 'partner') s.pages.push(story);
    }
    if (window.top === window) history.replaceState({ mobile: true, inner: !!history.state?.inner }, '', '#' + key);
    replace(next, false);
    s.scene = key;
    studio.render();
    if (key === 'goal') show('goal');
  }
  function reset() {
    const old = s.theme || 'auto';
    Object.assign(s, {
      positions: {},
      theme: old,
      plans: { notes: { target: 'notes', label: '整理本周会议', at: '16:00', text: '整理这周的会议纪要和剩余事项。' } },
      globalBox: null,
      compose: null,
      panel: null,
      current: {},
    });
    mail.update();
    // Seeded mail predates the two editorial tasks, incoming mail is prepended by the shared clock.
    const weekly = s.groups.weekly;
    weekly.tasks.sort((a, b) => Number(!!s.tasks[a].job) - Number(!!s.tasks[b].job));
  }

  function newTask(owner, prompt) {
    const guess = Array.from(prompt.trim().replace(/[。！？].*$/su, ''))
      .slice(0, 12)
      .join('');
    const id = 'local' + s.nextId++,
      title = guess || '新任务';
    const t = s.add(id, owner, title, 'running', prompt, '已将要求整理成稿。', { at: stamp() });
    s.groups[owner].current = id;
    s.groups[owner].time = stamp();
    return t;
  }
  function createGroup() {
    const d = s.newGroup;
    if (!d.body.trim() || s.offline) return;
    const preset = s.scenes[d.preset];
    const found = preset || Object.values(s.scenes).find((v) => v.matches?.test(d.body));
    const members = d.people.length ? d.people : found?.members || ['lime'];
    const title = preset?.name || found?.group || Array.from(d.body.trim()).slice(0, 8).join('');
    let id = validGroups().find(
      (k) =>
        name(k) === title &&
        members.length === s.groups[k].members.length &&
        s.groups[k].members.every((m) => members.includes(m)),
    );
    if (!id) {
      id = 'group' + s.nextId++;
      s.groups[id] = { name: title, members: [...members], time: stamp(), tasks: [], summary: '还没有任务' };
    }
    s.newGroup = { body: '', people: [] };
    s.search = '';
    s.groupFilter = 'all';
    if (s.pages.at(-1)?.view !== 'groups') s.pages.push({ view: 'groups' });
    replace(currentGroup(id));
  }
  function send() {
    const p = s.current,
      d = c.draft();
    if (!d.body.trim() || s.offline) return;
    const at = stamp(),
      body = d.body.trim(),
      t = currentTask();
    if (p.view === 'home') {
      s.history.push({ text: body, at });
      const match =
        s.route !== 'auto'
          ? s.route
          : validGroups().find((k) => body.includes(name(k))) ||
            (/(周刊|发稿|文案|编辑|封面)/u.test(body) ? 'weekly' : /投票|调研/u.test(body) ? 'research' : '');
      if (match && s.available(match)) {
        const task = newTask(match, body);
        s.history.push({ type: 'sent', task: task.id, at, text: '我已交给' + name(match) + '，进度会同步到这里。' });
      } else {
        const m = { type: 'preparing', at };
        s.history.push(m);
        setTimeout(() => {
          if (!s.history.includes(m)) return;
          m.type = 'joi';
          m.text = /你好|嗨/u.test(body)
            ? '你好，我在。今天想先处理哪件事？'
            : '需要我交给哪个群？你可以点输入框下的「自动」选择。';
          if (s.current.view === 'home' && !sheet.open) {
            remember();
            render();
          }
        }, 1200);
      }
      s.route = 'auto';
      d.body = '';
      render(true);
      return;
    }
    if (d.to) {
      if (!s.available(d.to)) {
        notify('收件群不可用，请重新选择。');
        return;
      }
      const source = d.fresh || !t ? newTask(p.group, body) : t;
      const l = s.mail.send({
        from: p.group,
        to: d.to,
        subject: Array.from(body).slice(0, 14).join(''),
        body,
        stamp: at,
        files: d.files,
        origin: { taskId: source.id },
      });
      source.messages.push({ type: 'mail', letter: l, at });
      if (source.job) s.mail.keep(source.job);
      Object.assign(d, { body: '', to: '', files: [], fileError: '' });
      if (source !== t) {
        source.request = l;
        delete s.options[p.task];
        replace(currentGroup(p.group, source.id));
      } else render(true);
      notify('邮件已发送');
      return;
    }
    if (d.fresh || !t) {
      const task = newTask(p.group, body);
      if (d.member) {
        task.lead = d.member;
        task.prompt = '@' + name(d.member) + ' ' + body;
      }
      delete s.options[p.task];
      d.body = '';
      d.member = '';
      replace(currentGroup(p.group, task.id));
      return;
    }
    if (t.job) s.mail.keep(t.job);
    if (['done', 'paused', 'failed'].includes(t.status)) {
      t.prior = t.status === 'done';
      t.status = 'running';
      t.detail = '正在根据你刚才的补充继续处理。';
    }
    const target = p.view === 'partner' ? p.agent : d.member;
    if (target) {
      if (!c.taskRoles(t).some(([agent]) => agent === target)) {
        t.assignments = [...c.taskRoles(t).map(([agent]) => agent), target];
      }
      t.messages.push({ type: 'mention', to: target, text: body, at });
    } else {
      t.messages.push(
        { type: 'user', text: body, at },
        { type: 'joi', text: t.prior ? '我会基于上一次的结果继续处理。' : '收到，已经补到这项任务里。', at },
      );
    }
    d.body = '';
    d.member = '';
    render(true);
  }
  function confirm(key) {
    const q = s.questions[key];
    const answer = [q.options[q.choice], q.extra?.trim()].filter(Boolean).join(' · ');
    if (!answer || q.answered || s.offline) return;
    q.answered = answer;
    if (key === 'home')
      s.history.push({ type: 'sent', task: 'story', text: '好的，我会把投票结果一并带给编辑部。', at: stamp() });
    else {
      const t = s.tasks[key];
      if (t.job) s.mail.keep(t.job);
      t.status = 'running';
      t.messages.push({ type: 'joi', text: '收到，已把答案交给' + name(t.lead) + '继续处理。', at: stamp() });
    }
    render(true);
  }
  function mailRead(m, owner) {
    if (m.to === owner) s.mail.read(m);
  }
  function openMail(owner) {
    s.globalBox ??= { owner: s.owner, folder: s.folder, mailSearch: s.mailSearch };
    s.owner = owner;
    s.folder = 'inbox';
    s.mailSearch = '';
    go(ownerMail(owner));
  }
  function returnMail(job) {
    const l = mail.get(s.current.letter) || job.brief;
    if (s.pages.at(-1)?.view === 'letter') back();
    else {
      mailRead(l, l.to);
      replace(letterPage(l, l.to));
    }
  }
  function demo(kind) {
    close();
    if (kind === 'reset') {
      location.reload();
      return;
    }
    if (kind === 'theme') {
      theme(document.body.classList.contains('dark') ? 'light' : 'dark');
      return;
    }
    remember();
    if (kind === 'offline') {
      s.offline = !s.offline;
      s.scene = s.offline ? 'offline' : sceneName();
    }
    if (kind === 'check') {
      const count = s.mail.jobs.length;
      mail.sync(s.mail.next);
      const jobs = s.mail.jobs.length - count;
      notify(jobs ? '已派发 ' + jobs + ' 项邮件任务' : '已完成本轮收信检查');
    }
    if (kind === 'finish') {
      const n = mail.finish();
      notify(n ? '已完成 ' + n + ' 项任务并回信' : '目前没有待交付的邮件任务');
    }
    if (kind === 'expire') {
      mail.sync(s.mail.now + 300000);
      notify('演示时间已推进 5 分钟');
    }
    const t = currentTask();
    if (t?.job?.hidden && ['group', 'partner', 'conclusion', 'report'].includes(s.current.view)) {
      replace(currentGroup(t.owner), false);
    } else render();
  }
  function removeFromGroup(op, id) {
    const group = op.endsWith('-group'),
      owner = s.current.group;
    const item = group ? s.groups[owner] : s.tasks[id];
    item.archived = true;
    item.deleted = op.startsWith('delete');
    close();
    if (group) {
      if (s.route === owner) s.route = 'auto';
      root('groups');
    } else replace(currentGroup(owner));
    notify(item.deleted ? '已删除' : '已归档');
  }

  const panels = new Set([
    'diag',
    'index',
    'plus',
    'routes',
    'presets',
    'pick-people',
    'who',
    'goal',
    'info',
    'tools',
    'tasks',
    'task-menu',
    'workspace',
    'export',
    'schedule',
    'plan-room',
    'people',
    'bio',
    'rename-group',
    'rename-task',
    'remove-task',
    'remove-group',
    'stop',
    'appearance',
    'owners',
    'recipients',
    'senders',
    'drop-draft',
  ]);
  function act(command) {
    const [a, id, sub] = command.split(':');
    const p = s.current,
      t = currentTask(),
      g = s.groups[p.group];
    const l = mail.get(p.letter),
      job = t?.job || l?.job;
    if (panels.has(a)) return show(a, id);
    switch (a) {
      case 'demo':
        return demo(id);
      case 'scene':
        return startScene(id);
      case 'back':
        return back();
      case 'close':
        return close();
      case 'root':
        return root(id);
      case 'activity':
      case 'archive':
      case 'connection':
      case 'more':
        return go({ view: a });
      case 'pair':
        if (id === 'open') return go({ view: 'pair' });
        if (id !== 'connect') return show(id);
        if ($('#pair-code') && $('#pair-code').value.trim() !== 'DEMO') {
          $('#pair-error').textContent = '原型仅接受演示码 DEMO。';
          return;
        }
        s.offline = false;
        root('home');
        notify('已连接书房电脑');
        return;
      case 'reconnect':
        s.offline = false;
        close();
        s.scene = sceneName();
        render();
        notify('已重新连接');
        return;
      case 'theme':
        theme(id);
        close();
        return;
      case 'filter':
        s.groupFilter = id;
        render();
        return;
      case 'room':
      case 'report-task': {
        const next = a === 'room' ? currentGroup(id, sub) : currentGroup(s.tasks[id].owner, id);
        if (!s.available(next.group)) {
          notify('该群已归档');
          return;
        }
        if (sub || a === 'report-task') delete s.options[next.task];
        return go(next);
      }
      case 'task':
        return replace(currentGroup(p.group, id));
      case 'mode':
      case 'new-task':
        close();
        s.options[p.task] = id || 'new';
        render();
        $('#draft').focus();
        return;
      case 'route':
        s.route = id;
        close();
        render();
        $('#draft').focus();
        return;
      case 'send':
        return send();
      case 'target':
      case 'mention':
      case 'to':
      case 'unmention': {
        const inTask = a === 'target' || (a === 'mention' && !s.panel);
        close();
        if (a === 'target') back();
        if (inTask) delete s.options[p.task];
        const d = c.draft();
        d.to = a === 'to' ? id : '';
        d.member = a === 'mention' || a === 'target' ? id : '';
        if (!d.to) {
          d.files = [];
          d.fileError = '';
        }
        render();
        $('#draft').focus();
        return;
      }
      case 'locate':
        if (id === 'home') {
          s.ask = true;
          go({ view: 'home' });
        } else go(currentGroup(s.tasks[id].owner, id));
        $('[data-question="' + id + '"]')?.scrollIntoView({ block: 'center' });
        return;
      case 'answer':
        s.questions[id].choice = Number(sub);
        remember();
        render();
        return;
      case 'confirm':
        return confirm(id);
      case 'retry':
        s.error = false;
        if (id === 'home')
          s.history.push({ type: 'sent', task: 'story', text: '已恢复，原来的工作仍在灵感周刊。', at: stamp() });
        else s.tasks[id].status = 'running';
        render(true);
        return;
      case 'report': {
        const selected = s.tasks[id];
        s.selectedReport = selected.versions || 1;
        return go({ view: 'report', group: selected.owner, task: id });
      }
      case 'version':
        s.selectedReport = Number(id);
        render();
        return;
      case 'format':
        close();
        notify('演示导出 · ' + id.toUpperCase() + '，未写入文件');
        return;
      case 'partner':
      case 'conclusion':
        return go({ ...p, view: a, agent: id });
      case 'new-group':
        return go({ view: 'new' });
      case 'preset': {
        const scene = s.scenes[id];
        s.newGroup = { preset: id, body: scene.example, people: [...scene.members] };
        close();
        render();
        return;
      }
      case 'pick': {
        const members = s.newGroup.people;
        if (members.includes(id)) members.splice(members.indexOf(id), 1);
        else members.push(id);
        const offset = $('.sheet-inner').scrollTop;
        show('pick-people');
        $('.sheet-inner').scrollTop = offset;
        return;
      }
      case 'create':
        createGroup();
        return;
      case 'resume':
        s.tasks[id].status = 'running';
        render();
        notify('已继续当前任务');
        return;
      case 'stop-now':
        close();
        s.tasks[id].status = 'paused';
        render();
        notify('已停止当前任务');
        return;
      case 'plan':
        s.editing =
          id === 'new'
            ? {}
            : { ...s.editing, label: $('#entry').value, at: $('#plan-time').value, text: $('#plan-text').value };
        return show('plan');
      case 'plan-task':
        if (s.panel?.key === 'schedule') s.editing = {};
        return show('edit-plan', id);
      case 'edit-plan':
        s.editing = { ...s.plans[id], id };
        return show('edit-plan', s.editing.target);
      case 'save-plan': {
        const key = s.editing?.id || (s.plans[id] ? 'plan' + s.nextId++ : id);
        s.plans[key] = {
          target: id,
          label: $('#entry').value.trim() || '每周进展',
          at: $('#plan-time').value,
          text: $('#plan-text').value,
        };
        close();
        notify('演示计划已保存');
        return;
      }
      case 'save-group':
      case 'save-task': {
        const value = $('#entry').value.trim();
        if (!value) {
          $('#entry').focus();
          return;
        }
        if (a === 'save-group') g.name = value;
        else s.tasks[id].title = value;
        close();
        render();
        return;
      }
      case 'archive-group':
      case 'archive-task':
      case 'delete-group':
      case 'delete-task':
        return removeFromGroup(a, id);
      case 'archive-tab':
        s.archiveTab = id;
        render();
        return;
      case 'restore-group':
        s.groups[id].archived = false;
        render();
        notify('已恢复群聊');
        return;
      case 'restore-task':
        s.tasks[id].archived = false;
        render();
        notify('已恢复任务');
        return;
      case 'mailbox':
        return openMail(id);
      case 'owner':
        s.owner = id;
        s.folder = 'inbox';
        s.mailSearch = '';
        close();
        render();
        return;
      case 'folder':
        s.folder = id;
        s.mailSearch = '';
        render();
        return;
      case 'write-joi':
      case 'write':
      case 'reply': {
        const from = a === 'write-joi' ? 'joi' : p.view === 'letter' ? p.owner : s.owner;
        mail.start(from, a === 'reply' ? l.from : '', a === 'reply' ? l : null);
        return go({ view: 'compose' });
      }
      case 'edit-draft': {
        const d = s.mailDrafts.find((m) => m.id === id);
        s.compose = { ...d, files: [...d.files] };
        return go({ view: 'compose' });
      }
      case 'sender':
        if (s.compose.from !== id) {
          mail.save();
          mail.start(id);
        }
        close();
        render();
        return;
      case 'recipient':
        s.compose.to = id;
        close();
        render();
        $('#mail-subject').focus();
        return;
      case 'discard':
        s.mailDrafts = s.mailDrafts.filter((m) => m.id !== s.compose.id);
        s.compose = null;
        close();
        back();
        return;
      case 'attach':
        $('#files').click();
        return;
      case 'remove-file': {
        const d = p.view === 'compose' ? s.compose : c.draft();
        d.files.splice(Number(id), 1);
        d.fileError = '';
        render();
        return;
      }
      case 'post': {
        if (!mail.post()) return;
        while (['mail', 'letter'].includes(s.pages.at(-1)?.view)) s.pages.pop();
        replace({ view: 'mail', scoped: !!s.pages.length }, false);
        notify('已发送，回信会出现在这封邮件里');
        return;
      }
      case 'read': {
        const item = mail.get(id);
        mailRead(item, sub);
        return go(letterPage(item, sub));
      }
      case 'archive-mail':
      case 'restore-mail': {
        s.mail.archive(l, p.owner);
        if (s.pages.at(-1)?.view === 'mail') back();
        else {
          s.owner = p.owner;
          s.folder = a === 'archive-mail' ? 'archived' : 'inbox';
          replace({ view: 'mail', scoped: true });
        }
        notify(a === 'archive-mail' ? '已归档' : '已移回原文件夹');
        return;
      }
      case 'open-job':
        // Opening an outgoing copy must not mark the recipient’s copy as read.
        s.mail.open(l.to === p.owner ? l : { job: l.job });
        return go(jobPage(l));
      case 'keep-job':
        s.mail.keep(job);
        render();
        notify('已永久取消自动隐藏');
        return;
      case 'return-letter':
        return returnMail(job);
      case 'hide-job': {
        const item = id ? s.tasks[id].job : job;
        s.mail.hide(item);
        close();
        if (p.view === 'group' && p.task === item.id) returnMail(item);
        else render();
        notify('任务已隐藏，仍可在邮件中查看');
        return;
      }
    }
  }

  document.addEventListener('click', (e) => {
    const el = e.target.closest('[data-a]');
    if (el && !el.disabled) act(el.dataset.a);
    else if (e.target === sheet) {
      const r = sheet.getBoundingClientRect();
      if (e.clientY < r.top || e.clientY > r.bottom || e.clientX < r.left || e.clientX > r.right) close();
    }
  });
  document.addEventListener('input', (e) => {
    const el = e.target;
    switch (el.id) {
      case 'search':
        s.search = el.value;
        $('#rooms').innerHTML = c.groupRows();
        break;
      case 'mail-search':
        s.mailSearch = el.value;
        $('#letters').innerHTML = mail.list();
        break;
      case 'draft':
        c.draft().body = el.value;
        fit();
        break;
      case 'mail-subject':
      case 'mail-text':
        s.compose[el.id === 'mail-subject' ? 'subject' : 'body'] = el.value;
        $('[data-a="post"]').disabled = !mail.canPost();
        break;
      case 'brief':
        s.newGroup.body = el.value;
        $('[data-a="create"]').disabled = !el.value.trim() || s.offline;
        break;
      default:
        if (el.dataset.questionText) {
          const key = el.dataset.questionText,
            q = s.questions[key];
          q.extra = el.value;
          $('[data-a="confirm:' + key + '"]').disabled = s.offline || (!el.value.trim() && q.choice === undefined);
        }
    }
  });
  document.addEventListener('change', (e) => {
    if (e.target.id === 'files') {
      mail.attach(e.target.files);
      render();
    }
  });
  document.addEventListener('paste', (e) => {
    if (
      ['mail-text', 'draft'].includes(e.target.id) &&
      e.clipboardData?.files.length &&
      (s.current.view === 'compose' || c.draft().to)
    ) {
      e.preventDefault();
      mail.attach(e.clipboardData.files);
      render();
      $('#' + e.target.id).focus();
    }
  });
  document.addEventListener('keydown', (e) => {
    if (e.isComposing) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      if (sheet.open) close();
      else if (['TEXTAREA', 'INPUT'].includes(e.target.tagName)) e.target.blur();
      else if (!isRoot()) back();
    }
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && e.target.id === 'draft') {
      e.preventDefault();
      send();
    }
  });
  sheet.addEventListener('cancel', (e) => {
    e.preventDefault();
    close();
  });
  window.addEventListener('popstate', (e) => {
    if (!e.state?.mobile) {
      startScene(sceneUrl());
      return;
    }
    if (!sheet.open && !s.pages.length && isRoot()) {
      history.back();
      return;
    }
    back();
    reserveBack();
  });
  osTheme.addEventListener('change', () => {
    if (s.theme === 'auto') theme('auto');
  });
  reset();
  startScene(sceneUrl());
  theme('auto');
})();
