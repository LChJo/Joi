import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { URL } from 'node:url';
import { JSDOM } from 'jsdom';

const base = new URL('../../design/ui-redesign/prototypes/', import.meta.url);
function open(t, route = 'home') {
  const html = readFileSync(new URL('mobile.html', base), 'utf8');
  const { window: w } = new JSDOM(html, {
    url: 'https://example.invalid/mobile.html#' + route,
    runScripts: 'outside-only',
  });
  const errors = [];
  w.addEventListener('error', (event) => errors.push(event.error?.stack || event.message));
  t.after(() => {
    w.close();
    assert.deepEqual(errors, []);
  });
  const d = w.document;
  w.matchMedia = () => ({ matches: false, addEventListener() {} });
  w.HTMLElement.prototype.scrollIntoView = () => {};
  w.HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  w.HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
  w.eval([...d.scripts].map((el) => readFileSync(new URL(el.getAttribute('src'), base), 'utf8')).join('\n'));
  const $ = (sel) => d.querySelector(sel);
  function click(action) {
    const el = typeof action === 'object' ? action : $('[data-a="' + action + '"]');
    assert.ok(el, 'Missing control ' + String(action));
    assert.ok(!el.disabled, 'Disabled control ' + String(action));
    el.click();
  }
  function input(sel, text) {
    const el = $(sel);
    assert.ok(el, sel);
    el.value = text;
    el.dispatchEvent(new w.Event('input', { bubbles: true }));
  }
  const page = () => $('#screen').textContent;
  const view = () => $('#screen').dataset.view;
  return { w, $, click, input, page, view };
}

test('M01 · pairing, connection loss and legacy mode preserve a usable path', (t) => {
  const { $, click, view, page, input } = open(t, 'pair');
  click('pair:manual');
  input('#pair-code', 'DEMO');
  click('pair:connect');
  assert.equal(view(), 'home');
  input('#draft', '保留在手机上');
  click('demo:offline');
  assert.match(page(), /断开|离线/);
  assert.ok($('#submit').disabled);
  click('reconnect');
  assert.equal($('#draft').value, '保留在手机上');
  click('scene:legacy');
  assert.match(page(), /更新|升级/);
});

test('M02 · Joi dispatch, a report, history, and a single question receipt', (t) => {
  const { click, input, view, page, $ } = open(t);
  assert.equal(view(), 'home');
  click('report:poll');
  assert.equal(view(), 'report');
  assert.match(page(), /128/);
  click('back');
  click('activity');
  click('locate:home');
  click('answer:home:0');
  click('confirm:home');
  assert.ok(!$('[data-a="confirm:home"]'));
  input('#draft', '帮我把周刊稿子排好');
  click('send');
  assert.match(page(), /灵感周刊/);
  assert.equal($('#draft').value, '');
});

test('M03 · a preset creates an empty group, sending creates its first task', (t) => {
  const { click, page, input, view, $ } = open(t, 'groups');
  input('#search', '小墨');
  assert.ok($('[data-a="room:weekly"]'));
  click('new-group');
  click('presets');
  click('preset:ppt');
  click('create');
  assert.equal(view(), 'group');
  assert.match(page(), /小呈|PPT/);
  assert.ok(!$('#tasks'));
  input('#draft', '整理一份演讲稿');
  click('send');
  assert.ok($('#tasks'));
});

test('M04 · parallel tasks keep separate destinations, composers and drafts', (t) => {
  const { $, click, input } = open(t, 'group');
  input('#draft', '这条留给正文');
  click('who');
  click('mention:lime');
  click('task:copy');
  assert.equal($('#draft').value, '');
  input('#draft', '这条给订阅页');
  click('task:story');
  assert.equal($('#draft').value, '这条留给正文');
  assert.match($('#composer').textContent, /@小墨/);
  click('unmention');
  click('mode:new');
  assert.equal($('#draft').value, '');
  input('#draft', '选三篇文章');
  click('send');
  assert.match($('#tasks button').textContent, /选三篇文章/);
  click('task:copy');
  assert.equal($('#draft').value, '这条给订阅页');
  click('task:story');
  assert.equal($('#draft').value, '这条留给正文');
});

test('M05 · progress, member chat and complete handoff stay attached to the task', (t) => {
  const { click, page, view, $ } = open(t, 'group');
  click('goal');
  assert.match($('#sheet').textContent, /小播/);
  click('close');
  click('partner:lime');
  assert.equal(view(), 'partner');
  assert.ok($('#screen details'));
  click('back');
  click('conclusion:tangerine');
  assert.match(page(), /封面/);
  assert.equal(view(), 'conclusion');
});

