/* global installMailWindow, $, button, cluster, createMailState, createTask, esc, face, finishReport, flowRoute, enablePanels, flowKey, msg,
   action, go, groups, ib, icon, navigate, orders, people, render, tasks, toast */
/* exported mailUI */
'use strict';

const mailUI = (() => {
  const folders = {
    inbox: ['Tray', '收件箱'], sent: ['PaperPlaneTilt', '发件箱'],
    drafts: ['NotePencil', '草稿'], archived: ['Archive', '已归档'],
  };
  const labels = { pending: '未处理', running: '处理中', done: '完成未查看', read: '已查看' };
  let box, drafts, serial, owner, folder, current, explicit, search = '', cursor = '', stamp, activated;
  const name = id => id === 'joi' ? 'Joi' : groups[id]?.name || '已删除的群聊';
  const avatar = (id, size) => id === 'joi' ? face('joi', size) : groups[id] ? cluster(id, size) : icon('UsersThree');
  const identities = () => ['joi', ...orders.filter(id => groups[id] && !groups[id].archive)];
  const clock = ms => [Math.floor(ms / 60000), Math.floor(ms / 1000) % 60].map(n => String(n).padStart(2, '0')).join(':');
  const time = m => new Date(Date.UTC(2026, 0, 1, 14, 30) + m.at).toISOString().slice(11, 16);
  const path = (id = owner, key = folder, m) => 'mail/' + id + '/' + key + (m ? '/' + m.id : '');
  const mark = (s, announce = false) => s && `<i class="mail-dot ${s}" ${announce ? `role="img" aria-label="${labels[s]}"` : 'aria-hidden="true"'} title="${labels[s]}"></i>`;
  const dot = id => mark(box.signal(id), true);
  const entry = id => button('go:mail/' + id, icon('EnvelopeSimple') + dot(id), 'icon mail-entry',
    name(id) + '邮箱' + (box.signal(id) ? ' · ' + labels[box.signal(id)] : ''));
  const timer = job => `<span data-clock="${job?.id || 'next'}"></span>`;
  const cmd = (key, text, glyph, cls = '') => button('mail:' + key, (glyph ? icon(glyph) : '') + text, cls);
  const find = id => box.letters.find(m => m.id === id);
  const running = () => box.jobs.filter(j => j.sources[0].to === owner && !j.reply && tasks[j.id]?.state === 'running' && !groups[j.group]?.archive);
  const count = n => n ? `<small>${n}</small>` : '';
  const list = key => key === 'drafts' ? drafts.filter(m => m.from === owner) : box.folder(owner, key);
  const eligible = id => !!groups[id]?.members.length && !groups[id].archive;
  function register(job) {
    const m = job.brief;
    const team = groups[job.group].members;
    const agent = team.includes(m.agent) ? m.agent : team[0];
    const progress = m.progress || '正在核对来信，整理回复。';
    createTask(job.id, job.group, agent, job.title, 'running', progress, {
      mail: job, fromJoi: true, request: job.sources.map(s => s.subject + '\n' + s.body).join('\n\n'),
      arrangement: job.sources.length > 1 ? '同一发件人、同一份交付，合并处理后统一回复。' : '这封来信可以独立处理。',
      work: [{ agent, title: job.title, progress, result: m.result || '已完成「' + job.title + '」，请查收。' }],
    });
  }
  function finish(job, delivered = true) {
    const t = tasks[job.id];
    if (!t || job.reply) return;
    box.finish(job, job.result || t.work[0].result, delivered);
    if (delivered) {
      finishReport(t);
      delete t.file;
    } else t.summary = '处理已完成，回信待重试。';
  }
  function newDraft(data = {}) {
    const m = { id: 'd' + ++serial, at: box.now, from: owner, to: '', subject: '', body: '', draft: true, ...data };
    drafts.unshift(m);
    return m;
  }
  function reset(example = false) {
    box = createMailState(writeBack);
    drafts = [];
    serial = 0;
    activated = false;
    search = cursor = '';
    if (!example) return;
    const old = box.send({ from: 'research', to: 'weekly', subject: '核对第 07 期的引文',
      body: '请看一下第二段的访谈引用，原话里用的是「接力」还是「协作」？', agent: 'lime',
      result: '采访录音里说的是「接力」。已把第二段改回原话并核对出处。' });
    box.tick(33000);
    register(old.job);
    finish(old.job);
    box.read(old.job.reply);
    box.tick(396000);
    const saved = box.send({ from: 'weekly', to: 'book', subject: '下期选书已收到',
      body: '已收到本月书单，周五会刊登在读者来信栏目。', replyTo: [] });
    box.read(saved);
    box.archive(saved, 'weekly');
    newDraft({ from: 'weekly', to: 'research', subject: '下期读者访谈', body: '能帮我们邀请两位读者，聊聊他们如何使用 AI 写作吗？' });
    const cover = box.send({ from: 'site', to: 'weekly', subject: '订阅页需要一张横版封面',
      title: '制作订阅页横版封面', bundle: 'cover', agent: 'tangerine', progress: '正在调整横版构图，给右下角的署名留白。',
      body: '小绘好，\n\n订阅页准备换上第 07 期的封面。能帮忙出一张 16:9 的横版图吗？请保留「AI 协作」的主标题，右侧给订阅按钮留一点空间。\n\n周五上线前给我们就好，谢谢！',
      result: '横版封面已完成。保留了「AI 协作」主标题，右侧留出按钮位置，右下角已标注「灵感周刊 · 小绘」。' });
    const credit = box.send({ from: 'site', to: 'weekly', subject: '这期封面署名的写法', bundle: 'cover',
      body: '请在这期封面右下角统一标注「灵感周刊 · 小绘」。给官网的横版图也用这个版本就好。' });
    const publish = box.send({ from: 'joi', to: 'weekly', subject: '确认周五的发布时间', agent: 'rose',
      progress: '正在核对本周五的推送排期。', body: '这期还是周五下午发布吗？我想提前安排读者提醒。',
      result: '已确认周五 16:00 发布，读者提醒可安排在 15:50。' });
    const sticker = box.send({ from: 'insights', to: 'weekly', subject: '为定稿封面加活动角标',
      after: cover.id, agent: 'tangerine', body: '等官网的横版封面定稿后，请再给活动页做一版带「限时开放」角标的封面。',
      result: '活动版封面已加上「限时开放」角标，官网原图保持不变。' });
    box.letters.splice(0, 4, cover, credit, publish, sticker);
    [cover, credit, publish, sticker].forEach((m, i) => { m.at -= i * 24000; });
  }
  function advance(to) {
    const size = box.jobs.length;
    const checking = box.next <= to && box.letters.some(m => box.phase(m) === 'pending' && !m.deferred);
    const expiring = box.jobs.some(j => j.expires <= to);
    box.tick(to, eligible);
    for (const j of box.jobs.slice(size)) register(j);
    stamp = Date.now();
    return size !== box.jobs.length || expiring || checking;
  }
  function sync() {
    if (activated) advance(box.now + Math.max(0, Date.now() - stamp));
  }
  function clocks() {
    for (const el of document.querySelectorAll('[data-clock]')) {
      const deadline = el.dataset.clock === 'next' ? box.next : tasks[el.dataset.clock]?.mail.expires;
      el.textContent = clock(Math.ceil(Math.max(0, deadline - box.now) / 1000) * 1000);
    }
  }
  // Keep the starting sample intact until the first visit. Background checks then continue across routes.
  setInterval(() => {
    if (!activated) return;
    const changed = advance(box.now + Math.max(0, Date.now() - stamp));
    if (changed) {
      const field = document.activeElement;
      const key = field.id, start = field.selectionStart, end = field.selectionEnd;
      render();
      const next = key && document.activeElement === document.body && document.getElementById(key);
      if (next) {
        next.focus({ preventScroll: true });
        if (start != null) next.setSelectionRange(start, end);
      }
    }
    clocks();
  }, 1000);

  let demoOpen = false;
  function nav() {
    const accounts = identities().map(id => `<option value="${id}" ${owner === id ? 'selected' : ''}>${esc(name(id))}</option>`).join('');
    const pending = list('inbox').filter(m => box.phase(m) !== 'read').length;
    const items = Object.entries(folders).map(([key, [glyph, text]]) =>
      go(path(owner, key), icon(glyph) + `<span>${text}</span>` + (key === 'archived' ? mark(box.signal(owner, key), true) : '') + count(key === 'inbox' ? pending : key === 'drafts' ? list(key).length : 0),
        key === folder ? 'chosen' : '')).join('');
    return `<div id="mail-nav">
      <div class="mail-nav-top">
        ${cmd('write', '写邮件', 'NotePencil', 'pill primary')}</div>
      <div class="mail-identity">${avatar(owner, 32)}<b>${esc(name(owner))}</b>${dot(owner)}${icon('CaretUpDown')}
        <select aria-label="切换邮箱" id="mail-account">${accounts}</select></div>
      <nav aria-label="邮件文件夹">${items}</nav>
      <div class="mail-demo"><div>${icon('Clock')} 每 33 秒检查一次</div>
        <details ${demoOpen ? 'open' : ''}><summary>原型演示 ${icon('CaretDown')}</summary>
          ${cmd('poll','下一次检查','ClockClockwise')}
          ${cmd('finishAll','完成并回复全部','CheckCircle')}
          ${cmd('jump','快进 5 分钟','Clock')}
        </details>
      </div></div>`;
  }
  const status = m => {
    if (m.draft) return '';
    if (m.from === owner) return m.replyTo ? '已回复' : m.job?.reply || m.directReply ? '已收到回复' : '已发送';
    const phase = box.phase(m);
    const label = phase === 'pending' && m.deferred ? '待下次检查' : phase === 'done' && m.replyTo ? '新回复' :
      phase === 'read' && !m.replyTo ? '已完成' : phase === 'running' && m.job.result ? '回复待重试' : labels[phase];
    return mark(phase) + label;
  };
  function rows(letters) {
    if (!letters.length) return `<div class="mail-empty">${icon(folders[folder][0])}暂无邮件</div>`;
    return letters.map(m => {
      const other = owner === m.from ? m.to : m.from;
      return button('mail:pick:' + m.id, `${other ? avatar(other, 34) : icon('NotePencil')}<span>
        <span class="mail-line"><b>${other ? esc(name(other)) : '未指定收件人'}</b><time>${time(m)}</time></span>
        <strong>${esc(m.subject || '无主题')}</strong><span class="mail-preview">${esc(m.body || '暂无正文')}</span>
        <span class="mail-status">${status(m)}</span></span>`, 'mail-row' + (current === m ? ' active' : ''));
    }).join('') + '<p id="mail-none" hidden>没有匹配的邮件</p>';
  }
  function keep(t) {
    if (t?.mail) box.keep(t.mail);
  }
  function retention(j) {
    if (j.hidden) return '<small>已从群聊隐藏</small>';
    if (j.kept) return `<span class="mail-kept" title="此任务不会再自动隐藏">${icon('CheckCircle')}已保留</span>`;
    return `<span class="mail-expiry">${timer(j)} 后隐藏${ib('mail:keep:' + j.id, 'X', '取消倒计时，永久保留此任务')}</span>`;
  }
  function taskCard(m, j) {
    const t = tasks[j.id];
    if (!t) return '<p>原任务已删除</p>';
    const merged = j.sources.length > 1;
    const others = j.sources.filter(s => s !== m);
    const paused = ['failed', 'stopped'].includes(t.state);
    const state = j.reply ? '已回复' : paused ? '等待恢复' : j.result ? '回复失败' : '处理中';
    const description = m.to === 'joi' ? name(j.group) + '处理 · ' + (j.reply ? 'Joi 已回信' : '完成后由 Joi 回信') :
      j.reply ? '已将结果发送给' + name(j.reply.to) : t.summary;
    return `<div class="letter-job">
      <div class="mail-line"><b>${icon('Stack')} ${merged ? '合并处理 · ' + j.sources.length + ' 封' : '邮件任务'}</b>
        <span class="mail-status">${mark(j.reply ? 'done' : j.result ? 'pending' : 'running')}${state}</span></div>
      ${others.map(s => cmd('pick:' + s.id, esc(s.subject) + icon('CaretRight'), 'EnvelopeSimple', 'mail-related')).join('')}
      <div class="mail-job-title">${face(t.owner, 34)}<div><strong>${esc(t.title)}</strong><p>${esc(people[t.owner][0])} · ${esc(description)}</p></div></div>
      <div class="letter-actions">${cmd('open:' + m.id, '查看任务单' + icon('ArrowUpRight'), '', 'pill primary')}
        ${j.reply ? retention(j) + (j.hidden ? '' : cmd('hide:' + j.id, '立即隐藏', '', 'link')) :
          paused ? cmd('resume:' + j.id, '恢复任务', '', 'pill') : j.result ? cmd('finish:' + j.id, '重试回信', 'ArrowCounterClockwise', 'pill') :
          cmd('finish:' + j.id, '模拟完成并回复', '', 'link') + cmd('fail:' + j.id, '模拟回复失败', '', 'link')}
      </div></div>`;
  }
  function reading(m) {
    const inwards = m.to === owner;
    const j = m.job;
    const original = !m.replyTo;
    const answer = m.directReply || j?.reply;
    const archive = m.archived.has(owner);
    const other = inwards ? m.from : m.to;
    const hint = m.deferred ? (eligible(m.host || m.to) ? '等待官网横版封面定稿，下次检查时再安排。' : '等待群聊恢复或加入伙伴，下次检查时再安排。') :
      m.to === 'joi' ? 'Joi 会优先交给合适的群。没有匹配的群时，Joi 会尝试直接回答。' :
      'Joi 会检查同批来信，合并相关需求，并行安排独立任务。';
    return `<div class="mail-tools">
        ${ib('go:' + path(),'CaretLeft','返回列表','mail-small')}
        <span class="mail-status">${status(m)}</span>
        <span class="spacer"></span>${archive ? ib('mail:archive','ArrowUUpLeft','移回' + (inwards ? '收件箱' : '发件箱')) : cmd('archive', '归档', 'Archive')}
        ${inwards && box.phase(m) === 'done' ? ib('mail:read','Check','标为已查看') : ''}
        ${inwards ? cmd('reply','回复','ArrowBendUpLeft') : ''}
      </div>
      <div class="letter-scroll"><div class="letter">
        <h1>${esc(m.subject)}</h1>
        <div class="mail-author">${avatar(m.from, 42)}<div><b>${esc(name(m.from))}</b><p>发给 ${esc(name(m.to))}</p></div><time>今天&emsp;${time(m)}</time></div>
        <div class="letter-body">${esc(m.body)}</div>
        ${answer && original ? `<div class="mail-reply"><b>${icon('ArrowBendUpLeft')} ${esc(name(m.to))}的回复</b><p>${esc(answer.body)}</p></div>` : ''}
        ${inwards && original && !m.directReply ? (j ? taskCard(m, j) : `<div class="letter-next">${face('joi', 40)}<div>
          <b>${m.deferred ? '暂缓处理' : '等待 Joi 检查'}</b><p>${hint}</p><small>下次检查&emsp;${timer()}</small>
          </div>${cmd('poll', '演示下次检查', '', 'pill')}</div>`) : ''}
        ${!inwards && !m.replyTo && identities().includes(other) ? cmd('visit:' + m.id, '切换到' + esc(name(other)) + '的收件箱' + icon('ArrowUpRight'), '', 'link mail-visit') : ''}
        ${m.replyTo && j ? `<div class="mail-reply"><b>相关来信</b>${j.sources.map(s => cmd('pick:' + s.id, esc(s.subject) + icon('CaretRight'), 'EnvelopeSimple', 'mail-related')).join('')}</div>` : ''}
      </div></div>`;
  }

  function compose(m) {
    const options = identities().filter(id => id !== owner).map(id =>
      `<option value="${id}" ${m.to === id ? 'selected' : ''}>${esc(name(id))}</option>`);
    return `<div class="mail-tools">${ib('go:' + path(), 'CaretLeft', '返回草稿', 'mail-small')}<b>${m.inReplyTo ? '回复邮件' : '写邮件'}</b>
        <span class="spacer"></span>${cmd('discard','丢弃','Trash')}${cmd('save','存草稿','NotePencil')}</div>
      <div class="mail-compose">
        <div>发件人 ${avatar(owner, 26)}<b>${esc(name(owner))}</b></div>
        <label>收件人<select id="mail-to"><option value="">选择 Joi 或群聊</option>
        ${owner !== 'joi' ? `<optgroup label="Joi">${options.shift()}</optgroup>` : ''}
        <optgroup label="群聊">${options.join('')}</optgroup></select></label>
        <label>主&emsp;题<input id="mail-subject" placeholder="一句话说明来意" value="${esc(m.subject)}"></label>
        <textarea id="mail-body" placeholder="写下想交给对方的事…" aria-label="邮件正文">${esc(m.body)}</textarea>
        <div>${cmd('send','发送','PaperPlaneTilt','pill primary')}<small>${m.inReplyTo && find(m.inReplyTo)?.from === m.to ? '作为补充回信送达，原任务照常处理' : '草稿已保存在本次演示中'}</small></div>
      </div>`;
  }
  function view(parts) {
    activate();
    owner = identities().includes(parts[1]) ? parts[1] : 'joi';
    folder = Object.hasOwn(folders, parts[2]) ? parts[2] : 'inbox';
    const letters = list(folder);
    if (cursor !== path()) search = '';
    cursor = path();
    explicit = letters.find(m => m.id === parts[3]);
    current = explicit || (folder === 'drafts' ? null : letters[0]);
    const content = current ? (current.draft ? compose(current) : reading(current)) :
      `<div class="mail-empty">${icon('EnvelopeSimpleOpen')}${letters.length ? '选择一封草稿继续编辑' : '这里还没有邮件'}
        ${cmd('write', '写邮件', 'NotePencil', 'pill')}</div>`;
    return `<div id="mail-desk" class="${explicit ? 'mail-detail' : ''}">${nav()}
      <div id="mail-list">
        <div class="mail-list-head"><strong>${folders[folder][1]}</strong>${count(letters.length)}
          <span class="spacer"></span>${ib('mail:poll','ArrowsClockwise','演示下次检查','mail-small')}</div>
        <div class="mail-find">${icon('MagnifyingGlass')}<input id="mail-query" type="search" aria-label="搜索邮件" placeholder="搜索邮件" value="${esc(search)}"></div>
        <div class="mail-rows">${rows(letters)}</div>
      </div><div id="mail-reader">${content}</div></div>`;
  }
  function bind() {
    clocks();
    if (!$('#mail-desk')) return;
    $('.mail-demo details').ontoggle = e => { if (e.target.isConnected) demoOpen = e.target.open; };
    $('#mail-account').onchange = e => navigate(path(e.target.value, 'inbox'));
    const filter = () => {
      search = $('#mail-query').value;
      const letters = list(folder);
      const rows = [...document.querySelectorAll('.mail-row')];
      rows.forEach((row, i) => {
        const m = letters[i];
        row.hidden = ![name(m.from), name(m.to), m.subject, m.body].join(' ').toLowerCase().includes(search.trim().toLowerCase());
      });
      if ($('#mail-none')) $('#mail-none').hidden = rows.some(r => !r.hidden);
    };
    $('#mail-query').oninput = filter;
    filter();
    $('.mail-row.active')?.scrollIntoView({ block: 'nearest' });
    if (current?.draft) {
      for (const field of ['to', 'subject', 'body']) {
        const input = $('#mail-' + field);
        const save = e => {
          current[field] = e.target.value;
          current.at = box.now;
          $('.mail-rows').innerHTML = rows(list(folder));
          if (field === 'to') $('.mail-compose small').textContent = current.inReplyTo && find(current.inReplyTo)?.from === current.to ? '作为补充回信送达，原任务照常处理' : '草稿已保存在本次演示中';
          filter();
        };
        input.oninput = save;
        if (field === 'to') input.onchange = save;
      }
    }
  }
  const returnTo = j => {
    const m = find(j.origin) || j.sources[0];
    return path(m.to, m.archived.has(m.to) ? 'archived' : 'inbox', m);
  };
  function taskBar(t) {
    const j = t.mail;
    return `<div class="mail-taskbar">${icon('EnvelopeSimple')}<span>${j.reply ? (t.state === 'running' ? '续聊中' : '已回复') :
      t.state !== 'running' ? '等待恢复' : j.result ? '回复失败' : '来自 ' + esc(name(j.sources[0].from)) + (j.sources.length > 1 ? ' · 合并 ' + j.sources.length + ' 封' : '')}</span>
      ${j.reply || j.kept ? retention(j) : ''}
      ${go(returnTo(j),'返回邮件','link')}
      ${j.reply ? cmd('hide:' + j.id,'立即隐藏','','link') : t.state !== 'running' ? cmd('resume:' + j.id, '恢复任务', '', 'link') : cmd('finish:' + j.id, j.result ? '重试回信' : '模拟完成并回复', '', 'link')}</div>`;
  }
  function menu(t) {
    const j = t.mail;
    return go(returnTo(j), icon('EnvelopeSimple') + '返回邮件') +
      (j.reply ? cmd('hide:' + j.id,'立即隐藏','Clock') : '');
  }
  const belongs = m => m.to === owner || m.from === owner;
  function pick(m) {
    if (!m || !belongs(m)) return;
    if (!m.draft && m.to === owner) box.read(m);
    const key = m.draft ? 'drafts' : m.archived.has(owner) ? 'archived' : m.to === owner ? 'inbox' : 'sent';
    navigate(path(owner, key, m));
  }
  function act(event, id) {
    // A click on a visible countdown must cancel its deadline before advancing the demo clock.
    if (event !== 'keep') sync();
    const m = current;
    const j = tasks[id]?.mail;
    switch (event) {
      case 'close': return navigate(back);
      case 'thread': return openThread(find(id), false);
      case 'replyDetail': return openThread(find(id), true);
      case 'pick': return pick(find(id) || drafts.find(d => d.id === id));
      case 'visit': {
        const target = find(id);
        return navigate(path(target.to, target.archived.has(target.to) ? 'archived' : 'inbox', target));
      }
      case 'write': return pick(newDraft());
      case 'reply': return pick(newDraft({ to: m.from, subject: '回复：' + m.subject, inReplyTo: m.id }));
      case 'save':
        navigate(path(owner, 'drafts'));
        return toast('已存入草稿');
      case 'discard':
        drafts = drafts.filter(d => d !== m);
        return navigate(path());
      case 'send': {
        if (!drafts.includes(m)) return;
        if (!identities().includes(m.to)) return toast('请选择收件人');
        if (!m.subject.trim() || !m.body.trim()) return toast('请填写主题和正文');
        const response = m.inReplyTo && find(m.inReplyTo)?.from === m.to;
        const sent = box.send({ from: owner, to: m.to, subject: m.subject.trim(), body: m.body.trim(),
          replyTo: response ? [m.inReplyTo] : undefined });
        drafts = drafts.filter(d => d !== m);
        search = '';
        pick(sent);
        return toast('已发送给' + name(sent.to));
      }
      case 'read':
        box.read(m);
        return render();
      case 'archive':
        box.archive(m, owner);
        return navigate(path());
      case 'open': {
        const letter = find(id);
        if (!letter?.job || !tasks[letter.job.id]) return;
        if (groups[letter.job.group].archive) return navigate('archive/groups');
        box.open(letter);
        letter.job.origin = id;
        return navigate(flowRoute(tasks[letter.job.id]));
      }
      case 'keep':
        if (!j) return;
        box.keep(j);
        render();
        return toast('已保留此任务，不再自动隐藏');
      case 'hide':
        if (j) box.hide(j);
        if (!$('#mail-desk') && j) return navigate(returnTo(j));
        return render();
      case 'resume': return action('resume:' + id);
      case 'finish':
      case 'fail':
        if (!j || j.reply || tasks[id].state !== 'running') return;
        finish(j, event === 'finish');
        render();
        return toast(!j.reply ? '结果已保留，请重试回信' : j.kept ? '回信已送达，任务已保留' : '回信已送达，5 分钟后隐藏任务');
      case 'poll': {
        const before = running().length;
        const direct = box.letters.filter(s => s.directReply).length;
        advance(box.next);
        const held = list('inbox').filter(s => s.deferred).length;
        render();
        const answered = box.letters.filter(s => s.directReply).length - direct;
        return toast((answered ? 'Joi 直接回复 ' + answered + ' 封，' : '') + '新建 ' + (running().length - before) + ' 项邮件任务' + (held ? '，本邮箱 ' + held + ' 封暂缓' : ''));
      }
      case 'finishAll': {
        const jobs = running();
        jobs.forEach(job => finish(job));
        render();
        return toast(jobs.length ? '已发送 ' + jobs.length + ' 封回信' : '暂无正在处理的邮件');
      }
      case 'jump':
        advance(box.now + 300000);
        render();
        return toast('已快进 5 分钟，到期任务已隐藏');
    }
  }

  const windowEl = $('#mail-window');
  const mountWindow = installMailWindow(windowEl);
  let back, trigger;
  function show(parts, origin) {
    const firstOpen = !windowEl.open;
    if (firstOpen) {
      back = origin;
      trigger = document.activeElement?.closest('[data-do]')?.dataset.do;
    }
    const top = $('.letter-scroll')?.scrollTop;
    const previous = current;
    const content = view(parts);
    const notice = $('#notice');
    windowEl.innerHTML = `<div class="mail-caption">${icon('EnvelopeSimple')}<b>邮箱</b>
      <span>${esc(name(owner))}</span>
      <button class="icon mail-size" type="button"><i aria-hidden="true"></i></button>
      ${ib('mail:close', 'X', '关闭邮箱')}</div>${content}`;
    windowEl.append(notice);
    mountWindow();
    if (firstOpen) windowEl.showModal();
    enablePanels();
    bind();
    if (current === previous && top && $('.letter-scroll')) $('.letter-scroll').scrollTop = top;
  }
  function dismiss() {
    if (!windowEl.open) return;
    document.body.append($('#notice'));
    windowEl.close();
    windowEl.replaceChildren();
    return trigger;
  }
  windowEl.addEventListener('cancel', e => { e.preventDefault(); navigate(back); });
  windowEl.addEventListener('click', e => {
    if (e.target !== windowEl) return;
    const rect = windowEl.getBoundingClientRect();
    if (e.clientX < rect.left || e.clientX > rect.right || e.clientY < rect.top || e.clientY > rect.bottom) navigate(back);
  });

  const shortcut = id => box.signal(id) ? ib('go:mail/' + id, 'EnvelopeSimple', '打开' + name(id) + '的邮箱', 'mail-shortcut') : '';
  const otherIds = source => identities().filter(id => id !== source && id !== 'joi');
  function others(source) {
    const options = otherIds(source);
    return options.length ? `<section class="other-rooms"><div><b>其他群聊</b><small>用群邮件联系</small></div>
      ${options.map(id => button('mailTo:' + id, avatar(id, 34) + '<span>' + esc(name(id)) + '</span>' + icon('EnvelopeSimple'), 'row')).join('')}</section>` : '';
  }
  function tag(id, task) {
    return button('unmention', avatar(id, 21) + '@' + esc(name(id)) + icon('X'), 'pill mention-tag', '取消提及' + name(id)) +
      `<small>群邮件 · 回信写入${task ? '当前任务' : '本群对话'}</small>`;
  }
  function activate() {
    if (!activated) { activated = true; stamp = Date.now(); }
  }
  function request(from, t, draft, text) {
    const to = draft.mailTo;
    if (!otherIds(from).includes(to)) {
      toast('这个群聊已不可用，请重新选择。草稿已保留。');
      return false;
    }
    activate();
    keep(t);
    sync();
    const subject = Array.from(text.split('\n')[0]).slice(0, 24).join('');
    const body = text + (draft.files.length ? '\n附件 · ' + draft.files.join('、') : '');
    const mail = box.send({
      from, to, subject, body, origin: { taskId: t?.id, round: t?.history.length || 0 },
      result: to === 'research' && /投票|选题|读者/.test(text)
        ? '128 位读者参与投票，76 位希望了解 AI 协作。建议把三人接力写稿的案例放在开头。'
        : '已核对「' + subject + '」。' + name(to) + '会按约定跟进。回信已送达。',
    });
    msg(t ? flowKey(t) : from, { outgoingMail: mail });
    return true;
  }
  function writeBack(request, reply) {
    const task = tasks[request.origin.taskId];
    if (task?.group !== request.from) return;
    const context = task.mailContext ??= [];
    if (context.some(item => item.id === reply.id)) return;
    context.push({ id: reply.id, from: reply.from, body: reply.body,
      round: request.origin.round, requests: [...reply.replyTo] });
  }
  function attach(t, messages) {
    for (const m of messages) {
      const mail = m.outgoingMail;
      if (!mail || mail.origin.taskId) continue;
      mail.origin.taskId = t.id;
      for (const reply of box.letters.filter(r => r.replyTo?.includes(mail.id)).reverse()) writeBack(mail, reply);
    }
  }
  const mailPath = (id, m) => path(id, m.archived.has(id) ? 'archived' : m.from === id ? 'sent' : 'inbox', m);
  function mini(m) {
    const answer = box.letters.find(r => r.replyTo?.includes(m.id) && r.from === m.to && m.from === r.to);
    const state = !m.job ? (m.deferred ? '待下次检查' : '已发送') : m.job.reply ? '已回复' : '处理中';
    const incoming = answer ? `<span class="mini-answer">${esc(answer.body)}</span>
      <small>${icon('CheckCircle')} 已写入${m.origin.taskId ? '任务上下文' : '本群对话'}<span class="spacer"></span>查看回信 ${icon('ArrowUpRight')}</small>` : '';
    return button('mail:thread:' + m.id, `<span class="mini-head">${avatar(m.to, 28)}<strong>${esc(name(m.to))}</strong>
      <small>${icon('EnvelopeSimple')} ${state}</small>${answer ? '' : icon('CaretRight')}</span>
      <span class="mini-request">${esc(m.body)}</span>${incoming}`, 'mini-letter');
  }
  function contextSection(t) {
    if (!t.mailContext?.length) return '';
    return `<details class="mail-context"><summary>群邮件 · ${t.mailContext.length} 封回信</summary>
      ${t.mailContext.map(note => button('mail:replyDetail:' + note.id,
        '<b>' + esc(name(note.from)) + '</b><span>' + esc(note.body) + '</span>', 'mail-context-item')).join('')}</details>`;
  }
  function openThread(m, incoming) {
    const answer = incoming ? m : box.letters.find(r => r.replyTo?.includes(m.id) && r.from === m.to && r.to === m.from);
    if (answer) box.read(answer);
    return navigate(mailPath(answer ? answer.to : m.from, answer || m));
  }

  function keyboard(e) {
    if (e.key !== 'Escape') return false;
    if (e.target.type === 'search' && e.target.value) return true;
    e.preventDefault();
    navigate(explicit && windowEl.clientWidth <= 740 ? path() : back);
    return true;
  }
  reset(true);
  return { entry, time, shortcut, reset, show, dismiss, clocks, sync, act, taskBar, menu, keyboard,
    others, otherIds, tag, request, attach, mini, contextSection, keep };
})();
