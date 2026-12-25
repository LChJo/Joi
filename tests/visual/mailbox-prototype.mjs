// Run with node --test tests/visual/mailbox-prototype.mjs. Only the local design fixture is evaluated.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { URL } from 'node:url';
import { runInNewContext } from 'node:vm';

const source = readFileSync(new URL('../../design/ui-redesign/prototypes/mail-state.js', import.meta.url), 'utf8');
const create = runInNewContext(source + '\ncreateMailState');
const incoming = { from: 'site', to: 'weekly', subject: '封面', body: '给订阅页使用', bundle: 'cover' };

test('J29–30 · independent deliveries, a shared response and a deferred dependency', () => {
  const box = create();
  const a = box.send(incoming);
  const b = box.send({ ...incoming, subject: '署名' });
  const c = box.send({ ...incoming, from: 'joi' });
  const d = box.send({ ...incoming, bundle: '', after: a.id });
  assert.equal(box.signal('weekly'), 'pending');
  box.tick(32999);
  assert.equal(box.jobs.length, 0);
  box.tick(33000);
  assert.equal(box.jobs.length, 2);
  assert.equal(a.job, b.job);
  assert.notEqual(c.job, a.job);
  assert.equal(d.job, undefined);
  assert.equal(box.signal('weekly'), 'pending');
  box.tick(66000);
  assert.equal(box.jobs.length, 2);
  box.finish(a.job, '已交付');
  box.finish(a.job, '重复');
  assert.equal(box.letters.filter(x => x.replyTo).length, 1);
  assert.equal(a.job.reply.replyTo.length, 2);
  assert.equal(box.signal('site'), 'done');
  box.tick(98999);
  assert.equal(d.job, undefined);
  box.tick(99000);
  assert.equal(box.jobs.length, 3);
  assert.ok(d.job);
  assert.equal(box.signal('weekly'), 'running');
  box.finish(c.job, '收到');
  box.finish(d.job, '已交付');
  assert.equal(box.signal('weekly'), 'done');
  for (const m of [a,b,c,d]) box.read(m);
  assert.equal(box.signal('weekly'), '');
  box.tick(720000);
  assert.equal(box.jobs.length, 3);
});

test('J31 · only successful delivery starts five minutes, reopening renews the same task', () => {
  const box = create();
  const m = box.send(incoming);
  box.read(m);
  box.tick(120000);
  const task = m.job;
  box.finish(task, '已核对', false);
  box.tick(600000);
  assert.equal(box.signal('weekly'), 'running');
  assert.equal(task.hidden, false);
  assert.equal(box.letters.length, 1);
  box.finish(task, task.result);
  assert.equal(box.signal('weekly'), 'done');
  box.tick(899999);
  assert.equal(task.hidden, false);
  box.tick(900000);
  assert.equal(task.hidden, true);
  assert.equal(box.signal('weekly'), 'done');
  box.open(m);
  assert.equal(task.hidden, false);
  assert.equal(box.signal('weekly'), '');
  box.tick(1100000);
  box.open(m);
  box.tick(1200000);
  assert.equal(task.hidden, false);
  box.tick(1400000);
  assert.equal(task.hidden, true);
  box.open(m);
  box.hide(task);
  assert.equal(task.hidden, true);
  assert.equal(box.jobs.length, 1);
  assert.equal(box.letters.length, 2);
});

test('J29 · archive is per owner, responses never bounce, merged sources stay isolated', () => {
  const box = create();
  const m = box.send(incoming);
  const other = box.send({ ...incoming, to: 'joi' });
  box.archive(m, 'weekly');
  assert.equal(box.folder('weekly', 'inbox').length, 0);
  assert.equal(box.folder('site', 'sent').length, 2);
  assert.equal(box.folder('weekly', 'archived')[0], m);
  box.tick(120000);
  assert.equal(m.job.group, 'weekly');
  assert.equal(other.job.group, 'site');
  assert.notEqual(m.job, other.job);
  box.archive(m, 'weekly');
  assert.equal(box.folder('weekly', 'inbox')[0], m);
  box.finish(m.job, '答复');
  assert.equal(box.folder('site', 'inbox')[0].from, 'weekly');
  assert.equal(box.folder('weekly', 'sent').length, 1);
  box.tick(360000);
  assert.equal(box.jobs.length, 2);
});