test('M06 · mail respects identity, draft ownership and the 8 MiB attachment budget', (t) => {
  const { $, w, click, input, page, view } = open(t, 'mail');
  click('owners');
  click('owner:weekly');
  click('write');
  click('recipients');
  click('recipient:site');
  input('#mail-subject', '周刊排版');
  input('#mail-text', '请帮忙核对图片大小。');
  const file = $('#files');
  Object.defineProperty(file, 'files', {
    value: [
      { name: 'a.png', size: 8388608 },
      { name: 'b.png', size: 3 },
    ],
  });
  file.dispatchEvent(new w.Event('change', { bubbles: true }));
  assert.match(page(), /a.png/);
  assert.match(page(), /8 M/);
  click('remove-file:0');
  click('back');
  click('folder:drafts');
  click($('[data-a^="edit-draft:"]'));
  assert.equal($('#mail-subject').value, '周刊排版');
  click('post');
  assert.equal(view(), 'mail');
  assert.match(page(), /周刊排版/);
  click($('[data-a^="read:"]'));
  click('archive-mail');
  click('folder:archived');
  assert.match(page(), /周刊排版/);
  click($('[data-a^="read:"]'));
  click('restore-mail');
  click('folder:sent');
  assert.match(page(), /周刊排版/);
});

test('M07 · a cross-group mention updates only its source task, even after switching', (t) => {
  const { $, click, page, input } = open(t, 'group');
  click('who');
  click('to:research');
  input('#draft', '请核对票数');
  assert.match($('#composer').textContent, /回信/);
  click('send');
  assert.match(page(), /请核对票数/);
  click('task:copy');
  input('#draft', '未发送的修改');
  click('demo:check');
  click('demo:finish');
  assert.doesNotMatch(page(), /请核对票数/);
  assert.equal($('#draft').value, '未发送的修改');
  click('task:story');
  assert.match(page(), /已写入/);
  assert.equal((page().match(/请核对票数/g) || []).length, 1);
});

test('M08 · a temporary tab hides and reopens by mail, retaining it cancels further expiration', (t) => {
  const { click, view, $, page } = open(t, 'mailtask');
  assert.match(page(), /后隐藏/);
  click('hide-job');
  assert.equal(view(), 'letter');
  click('open-job');
  assert.match(page(), /05:00/);
  click('demo:expire');
  assert.ok(!$('[data-a="keep-job"]'));
  click('scene:letter');
  click('open-job');
  click('keep-job');
  click('demo:expire');
  assert.match(page(), /已保留/);
  assert.ok(!$('[data-a="keep-job"]'));
});

test('M08 · an actual follow-up keeps the task, typing alone does not', (t) => {
  const { click, page, input } = open(t, 'mailtask');
  input('#draft', '改成小尺寸也看得清的版本');
  assert.match(page(), /后隐藏/);
  click('send');
  click('demo:expire');
  assert.match(page(), /已保留/);
  assert.match(page(), /改成小尺寸/);
});

test('M09 · results open formatted, archived copies can return to the task', (t) => {
  const { click, $, view } = open(t, 'letter');
  assert.ok($('#screen .md strong'));
  assert.equal($('#screen .mail-answer .md h3').textContent, '这期聊什么');
  assert.match($('#screen .mail-answer .md h3 + p').textContent, /初稿/);
  click('open-job');
  assert.equal(view(), 'group');
  click('return-letter');
  assert.equal(view(), 'letter');
});

test('M10 · all review scenes render locally and include an accessible heading', (t) => {
  const { $, click } = open(t);
  for (const scene of [
    'home',
    'groups',
    'group',
    'goal',
    'partner',
    'activity',
    'ask',
    'groupask',
    'new',
    'mail',
    'letter',
    'compose',
    'mailtask',
    'report',
    'error',
    'connection',
    'pair',
    'legacy',
    'empty',
    'offline',
    'loading',
  ]) {
    click('scene:' + scene);
    assert.ok($('#screen h1') || $('#sheet h2'), scene);
  }
});

