/* exported createMailState */
'use strict';

// The demo clock is in milliseconds. A brief's bundle and after fields stand in for Joi's planning decision.
function createMailState(onReply = () => {}) {
  const period = 120000;
  const lifetime = 300000;
  const letters = [], jobs = [];
  let now = 0, next = period;
  function send(data) {
    const mail = { ...data, id: 'm' + (letters.length + 1), at: now, viewed: false, archived: new Set() };
    letters.unshift(mail);
    if (mail.replyTo?.length) {
      const targets = new Set();
      for (const sourceId of mail.replyTo) {
        const request = letters.find(m => m.id === sourceId);
        if (!request?.origin || request.from !== mail.to || request.to !== mail.from) continue;
        const taskId = request.origin.taskId;
        if (targets.has(taskId)) continue;
        targets.add(taskId);
        onReply(request, mail);
      }
    }
    return mail;
  }
  function folder(owner, key) {
    return letters.filter(m => {
      if (m.from !== owner && m.to !== owner) return false;
      if (m.archived.has(owner)) return key === 'archived';
      return key === (m.from === owner ? 'sent' : 'inbox');
    });
  }
  function archive(mail, owner) {
    if (mail.archived.has(owner)) mail.archived.delete(owner);
    else mail.archived.add(owner);
  }
  function phase(m) {
    if (m.replyTo || m.job?.reply) return m.viewed ? 'read' : 'done';
    return m.job ? 'running' : 'pending';
  }
  function read(m) {
    if (phase(m) === 'done') m.viewed = true;
  }
  function signal(owner, key) {
    const scope = key ? folder(owner, key) : letters;
    const states = new Set(scope.filter(m => m.to === owner).map(phase));
    return ['pending', 'running', 'done'].find(s => states.has(s)) || '';
  }
  function check(available) {
    const batches = new Map();
    for (const m of [...letters].reverse()) {
      if (phase(m) !== 'pending') continue;
      const group = m.to === 'joi' ? m.from : m.to;
      const dependency = m.after && letters.find(other => other.id === m.after);
      if (!available(group) || (m.after && !dependency?.job?.reply)) {
        m.deferred = true;
        continue;
      }
      const key = JSON.stringify([m.to, m.from, m.origin?.taskId || null, m.bundle || null, m.bundle ? null : m.id]);
      if (!batches.has(key)) batches.set(key, []);
      batches.get(key).push(m);
    }
    for (const sources of batches.values()) {
      const first = sources.find(s => s.title) || sources[0];
      const job = {
        id: 'mailjob' + (jobs.length + 1), sources, brief: first, started: now, hidden: false,
        group: first.to === 'joi' ? first.from : first.to,
        title: first.title || Array.from(first.subject).slice(0, 14).join(''),
      };
      for (const m of sources) { m.job = job; m.deferred = false; }
      jobs.push(job);
    }
  }
  function tick(time, available = () => true) {
    now = Math.max(now, time);
    if (now >= next) {
      next += (Math.floor((now - next) / period) + 1) * period;
      check(available);
    }
    for (const job of jobs) if (job.expires <= now) hide(job);
  }
  function finish(job, result, delivered = true) {
    if (job.reply) return;
    job.result = result;
    if (!delivered) return;
    const source = job.sources[0];
    job.reply = send({
      from: source.to, to: source.from, subject: '回复：' + job.title, body: result,
      replyTo: job.sources.map(m => m.id), job,
    });
    if (!job.kept) job.expires = now + lifetime;
  }
  function open(mail) {
    const job = mail.job;
    if (!job) return;
    read(mail);
    job.hidden = false;
    if (job.reply && !job.kept) job.expires = now + lifetime;
  }
  function keep(job) {
    job.kept = true;
    delete job.expires;
  }
  function hide(job) {
    if (!job.reply) return;
    job.hidden = true;
    delete job.expires;
  }
  return { letters, jobs, send, folder, archive, signal, phase, read, open, finish, keep, hide, tick,
    get next() { return next; }, get now() { return now; } };
}