test('J29–31 · an archived pending letter stays discoverable until the result is viewed', () => {
  const box = create();
  const m = box.send(incoming);
  box.archive(m, 'weekly');
  assert.equal(box.signal('weekly', 'archived'), 'pending');
  assert.equal(box.signal('weekly', 'inbox'), '');
  box.tick(120000, () => false);
  assert.equal(m.deferred, true);
  box.tick(240000);
  assert.equal(box.signal('weekly', 'archived'), 'running');
  box.finish(m.job, '已完成');
  box.tick(540000);
  assert.equal(box.signal('weekly', 'archived'), 'done');
  box.read(m);
  assert.equal(box.signal('weekly'), '');
  assert.equal(box.signal('site'), 'done');
  assert.equal(box.jobs.length, 1);
});

test('J30 · a supporting note arriving first does not replace the shared goal', () => {
  const box = create();
  const note = box.send({ ...incoming, subject: '署名' });
  const request = box.send({ ...incoming, title: '制作订阅页横版封面' });
  box.tick(120000);
  assert.equal(note.job, request.job);
  assert.equal(request.job.title, request.title);
  box.finish(request.job, '完成');
  assert.equal(note.job.reply.subject, '回复：制作订阅页横版封面');
});

test('J32 · only delivered replies return to the requesting task, including manual replies', () => {
  const received = [];
  const box = create((message, reply) => received.push([message.origin.taskId, reply.body]));
  const send = taskId => box.send({ ...incoming, origin: { taskId, round: 2 } });
  const a = send('alpha');
  const b = send('beta');
  const mailOnly = box.send({ ...incoming, bundle: '' });
  box.tick(120000);
  assert.notEqual(a.job, b.job);
  box.finish(a.job, '草稿', false);
  assert.deepEqual(received, []);
  box.finish(b.job, '第二项');
  box.finish(b.job, '重复回执');
  box.finish(mailOnly.job, '普通信件');
  box.send({ from: 'weekly', to: 'site', body: '补充说明', replyTo: [a.id] });
  box.send({ from: 'book', to: 'site', body: '其他群', replyTo: [a.id] });
  box.finish(a.job, '最终结论');
  box.tick(480000);
  box.open(a);
  assert.deepEqual(received, [['beta', '第二项'], ['alpha', '补充说明'], ['alpha', '最终结论']]);
});

test('J32 · merged requests in one task append one response with both source ids', () => {
  const received = [];
  const box = create((m, reply) => received.push([m.origin.taskId, Array.from(reply.replyTo)]));
  const a = box.send({ ...incoming, origin: { taskId: 'alpha' } });
  const b = box.send({ ...incoming, origin: { taskId: 'alpha' } });
  box.tick(120000);
  assert.equal(a.job, b.job);
  box.finish(a.job, '整合结论');
  assert.deepEqual(received, [['alpha', [a.id, b.id]]]);
});

test('J31 · dismissing the timer keeps the shared task across expiry, manual hide and reopen', () => {
  const box = create();
  const first = box.send(incoming);
  const second = box.send({ ...incoming, subject: '署名' });
  const ordinary = box.send({ ...incoming, bundle: '' });
  box.tick(120000);
  const job = first.job;
  box.finish(job, '已回复');
  box.finish(ordinary.job, '独立交付');
  box.tick(419999);
  box.keep(job);
  box.keep(job);
  assert.equal(job.expires, undefined);
  box.tick(420000);
  assert.equal(job.hidden, false);
  assert.equal(ordinary.job.hidden, true);
  box.hide(job);
  assert.equal(job.hidden, true);
  box.open(second);
  assert.equal(job.expires, undefined);
  box.tick(9999999);
  assert.equal(job.hidden, false);
  assert.equal(box.folder('weekly', 'sent').length, 2);
});