test('M04 · a group opens its latest work, new-task drafts survive a round trip', (t) => {
  const { click, $, input } = open(t, 'groups');
  click('room:weekly');
  assert.match($('#tasks [aria-pressed=true]').textContent, /AI 协作/);
  assert.match($('#tasks button').textContent, /AI 协作/);
  click('mode:new');
  input('#draft', '另一篇新稿');
  click('back');
  click('room:weekly');
  assert.equal($('#draft').value, '另一篇新稿');
  click('mode:follow');
  assert.equal($('#draft').value, '');
  click('goal');
  click('stop:story');
  click('stop-now:story');
  assert.match($('#feed').textContent, /已暂停/);
  click('resume:story');
  assert.match($('#feed').textContent, /进行中/);
});

test('M06 · a visit via the group envelope never overwrites the global mailbox', (t) => {
  const { click, $, view } = open(t, 'mail');
  click('owners');
  click('owner:joi');
  click('folder:sent');
  click('root:groups');
  click('mailbox:weekly');
  assert.equal(view(), 'mail');
  click('back');
  assert.equal(view(), 'groups');
  click('root:mail');
  assert.match($('.owner-title').textContent, /Joi/);
  assert.equal($('[data-a="folder:sent"]').getAttribute('aria-pressed'), 'true');
  click('owners');
  click('owner:site');
  click('root:home');
  click('root:mail');
  assert.match($('.owner-title').textContent, /官网改版/);
});

test('M06 · a reply keeps the original sender and recipient and shows its attachments', (t) => {
  const { click, $, input, w } = open(t, 'mail');
  click($('[data-a^="read:"][data-a$=":weekly"]'));
  click('reply');
  assert.ok(!$('[data-a="recipients"]:enabled'));
  assert.ok(!$('[data-a="senders"]:enabled'));
  input('#mail-text', '请看角标位置。');
  const file = $('#files');
  Object.defineProperty(file, 'files', { value: [{ name: '角标.png', size: 561 }] });
  file.dispatchEvent(new w.Event('change', { bubbles: true }));
  click('post');
  click($('[data-a^="read:"]'));
  assert.match($('.mail-answer').textContent, /角标.png/);
});

test('M07 · receipt-side and sender-side read flags stay independent, including archived mail', (t) => {
  const { click, $, input } = open(t, 'mail');
  click('owners');
  click('owner:weekly');
  click('write');
  click('recipients');
  click('recipient:research');
  input('#mail-subject', '核对初稿');
  input('#mail-text', '请帮忙核对天数。');
  click('post');
  click('demo:check');
  click('demo:finish');
  input('#mail-search', '核对初稿');
  click($('[data-a^="read:"]'));
  click('open-job');
  click('return-letter');
  click('back');
  click('owners');
  click('owner:research');
  const row = $('[data-a^="read:"]');
  assert.match(row.textContent, /核对初稿/);
  assert.match(row.textContent, /回信未读/);
  click(row);
  click('archive-mail');
  click('folder:archived');
  assert.match($('[data-a^="read:"]').textContent, /已查看/);
});

test('M10 · review board keeps routes and focus links in sync', (t) => {
  const html = readFileSync(new URL('mobile-board.html', base), 'utf8');
  const { window: w } = new JSDOM(html, {
    url: 'https://example.invalid/mobile-board.html',
    runScripts: 'outside-only',
  });
  t.after(() => w.close());
  const d = w.document;
  w.eval(readFileSync(new URL('mobile-board.js', base), 'utf8'));
  for (const [id, scenes] of Object.entries({
    roots: ['home', 'groups', 'mail'],
    work: ['group', 'goal', 'partner'],
    post: ['compose', 'letter', 'mailtask'],
  })) {
    d.querySelector('[data-set="' + id + '"]').click();
    const frames = [...d.querySelectorAll('iframe')];
    assert.equal(frames.length, 3);
    assert.deepEqual(
      frames.map((f) => f.getAttribute('src')),
      scenes.map((s) => 'mobile.html#' + s),
    );
    for (const f of frames) assert.ok(f.title && d.querySelector('a[href="' + f.getAttribute('src') + '"]'));
  }
});

test('M04 · task-local new mode and a cross-group request never reuse the old task id', (t) => {
  const { click, $, input, page } = open(t, 'group');
  click('mode:new');
  input('#draft', '查证读者偏好');
  click('task:copy');
  assert.equal($('#draft').value, '');
  click('task:story');
  assert.equal($('#draft').value, '查证读者偏好');
  click('who');
  click('to:research');
  assert.match($('#composer').textContent, /新任务/);
  click('send');
  assert.ok($('.m-mini'));
  assert.match($('#tasks [aria-pressed=true]').textContent, /查证读者偏好/);
  click('task:story');
  click('demo:check');
  click('demo:finish');
  assert.doesNotMatch(page(), /查证读者偏好.*已写入/s);
  assert.ok(!$('.m-mini'));
  click($('#tasks [data-a^="task:local"]'));
  assert.match($('.m-mini').textContent, /已写入任务上下文/);
});

