/* global mobile, mobileChat */
'use strict';

mobile.mail = (() => {
  const {
    s,
    icon,
    esc,
    btn,
    ib,
    back,
    badge,
    row,
    titleBar,
    cluster,
    name,
    identities,
    search,
    tab,
    scroll,
    empty,
    showTime,
    dot,
    signal,
  } = mobile;
  const box = s.mail,
    folders = { inbox: '收件箱', sent: '发件箱', drafts: '草稿', archived: '已归档' };
  const labels = { pending: '待处理', running: '处理中', done: '回信未读', read: '已查看' };
  const pretty = (value) =>
    String(value ?? '')
      .replaceAll('**', '')
      .replaceAll('#', '')
      .replaceAll('\n', ' ');
  const text = (value) =>
    esc(value)
      .replace(/\*\*([^*\n]+)\*\*/gu, '<strong>$1</strong>')
      .replace(/\x60([^\x60\n]+)\x60/gu, '<code>$1</code>');
  // This offline renderer accepts the formatting used by the samples. All values remain text.
  function markdown(value) {
    const lines = String(value || '')
      .replace(/\r\n?/gu, '\n')
      .split('\n');
    const parts = [];
    const cells = (s) =>
      s
        .trim()
        .replace(/^\||\|$/gu, '')
        .split('|')
        .map((c) => text(c.trim()));
    const isTable = (i) =>
      lines[i]?.includes('|') && /^\|?[\s:|-]+\|?$/u.test(lines[i + 1] || '') && lines[i + 1].includes('---');
    const fence = /^\x60{3}/u;
    let i = 0;
    while (i < lines.length) {
      const line = lines[i++];
      if (!line.trim()) continue;
      if (/^#{1,6} /u.test(line)) {
        parts.push('<h3>' + text(line.replace(/^#{1,6} /u, '')) + '</h3>');
        continue;
      }
      if (fence.test(line)) {
        const code = [];
        while (i < lines.length && !fence.test(lines[i])) code.push(lines[i++]);
        i++;
        parts.push('<pre><code>' + esc(code.join('\n')) + '</code></pre>');
        continue;
      }
      if (isTable(i - 1)) {
        const top = cells(line)
          .map((c) => '<th scope="col">' + c + '</th>')
          .join('');
        ++i;
        const rows = [];
        while (i < lines.length && lines[i].includes('|'))
          rows.push(
            '<tr>' +
              cells(lines[i++])
                .map((c) => '<td>' + c + '</td>')
                .join('') +
              '</tr>',
          );
        parts.push(
          '<div class="table-x" tabindex="0"><table><thead><tr>' +
            top +
            '</tr></thead><tbody>' +
            rows.join('') +
            '</tbody></table></div>',
        );
        continue;
      }
      if (line.startsWith('> ')) {
        parts.push('<blockquote>' + text(line.slice(2)) + '</blockquote>');
        continue;
      }
      if (/^(?:[-*]|\d+\.) /u.test(line)) {
        const numeric = /^\d/u.test(line);
        const marker = numeric ? /^\d+\. /u : /^[-*] /u;
        const tag = numeric ? 'ol' : 'ul';
        const items = [line];
        while (i < lines.length && marker.test(lines[i])) items.push(lines[i++]);
        parts.push(
          '<' +
            tag +
            '>' +
            items.map((l) => '<li>' + text(l.replace(marker, '')) + '</li>').join('') +
            '</' +
            tag +
            '>',
        );
        continue;
      }
      parts.push('<p>' + text(line) + '</p>');
    }
    return parts.join('');
  }
  const get = (id) => box.letters.find((m) => m.id === id);
  const recipients = () => identities().filter((id) => id !== s.compose?.from);
  const owners = () => (s.owner === 'all' ? identities() : [s.owner]);
  const folderRows = (key) => {
    if (key === 'drafts') return s.mailDrafts.filter((m) => owners().includes(m.from)).map((m) => [m, m.from]);
    return box.letters.flatMap((m) =>
      owners()
        .filter((owner) => {
          if (m.from !== owner && m.to !== owner) return false;
          if (m.archived.has(owner)) return key === 'archived';
          return (m.to === owner ? 'inbox' : 'sent') === key;
        })
        .map((owner) => [m, owner]),
    );
  };
  const size = (n) =>
    n >= 1048576
      ? (n / 1048576).toLocaleString('en', { maximumFractionDigits: 1 }) + ' MiB'
      : Math.max(1, Math.round(n / 1024)) + ' KB';
  const fileInfo = (f) => mobileChat.fileRow(f.name, size(f.size));
  const files = (d) =>
    (d.files || [])
      .map((f, i) => '<div class="form-file">' + fileInfo(f) + ib('remove-file:' + i, 'X', '移除' + f.name) + '</div>')
      .join('') + (d.fileError ? '<p class="m-note m-danger" role="alert">' + esc(d.fileError) + '</p>' : '');
  function phase(m, owner) {
    const p = box.phase(m);
    const state =
      owner === m.from
        ? m.replyTo
          ? '已回复'
          : p === 'pending'
            ? '已送达'
            : p === 'running'
              ? '处理中'
              : '已回信'
        : m.deferred
          ? '等待依赖'
          : labels[p];
    return (
      '<span class="mail-phase ' +
      (m.from === owner ? 'sent' : p) +
      '">' +
      (m.from === owner ? '' : dot(p === 'read' ? '' : p)) +
      state +
      '</span>'
    );
  }
  function list() {
    if (s.legacy)
      return empty(
        '电脑端需要更新',
        '这台电脑暂未提供邮箱功能。Joi 与群聊仍可使用。',
        btn('connection', '查看设备连接', 'm-secondary'),
      );
    const draft = s.folder === 'drafts',
      term = s.mailSearch.trim().toLowerCase();
    return (
      folderRows(s.folder)
        .filter(([m]) => [name(m.from), name(m.to), m.subject, m.body].join(' ').toLowerCase().includes(term))
        .map(([m, owner]) => {
          const peer = m.to === owner ? m.from : m.to;
          const label =
            s.owner === 'all'
              ? esc(name(m.from)) +
                '<span class="direction">' +
                icon('ArrowRight') +
                '</span>' +
                esc(m.to ? name(m.to) : '待选收件人')
              : esc(peer ? name(peer) : '尚未选择收件人');
          const read = !draft && m.to === owner && box.phase(m) === 'read' ? ' viewed' : '';
          return btn(
            draft ? 'edit-draft:' + m.id : 'read:' + m.id + ':' + owner,
            (peer ? cluster(peer, 39) : icon('NotePencil')) +
              '<span class="mail-lines"><span class="m-route"><span>' +
              label +
              '</span>' +
              showTime(m.stamp || '刚刚') +
              '</span><b>' +
              esc(m.subject || '未命名草稿') +
              '</b><span class="snippet"><span>' +
              esc(pretty(m.body) || '还没有正文') +
              '</span>' +
              (m.files?.length ? icon('Paperclip') : '') +
              (draft ? '' : phase(m, owner)) +
              '</span></span>',
            'mail-item' + read,
          );
        })
        .join('') ||
      empty(
        term
          ? '没有匹配的邮件'
          : { inbox: '暂时没有来信', sent: '还没有寄出的邮件', drafts: '没有未发出的邮件', archived: '还没有归档' }[
              s.folder
            ],
        term ? '换个关键词再试试。' : '来信和回信都会留在所属邮箱里。',
        term ? '' : btn('write', '写一封邮件', 'm-secondary'),
        icon('EnvelopeSimpleOpen'),
      )
    );
  }
  function mailbox() {
    const selected = s.owner === 'all' ? '全部邮箱' : name(s.owner);
    const count = folderRows('inbox').filter(([m]) => box.phase(m) !== 'read').length;
    const archived = folderRows('archived').filter(([m, owner]) => m.to === owner);
    const archiveStatus = ['pending', 'running', 'done'].find((p) => archived.some(([m]) => box.phase(m) === p));
    const head =
      '<header class="m-head root-head mail-head">' +
      (s.current.scoped ? back() : '') +
      '<h1>邮件</h1>' +
      (!s.legacy
        ? btn(
            'owners',
            '<span>' + esc(selected) + '</span>' + icon('CaretDown'),
            'owner-title',
            '切换邮箱，当前' + selected,
          )
        : '') +
      '<div class="grow"></div>' +
      (!s.legacy ? btn('write', icon('NotePencil') + '写信', 'm-link') : '') +
      '</header>';
    return (
      head +
      (!s.legacy
        ? '<div class="m-hpad">' +
          search(s.mailSearch, '搜索主题、发件人或正文', 'mail-search') +
          '</div>' +
          '<div class="m-folders">' +
          Object.entries(folders)
            .map(([id, label]) =>
              tab(
                'folder:' + id,
                label +
                  (id === 'inbox' && count
                    ? ' <span>' + count + '</span>'
                    : id === 'archived' && archiveStatus
                      ? dot(archiveStatus) + '<span class="sr">' + mobile.signalText(archiveStatus) + '</span>'
                      : ''),
                id === s.folder,
              ),
            )
            .join('') +
          '</div>'
        : '') +
      scroll('<div id="letters">' + list() + '</div>', 'mail-list')
    );
  }
  function compose() {
    const d = s.compose;
    const field = (text, id, action) => {
      const content =
        '<small>' +
        text +
        '</small>' +
        (id ? cluster(id, 33) : '') +
        '<b class="grow">' +
        esc(id ? name(id) : '选择 Joi 或群聊') +
        '</b>';
      return d.replyTo
        ? '<div class="address">' + content + '</div>'
        : btn(action, content + icon('CaretDown'), 'address');
    };
    return (
      titleBar(
        d.replyTo ? '回复邮件' : '新邮件',
        btn('post', icon('PaperPlaneTilt') + '发送', 'm-primary compact', '', canPost() ? '' : 'disabled'),
      ) +
      scroll(
        field('发件人', d.from, 'senders') +
          field('收件人', d.to, 'recipients') +
          '<label class="address subject"><small>主题</small><input id="mail-subject" aria-label="邮件主题" placeholder="简单说说要做的事" value="' +
          esc(d.subject) +
          '"></label>' +
          '<textarea id="mail-text" rows="8" placeholder="写下需求、背景和期望的结果…" aria-label="邮件正文">' +
          esc(d.body) +
          '</textarea>' +
          files(d) +
          (d.replyTo ? '<blockquote>' + esc(get(d.replyTo)?.body) + '</blockquote>' : ''),
        'm-pad compose-flow',
      ) +
      '<div class="compose-actions">' +
      btn('attach', icon('Paperclip') + '添加附件', 'm-link') +
      '<input id="files" type="file" hidden multiple>' +
      '<small>合计 8 MiB 以内</small><div class="grow"></div>' +
      ib('drop-draft', 'Trash', '丢弃草稿') +
      '</div>'
    );
  }
  function canPost() {
    const d = s.compose;
    return (
      !s.offline &&
      !!d?.subject.trim() &&
      !!d.body.trim() &&
      !!d.to &&
      d.to !== d.from &&
      identities().includes(d.from) &&
      recipients().includes(d.to)
    );
  }
  function timer(job) {
    if (job.kept) return '<span class="kept">' + icon('PushPin') + ' 已保留</span>';
    if (!job.expires) return '';
    const seconds = Math.max(0, Math.ceil((job.expires - box.now) / 1000));
    const label = [Math.floor(seconds / 60), seconds % 60].map((n) => String(n).padStart(2, '0')).join(':');
    return btn('keep-job', label + ' 后隐藏 ' + icon('X'), 'timer', '取消倒计时，永久保留任务');
  }
  function jobBar(job) {
    return (
      '<div class="job-strip">' +
      btn('return-letter', icon('EnvelopeSimple') + '返回邮件', 'm-link') +
      timer(job) +
      (job.reply ? btn('hide-job', '立即隐藏', 'm-link') : '') +
      '</div>'
    );
  }
  function letter() {
    const m = get(s.current.letter),
      owner = s.current.owner,
      archived = m.archived.has(owner),
      job = m.job;
    const response = m.replyTo ? m : job?.reply || m.directReply,
      source = m.replyTo ? get(m.replyTo[0]) : m;
    const by = source?.from || m.from;
    const title = source?.subject || m.subject;
    const head = titleBar(
      '邮件详情',
      ib(
        archived ? 'restore-mail' : 'archive-mail',
        archived ? 'ArrowUUpLeft' : 'Archive',
        archived ? '移回原文件夹' : '归档这封邮件',
      ),
    );
    const from = (msg) =>
      '<div class="byline">' +
      cluster(msg.from, 37) +
      '<span class="grow"><b>' +
      esc(name(msg.from)) +
      '</b><small>发给 ' +
      esc(name(msg.to)) +
      '</small></span>' +
      showTime(msg.stamp || '刚刚') +
      '</div>';
    const jobInfo = job
      ? '<div class="job-info"><div class="m-by">' +
        icon('EnvelopeSimple') +
        esc(name(job.group)) +
        ' · ' +
        (job.sources.length > 1 ? '合并 ' + job.sources.length + ' 封来信' : '邮件任务') +
        '</div><b>' +
        esc(job.title) +
        '</b>' +
        '<div class="m-foot">' +
        badge(job.reply ? 'done' : 'running', job.reply ? '已回信' : '处理中') +
        btn('open-job', '查看任务单' + icon('ArrowUpRight'), 'm-link') +
        '</div>' +
        (job.reply && !job.hidden
          ? '<div class="m-foot">' + timer(job) + btn('hide-job', '立即隐藏', 'm-link') + '</div>'
          : '') +
        '</div>'
      : '';
    const tools =
      source && owner === source.to && by !== 'feishu' && !response && !job
        ? btn('reply', icon('ArrowBendUpLeft') + '回复', 'm-secondary')
        : '';
    return (
      head +
      scroll(
        '<article class="mail-body"><div class="mail-meta">' +
          phase(m, owner) +
          (source?.external ? '<span>来自飞书</span>' : '') +
          '</div><h2>' +
          esc(title) +
          '</h2>' +
          from(source || m) +
          '<div class="md">' +
          markdown((source || m).body) +
          '</div>' +
          ((source || m).files || []).map(fileInfo).join('') +
          (response
            ? '<section class="mail-answer">' +
              from(response) +
              '<div class="md">' +
              markdown(response.body) +
              '</div>' +
              (response.files || []).map(fileInfo).join('') +
              '</section>'
            : !job
              ? '<p class="m-note">' + (m.deferred ? '等横版封面交付后再处理。' : '等待收件方下一次检查。') + '</p>'
              : '') +
          jobInfo +
          '</article>',
        'm-pad',
      ) +
      '<div class="m-actions">' +
      tools +
      btn('write', icon('NotePencil') + '写新邮件', 'm-primary') +
      '</div>'
    );
  }

  function attach(files) {
    const d = s.current.view === 'compose' ? s.compose : mobileChat.draft();
    let total = d.files.reduce((sum, f) => sum + f.size, 0);
    d.fileError = '';
    for (const f of files) {
      if (total + f.size > 8388608) {
        d.fileError = '附件合计超过 8 MiB，超出的文件未加入。';
        continue;
      }
      d.files.push({ name: f.name, size: f.size });
      total += f.size;
    }
  }
  function start(from, to = '', source) {
    s.compose = {
      id: 'd' + s.nextId++,
      from: from === 'all' ? 'joi' : from,
      to,
      subject: source ? '回复：' + source.subject : '',
      body: '',
      files: [],
      replyTo: source?.id,
    };
  }
  function save() {
    const d = s.compose;
    if (!d) return;
    s.mailDrafts = s.mailDrafts.filter((m) => m.id !== d.id);
    if (d.subject.trim() || d.body.trim() || d.files.length || d.to)
      s.mailDrafts.unshift({ ...d, stamp: showStamp(), fileError: '' });
  }
  function post() {
    const d = s.compose;
    if (!canPost()) return;
    const sent = box.send({
      from: d.from,
      to: d.to,
      subject: d.subject.trim(),
      body: d.body.trim(),
      stamp: showStamp(),
      files: d.files,
      ...(d.replyTo ? { replyTo: [d.replyTo] } : {}),
    });
    if (d.replyTo) get(d.replyTo).directReply = sent;
    s.mailDrafts = s.mailDrafts.filter((m) => m.id !== d.id);
    s.owner = d.from;
    s.folder = 'sent';
    s.mailSearch = '';
    s.compose = null;
    return sent;
  }
  const showStamp = mobile.stamp;
  function update() {
    for (const job of box.jobs) {
      const task =
        s.tasks[job.id] ||
        s.add(job.id, job.group, job.title, 'running', job.sources.map((m) => m.body).join('\n'), '', {
          job,
          at: job.brief.stamp || showStamp(),
          lead:
            job.group === 'weekly'
              ? job.brief.bundle === 'cover'
                ? 'tangerine'
                : 'rose'
              : s.groups[job.group].members[0],
          detail: '已收到' + job.sources.length + '封来信，正在核对要求。',
        });
      if (job.reply && !task.delivered) {
        task.delivered = true;
        task.status = 'done';
        task.completedAt = job.reply.stamp || showStamp();
        task.formatted = job.reply.body;
        task.result = pretty(job.reply.body.split('\n\n')[0]);
        s.reports.push(job.id);
      }
    }
    for (const task of Object.values(s.tasks)) {
      const reply = task.request?.job?.reply || task.request?.directReply;
      if (!reply || task.delivered || !task.replies.includes(reply.id)) continue;
      task.delivered = true;
      task.status = 'done';
      task.completedAt = reply.stamp || showStamp();
      task.formatted = reply.body;
      task.result = pretty(reply.body.split('\n\n')[0]);
      s.reports.push(task.id);
    }
  }
  function sync(time) {
    s.elapsed += time - box.now;
    box.tick(time, s.available);
    for (const m of box.letters) m.stamp ??= showStamp();
    update();
  }
  function finish() {
    const waiting = box.jobs.filter((j) => !j.reply);
    for (const job of waiting) {
      const sample = {
        weekly: '**横版封面已完成。**\n\n标题留在左侧，插画和署名放在右边，适合订阅页使用。',
        research: '128 位读者中有 **76 位** 选了 AI 协作。建议从一次具体的工作交接讲起。',
        insights: '上周新增 **86 位** 订阅者。\n\n- 朋友转发带来 52 位\n- 站内推荐带来 34 位',
        site: '订阅页已经为周刊留出位置，标题与配图在手机上分两行显示。',
      };
      const body = job.brief.after
        ? '角标放在封面右上角，保留了右下角的署名。'
        : sample[job.group] || '材料已经整理好，请核对本次交付的要点。';
      box.finish(job, body);
      job.reply.stamp = showStamp();
    }
    update();
    return waiting.length;
  }
  return {
    markdown,
    folders,
    folderRows,
    phase,
    owners,
    recipients,
    mailbox,
    list,
    letter,
    compose,
    start,
    save,
    post,
    canPost,
    jobBar,
    files,
    attach,
    update,
    sync,
    finish,
    get,
    ownerList: (mode) => {
      const ids = mode === 'owners' ? ['all', ...identities()] : mode === 'senders' ? identities() : recipients();
      return ids
        .map((id) =>
          row(
            (mode === 'owners' ? 'owner:' : mode === 'senders' ? 'sender:' : 'recipient:') + id,
            id === 'all' ? icon('Tray') : cluster(id, 36),
            id === 'all' ? '全部邮箱' : name(id),
            mode === 'owners' && id !== 'all' ? mobile.signalText(signal(id)).slice(1) : '',
            (id !== 'all' && mode === 'owners' ? dot(signal(id)) : '') +
              ((mode === 'owners' ? s.owner : mode === 'senders' ? s.compose.from : s.compose.to) === id
                ? icon('Check')
                : ''),
          ),
        )
        .join('');
    },
  };
})();