test('J31 · continuing before delivery also prevents any later automatic hide', () => {
  const box = create();
  const m = box.send(incoming);
  box.tick(120000);
  const job = m.job;
  box.keep(job);
  box.finish(job, '回复待重试', false);
  box.finish(job, '已交付');
  assert.equal(job.expires, undefined);
  box.open(m);
  box.tick(900000);
  assert.equal(job.hidden, false);
  assert.equal(job.expires, undefined);
  assert.equal(box.folder('weekly', 'sent').length, 1);
});

function createFrame() {
  const url = new URL('../../design/ui-redesign/prototypes/mail-window.js', import.meta.url);
  return runInNewContext(readFileSync(url, 'utf8') + '\ncreateMailFrame()');
}

test('J29 · a moved and resized mailbox restores its bounds after maximizing or shrinking the host', () => {
  const frame = createFrame();
  const area = { width: 1440, height: 960 };
  const start = frame.bounds(area);
  frame.adjust(start, 'move', 65, -32, area);
  const moved = frame.bounds(area);
  assert.equal(moved.x, start.x + 65);
  assert.equal(moved.y, start.y - 32);
  frame.adjust(moved, 'se', -380, -180, area);
  const normal = frame.bounds(area);
  assert.equal(normal.width, moved.width - 380);
  assert.equal(normal.height, moved.height - 180);
  frame.toggle(area);
  assert.deepEqual({ ...frame.bounds(area) }, { x: 0, y: 0, ...area });
  const smaller = { width: 640, height: 480 };
  assert.deepEqual({ ...frame.bounds(smaller) }, { x: 0, y: 0, ...smaller });
  frame.toggle(smaller);
  const fitted = frame.bounds(smaller);
  assert.ok(fitted.x >= 0 && fitted.y >= 0 && fitted.x + fitted.width <= 640 && fitted.y + fitted.height <= 480);
  assert.deepEqual(frame.bounds(area), normal);
});

test('J29 · all eight resize handles preserve the opposite edge and keep controls reachable', () => {
  const frame = createFrame();
  const area = { width: 1440, height: 900 };
  const start = { x: 180, y: 100, width: 880, height: 640 };
  for (const side of ['n', 's', 'w', 'e', 'nw', 'ne', 'sw', 'se']) {
    frame.adjust(start, side, 25, 18, area);
    const rect = frame.bounds(area);
    assert.equal(rect.x, 180 + (side.includes('w') ? 25 : 0));
    assert.equal(rect.y, 100 + (side.includes('n') ? 18 : 0));
    assert.equal(rect.x + rect.width, 1060 + (side.includes('e') ? 25 : 0));
    assert.equal(rect.y + rect.height, 740 + (side.includes('s') ? 18 : 0));
  }
  frame.adjust(start, 'nw', 2000, 2000, area);
  const small = frame.bounds(area);
  assert.ok(small.width >= 320 && small.height >= 360);
  frame.adjust(start, 'move', -2000, 2000, area);
  assert.equal(frame.bounds(area).x, 0);
  assert.equal(frame.bounds(area).y + frame.bounds(area).height, area.height);
});

test('J34 · Joi selects an existing group and owns its reply, or answers without a task', () => {
  const box = create();
  const routed = box.send({from: 'site', to: 'joi', subject: '周刊排期', body: '何时交稿？'});
  const direct = box.send({from: 'weekly', to: 'joi', subject: '问候', body: '请帮我润色一句问候'});
  const external = box.send({from: 'external', to: 'joi', subject: '读者投票', body: '分析结果'});
  box.tick(120000);
  assert.equal(routed.job.group, 'weekly');
  assert.equal(external.job.group, 'research');
  assert.equal(direct.job, undefined);
  assert.equal(direct.directReply.from, 'joi');
  assert.equal(direct.directReply.to, 'weekly');
  assert.equal(box.phase(direct), 'done');
  box.finish(routed.job, '已确认');
  box.finish(external.job, '已统计');
  box.tick(240000);
  assert.equal(box.jobs.length, 2);
  assert.equal(routed.job.reply.from, 'joi');
  assert.equal(external.job.reply.from, 'joi');
  assert.equal(box.letters.filter(m => m.replyTo).length, 3);
});