test('M05 · a direct update to a newly involved partner has a durable card', (t) => {
  const { click, $, input, page } = open(t, 'group');
  click('task:copy');
  click('who');
  click('mention:lime');
  input('#draft', '请帮忙校对');
  click('send');
  assert.ok($('[data-a="partner:lime"]'));
  click('partner:lime');
  assert.match(page(), /请帮忙校对/);
  click('back');
  click('task:story');
  assert.doesNotMatch(page(), /请帮忙校对/);
});

test('M08 · routed mail has an identifiable source and merged requests share one work item', (t) => {
  const { click, $, page } = open(t, 'mailtask');
  assert.ok($('.dispatch [data-a="return-letter"]'));
  assert.match($('.dispatch').textContent, /飞书/);
  assert.doesNotMatch(page(), /原群已删除/);
  assert.ok(!$('#feed .m-msg.self'));
  click('scene:mail');
  click('demo:check');
  assert.match($('#letters').textContent, /等待依赖/);
  click('owners');
  click('owner:weekly');
  const cover = [...$('#letters').querySelectorAll('button')].find((e) => e.textContent.includes('订阅页横版封面'));
  click(cover);
  assert.match(page(), /合并 2 封/);
  click('open-job');
  assert.equal($('#tasks').querySelectorAll('[data-a^="task:mailjob"]').length, 2);
  assert.ok(!$('[data-a="keep-job"]'));
  click('demo:finish');
  assert.ok($('[data-a="keep-job"]'));
  click('return-letter');
  click('back');
  click('demo:check');
  assert.doesNotMatch($('#letters').textContent, /等待依赖/);
});

test('M09 · formatted mail is inert, can show a wide table and never leaks raw markup into reports', (t) => {
  const { click, $, input } = open(t, 'compose');
  click('recipients');
  click('recipient:site');
  input('#mail-subject', '一封带格式的信');
  input(
    '#mail-text',
    '## 先核对标题\n一段 **加粗** 文本\n\n| 列一 | 列二 |\n| --- | --- |\n| 表格 | 合计 |\n\n<img src=x onerror=alert(1)>',
  );
  click('post');
  click($('[data-a^="read:"]'));
  assert.ok($('.md strong'));
  assert.ok($('.md .table-x table td'));
  assert.ok(!$('.md img'));
  assert.ok($('.md').textContent.includes('<img'));
  click('scene:mailtask');
  assert.ok(!$('.summary').textContent.includes('##'));
  click($('[data-a^="report:"]'));
  assert.ok($('.md strong'));
});

test('M01 · host compatibility, sample connection and pairing retry', (t) => {
  const { click, view, $ } = open(t, 'pair');
  click('pair:scan');
  click('pair:expired');
  assert.match($('#sheet').textContent, /过期/);
  click('pair:scan');
  click('pair:connect');
  assert.equal(view(), 'home');
  click('connection');
  click('diag');
  assert.match($('#sheet').textContent, /上次同步/);
  click('close');
  click('scene:legacy');
  click('root:home');
  click('plus');
  assert.ok(!$('#sheet [data-a="write-joi"]'));
  click('close');
  click('root:groups');
  click('room:weekly');
  click('who');
  assert.ok(!$('#sheet [data-a^="to:"]'));
  assert.ok($('#sheet [data-a^="mention:"]'));
});

test('M02 · versions, paired source, and recovery do not duplicate a dispatch', (t) => {
  const { click, $, view, page } = open(t);
  click('report:poll');
  click('version:1');
  assert.match(page(), /92/);
  click('room:research:poll');
  click('back');
  assert.equal(view(), 'report');
  assert.equal($('[data-a="version:1"]').getAttribute('aria-pressed'), 'true');
  click('scene:error');
  click('retry:home');
  assert.ok(!$('.m-problem'));
  assert.equal((page().match(/已恢复/g) || []).length, 1);
  click('scene:groupask');
  click('answer:copy:1');
  click('confirm:copy');
  assert.ok(!$('[data-a="confirm:copy"]'));
  assert.match($('.q-card').textContent, /已回答/);
});

