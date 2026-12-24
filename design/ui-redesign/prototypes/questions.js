/* global mailUI, $, availableModel, badge, button, context, deliver, esc, face, flowKey, flowRoute, fromAgent,
   groups, mine, msg, navigate, nextId, positions, proposals, render, requestModel, selected,
   settleMessages, startJob, tasks, timeline, touch */
/* exported answerJoi, editQuestion, focusQuestion, joiQuestion, locateQuestion, questionDemo,
   questionRow */

'use strict';

const homeQuestion = () => timeline.joi.find((m) => m.question)?.question;
const pendingHomeQuestion = () => {
  const q = homeQuestion();
  return q && !q.answer ? q : null;
};
function resetForQuestion(path) {
  const t = tasks.story;
  if (path === 'ask-home') return !!homeQuestion()?.answer || !groups.weekly || groups.weekly.archive;
  if (path !== 'ask-group') return false;
  return (
    !t ||
    t.archive ||
    groups.weekly.archive ||
    (t.question
      ? !!t.question.answer
      : t.state !== 'running' || t.history.length || t.notes.length || !t.work[2]?.preparing)
  );
}

function questionDemo(path) {
  const home = path === 'ask-home';
  const t = tasks.story;
  const key = home ? 'joi' : t && flowKey(t);
  const existing = home ? homeQuestion() : t?.question;
  if (!existing) {
    if (resetForQuestion(path)) return 'guide';
    const q = home
      ? {
          id: 'audience',
          request: '帮我给下期周刊列一份采访提纲。',
          title: '这次想采访谁？',
          topic: '确认采访对象',
          hint: '确认后，我就请「灵感周刊」的小墨起草提纲。',
          choices: ['独立创作者', '编辑团队', '读者'],
        }
      : {
          id: 'release',
          title: '周五这期，先发给谁？',
          topic: '确认发布范围',
          hint: '正文和封面都好了。小播会按你的选择准备发布计划，暂不发送。',
          choices: ['全体订阅者', '内测读者', '仅编辑预览'],
        };
    Object.assign(q, { version: 1, choice: '', draft: '', answer: '' });
    if (home) msg(key, mine(q.request));
    else {
      for (const job of t.work.filter((w) => !w.preparing)) {
        settleMessages(t, job);
        job.done = true;
      }
      t.state = 'wait';
      t.question = q;
    }
    msg(key, { question: q });
    positions[key] = null;
  }
  return home ? 'joi' : flowRoute(t);
}

function questionRow(q, task) {
  return button(
    'locateQuestion:' + q.id,
    face('joi', 27) +
      `<span class="grow"><strong>${esc(task?.title || q.topic)}</strong><small>Joi · ${esc(task ? q.topic : q.title)}</small></span>${badge('wait')}`,
    'row',
  );
}
let locatingQuestion = false;
function locateQuestion(id) {
  const t = tasks.story;
  const home = pendingHomeQuestion()?.id === id;
  if (!home && (t?.question?.id !== id || t.state !== 'wait')) return;
  locatingQuestion = true;
  navigate(home ? 'joi' : flowRoute(t));
}
function focusQuestion() {
  if (!locatingQuestion) return;
  locatingQuestion = false;
  const card = $('.joi-question');
  card?.scrollIntoView({ block: 'center' });
  card?.focus({ preventScroll: true });
}

function joiQuestion(q) {
  if (q.answer) return fromAgent('joi', `<div class="bubble">${esc(q.title)}</div>`, 'done', '已回答');
  return fromAgent(
    'joi',
    `<article class="receipt joi-question" tabindex="-1" aria-labelledby="question-${q.id}" data-question="${q.id}:${q.version}">
    <div class="line"><strong id="question-${q.id}">${esc(q.title)}</strong>${badge('wait')}</div>
    <p>${esc(q.hint)}</p>
    <div class="joi-options" role="group" aria-label="任选一项，再次点击取消">
    ${q.choices.map((s, i) => `<button type="button" class="pill joi-option" data-do="joiOption:${i}" aria-pressed="${q.choice === s}">${esc(s)}</button>`).join('')}
    </div>
    <div class="joi-reply"><textarea rows="1" aria-label="回答 Joi" placeholder="自己回答，或补充细节…">${esc(q.draft)}</textarea>
    <button class="pill primary" type="button" data-do="replyJoi:${q.id}:${q.version}" ${q.choice || q.draft.trim() ? '' : 'disabled'}>回答并继续</button></div>
  </article>`,
  );
}

function currentQuestion() {
  const q = context === 'joi' ? pendingHomeQuestion() : selected?.state === 'wait' && selected.question;
  if (q && !q.answer && $('.joi-question')?.dataset.question === q.id + ':' + q.version) return q;
}
function editQuestion(index) {
  const q = currentQuestion();
  if (!q) return;
  const card = $('.joi-question');
  if (index !== undefined) {
    const option = q.choices[index];
    q.choice = q.choice === option ? '' : option;
    card
      .querySelectorAll('.joi-option')
      .forEach((btn, i) => btn.setAttribute('aria-pressed', q.choice === q.choices[i]));
  }
  q.draft = card.querySelector('textarea').value;
  card.querySelector('.primary').disabled = !q.choice && !q.draft.trim();
}

function answerJoi(id, version) {
  const q = currentQuestion();
  if (q?.id !== id || String(q.version) !== version) return;
  const answer = [q.choice, q.draft.trim()].filter(Boolean).join(' · ');
  if (!answer) return;
  if (!availableModel()) return requestModel();
  if (context !== 'joi') mailUI.keep(selected);
  q.answer = answer;
  msg(context, { ...mine(answer), ref: '回答 Joi · ' + q.topic });
  if (context === 'joi') {
    const brief = q.request + '\n采访对象为' + answer;
    if (!groups.weekly || groups.weekly.archive) {
      const choice = nextId();
      proposals[choice] = { text: brief, files: [] };
      msg('joi', { by: 'joi', text: '采访对象记下了。原来的群已不可用，换个群来写提纲？', choice });
    } else {
      const t = deliver(brief, 'weekly', true, null);
      t.summary = '为下期周刊准备采访提纲。';
      Object.assign(t.work[0], {
        title: '起草采访提纲',
        progress: '正在根据你的回答整理采访问题。',
        result: '已按「' + answer + '」整理采访提纲，涵盖创作背景、协作过程和具体案例。',
      });
    }
  } else {
    const t = selected,
      job = t.work.find((w) => w.preparing);
    t.state = 'running';
    Object.assign(job, {
      handoff: '已交给小播整理发布计划。正文和封面沿用刚才的定稿。',
      title: '整理周五发布计划',
      request: '按以下要求拟定周五的发布计划，暂不发送。\n' + answer,
      progress: '正在整理发布范围和核对清单。',
      result: '已按「' + answer + '」准备周五的发布计划，尚未发送。',
      detail: '发布要求为「' + answer + '」。周五先核对名单，再检查预览链接，等待确认后发送。',
      script: [['已记下发布要求「' + answer + '」。'], ['正在核对名单，整理周五的发布清单。']],
    });
    touch(t.group);
    return startJob(t);
  }
  render(true);
}