test('M03 · schedule editing uses short task titles, saves the selected plan, and can bind an empty group', (t) => {
  const { click, $, input } = open(t);
  click('more');
  click('schedule');
  click('plan:new');
  click('plan-room:weekly');
  click('plan-task:story');
  input('#plan-text', '核对周刊的图和文。');
  click('save-plan:story');
  click('schedule');
  assert.match($('#sheet').textContent, /第 07 期/);
  click('edit-plan:story');
  assert.equal($('#plan-text').value, '核对周刊的图和文。');
  click('close');
  click('scene:new');
  click('preset:meeting');
  click('create');
  click('back');
  click('root:home');
  click('more');
  click('schedule');
  click('plan:new');
  click($('#sheet [data-a^="plan-room:group"]'));
  assert.match($('#sheet').textContent, /默认/);
  assert.match($('#sheet').textContent, /首次运行/);
});

test('M05 · a scheduled partner can be contacted while preparing and will keep the insert visible', (t) => {
  const { click, $, input } = open(t, 'group');
  click('who');
  click('mention:rose');
  input('#draft', '排在周五的上午');
  click('send');
  assert.ok($('[data-a="partner:rose"]'));
  click('partner:rose');
  assert.match($('#feed').textContent, /排在周五的上午/);
});

test('M02 · writing the first message does not inject the populated conversation', (t) => {
  const { click, $, input, page } = open(t, 'empty');
  assert.match(page(), /今天想一起做什么/);
  input('#draft', '帮我排周刊');
  click('send');
  assert.ok($('.receipt'));
  assert.ok(!$('.poll-card'));
  assert.ok(!$('.q-card'));
});

test('M04 · a reply that arrives while typing keeps the same task, draft focus and caret', (t) => {
  const { click, $, w, input } = open(t, 'group');
  const field = $('#draft');
  input('#draft', '保留正在编辑的内容');
  field.focus();
  field.setSelectionRange(3, 5);
  click('demo:check');
  assert.equal(w.document.activeElement.id, 'draft');
  assert.equal($('#draft').selectionStart, 3);
  assert.equal($('#draft').selectionEnd, 5);
  assert.equal($('#draft').value, '保留正在编辑的内容');
  assert.match($('#tasks [aria-pressed=true]').textContent, /AI 协作/);
});

test('M09 · inbox labels report processing state without relying on color, including archived alerts', (t) => {
  const { click, $ } = open(t, 'group');
  assert.match(
    $('[data-a="mailbox:weekly"]').ariaLabel || $('[data-a="mailbox:weekly"]').getAttribute('aria-label'),
    /待处理/,
  );
  click('mailbox:weekly');
  click($('[data-a^="read:"]'));
  click('archive-mail');
  assert.ok($('[data-a="folder:archived"] .pending'));
  click('demo:check');
  click('demo:finish');
  click('demo:check');
  assert.ok($('[data-a="folder:archived"] .running'));
  click('demo:finish');
  assert.ok($('[data-a="folder:archived"] .done'));
});

test('M10 · opening a panel from a deep link can go back twice without leaving the demo', (t) => {
  const { click, w, $, view } = open(t, 'group');
  const pop = () => w.dispatchEvent(new w.PopStateEvent('popstate', { state: { mobile: true } }));
  click('goal');
  assert.ok(w.history.length > 1);
  pop();
  assert.ok(!$('#sheet').open);
  assert.equal(view(), 'group');
  pop();
  assert.equal(view(), 'groups');
});

test('M04 · two unsent new tasks stay separate, and @ on a card refers to that task', (t) => {
  const { click, $, input } = open(t, 'group');
  click('mode:new');
  input('#draft', '从正文开始');
  click('task:copy');
  click('mode:new');
  assert.equal($('#draft').value, '');
  input('#draft', '从文案开始');
  click('task:story');
  assert.equal($('#draft').value, '从正文开始');
  click($('.work-card [data-a="mention:lime"]'));
  assert.match($('#composer').textContent, /在当前任务中对话/);
  assert.equal($('#draft').value, '');
  click('mode:new');
  assert.equal($('#draft').value, '从正文开始');
});

test('M07 · the first @group source task names the real recipient instead of a local stand-in', (t) => {
  const { click, $, input } = open(t, 'group');
  click('mode:new');
  click('who');
  click('to:research');
  input('#draft', '了解读者的期待');
  click('send');
  click('goal');
  assert.match($('#sheet').textContent, /读者研究/);
  assert.ok(!$('#sheet [data-a="partner:lime"]'));
});
