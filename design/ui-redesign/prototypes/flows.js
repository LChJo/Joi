/* global mailUI, badge, button, cover, decisionNote, deliveryTextBlock, discussionLog, discussionSlot, drawer,
   esc, face, fromAgent, go, groupRoute, groups, icon, joiArt, list, liveActivity, livePreview,
   memberChat, memberChatRoute, memberHeading, memberRoute, mine, moreButton, msg, page, panel, people,
   pill, primary, receiptHead, render, row, settleMessages, states, taskRoute, tasks, teamFaces,
   timeline, touch */
/* exported bindFlowBar, agentCard, agentTasks, assignmentDetail, bookExample, complete, completionMessage, flowBar,
   flowHint, followUpMember, hideGoals, selectFlow, selected, sendChoices, showReportHistory, startJob,
   weeklyExample, wideGoals */

'use strict';

// The group owns its members. Each goal owns a conversation, a draft and its agent updates.
const flowKey = (t) => 'flow' + t.id;
const flowRoute = (t) => groupRoute(t.group, 'flow/' + t.id);
const jobRoute = (t, job) => groupRoute(t.group, 'work/' + t.id + '/' + job.id);
const memberNames = (ids) => ids.map((id) => people[id][0]).join('、');
const currentMembers = (t) => [...new Set(t.work.filter((w) => !w.preparing).map((w) => w.agent))];
const taskCredit = (t) => memberNames(currentMembers(t)) || 'Joi';
const taskFaces = (t, size) => (currentMembers(t).length ? teamFaces(currentMembers(t), size) : joiArt(size));
const taskStatus = (t) => badge(t.state);
const wideGoals = matchMedia('(min-width:1171px)');
let selected,
  hideGoals = false;
function selectFlow(group, panel, target) {
  const g = groups[group];
  const explicit = ['task', 'report', 'work', 'chat', 'flow', 'layer'].includes(panel) && tasks[target];
  const available = list(group);
  const chosen =
    available.find((t) => t === explicit) ||
    available.find((t) => t.id === g.selected) ||
    available.find((t) => !['done', 'stopped'].includes(t.state)) ||
    available.at(-1);
  g.selected = chosen?.id;
  return chosen;
}
function jobState(t, w) {
  if (w.done) return 'done';
  if (w.preparing && t.state === 'wait' && t.question) return 'preparing';
  if (t.state !== 'running') return t.state;
  return w.preparing ? 'preparing' : 'running';
}
function agentTasks(id, group) {
  return list(group).flatMap((t) => {
    const job =
      t.work.find((w) => w.agent === id) || t.history.flatMap((v) => v.work).findLast((w) => w.agent === id);
    return job ? [{ ...t, state: jobState(t, job), assignment: job }] : [];
  });
}
function flowBar(t) {
  const choices = list(t.group).reverse();
  const long = choices.length >= 8;
  const tabs = choices.map((x) => `<div class="flow-item">
    <button class="flow-tab" role="tab" data-do="go:${flowRoute(x)}" title="${esc(x.title)} · ${states[x.state]}"
      aria-selected="${x === t}" ${x === t ? 'aria-current="page"' : ''}>
      <span class="flow-dot ${x.state}" aria-label="${states[x.state]}"></span>${x.mail ? icon('EnvelopeSimple') : ''}<span>${esc(x.title)}</span>
    </button>${moreButton('task', x.id)}</div>`).join('');
  const picker = choices.length > 1 ? `<div class="task-switcher">
    <button class="switch-task" type="button" title="切换任务" aria-label="切换任务" aria-haspopup="listbox"
      aria-expanded="false" aria-controls="task-options">${icon('CaretDown')}</button>
    <div class="task-popover" hidden>
      ${long ? `<label class="task-filter">${icon('MagnifyingGlass')}<input type="search" placeholder="搜索任务" aria-label="搜索任务"></label>` : ''}
      <div id="task-options" class="task-options" role="listbox" aria-label="任务对话">
        ${choices.map(x => `<button type="button" role="option" aria-selected="${x === t}" data-do="go:${flowRoute(x)}">
          <span class="flow-dot ${x.state}"></span>
          <span class="option-title" title="${esc(x.title)}">${x.mail ? icon('EnvelopeSimple') : ''}<span>${esc(x.title)}</span></span><small>${states[x.state]}</small>${x === t ? icon('Check') : ''}
        </button>`).join('')}
      </div>
      <p role="status" hidden>没有找到任务</p>
    </div>
  </div>` : '';
  return `<div class="flow-bar"><nav class="flow-tabs${long ? ' long' : ''}" role="tablist" aria-label="任务对话">${tabs}</nav>${picker}</div>`;
}
function bindFlowBar() {
  const strip = document.querySelector('.flow-tabs');
  const toggle = document.querySelector('.switch-task');
  if (!strip || !toggle) return;
  let drag, moved = false;
  strip.onpointerdown = (event) => {
    moved = false;
    if (event.button || !event.isPrimary || event.pointerType === 'touch' || strip.scrollWidth <= strip.clientWidth) return;
    (event.target.closest('button') || strip).setPointerCapture(event.pointerId);
    drag = { x: event.clientX, left: strip.scrollLeft };
  };
  strip.onpointermove = (event) => {
    if (!drag) return;
    const delta = event.clientX - drag.x;
    if (!moved && Math.abs(delta) < 4) return;
    moved = true;
    strip.dataset.panning = 'true';
    strip.scrollLeft = drag.left - delta;
  };
  strip.onlostpointercapture = () => {
    drag = null;
    delete strip.dataset.panning;
  };
  strip.onclick = (event) => {
    if (moved && event.detail) {
      event.preventDefault();
      event.stopPropagation();
    }
  };
  const picker = toggle.parentElement;
  const popover = picker.querySelector('.task-popover');
  const search = popover.querySelector('input');
  const options = [...popover.querySelectorAll('[role=option]')];
  const active = options.find(row => row.getAttribute('aria-selected') === 'true');
  const filter = () => {
    const query = search?.value.trim().toLocaleLowerCase() || '';
    for (const option of options) option.hidden = !option.querySelector('.option-title').textContent.toLocaleLowerCase().includes(query);
    popover.querySelector('p').hidden = options.some(option => !option.hidden);
  };
  if (search) search.oninput = filter;
  toggle.onclick = () => {
    popover.hidden = !popover.hidden;
    toggle.setAttribute('aria-expanded', String(!popover.hidden));
    if (popover.hidden) return;
    if (search) search.value = '';
    filter();
    (search || active).focus({ preventScroll: true });
    active.scrollIntoView({ block: 'nearest' });
  };
  picker.onkeydown = (event) => {
    if (popover.hidden || event.isComposing) return;
    const shown = options.filter(row => !row.hidden);
    const index = shown.indexOf(event.target);
    if (event.key === 'Escape') {
      event.stopPropagation();
      toggle.click();
      toggle.focus();
    } else if (event.key === 'Enter' && event.target === search) {
      shown[0]?.click();
    } else if (event.key === 'ArrowDown') {
      shown[index + 1]?.focus();
    } else if (event.key === 'ArrowUp') {
      (index === 0 ? search : shown.at(index === -1 ? -1 : index - 1))?.focus();
    } else return;
    event.preventDefault();
  };
}
function dismissTaskPicker(event) {
  const toggle = document.querySelector('.switch-task[aria-expanded="true"]');
  if (toggle && !toggle.parentElement.contains(event.target)) toggle.click();
}
document.addEventListener('pointerdown', dismissTaskPicker, true);
document.addEventListener('focusin', dismissTaskPicker, true);
function sendChoices(t, d) {
  if (!t) return '<small class="first-task">发起新任务</small>';
  const choice = (key, label, active, title) =>
    `<button data-do="mode:${key}" aria-pressed="${active}" title="${title}">${label}</button>`;
  return `<div class="send-choices" role="group" aria-label="发送方式">
    ${choice('continue', '续聊', !d.newTask, '发到当前任务')}
    ${choice('new', icon('Plus') + '新任务', !!d.newTask, '另开一条任务对话')}
  </div>`;
}
function addressedWork(t, agent) {
  const current = t.work.find((job) => job.agent === agent);
  if (current) return current;
  return timeline[flowKey(t)]?.findLast((m) => m.job?.agent === agent)?.job;
}
function flowHint(t, d, g) {
  if (!t) return '告诉「' + g.name + '」想做什么…';
  if (d.newTask) return '说说新任务，发送后单独开一条对话…';
  if (d.at && ['running', 'done'].includes(t.state)) {
    const job = addressedWork(t, d.at),
      name = people[d.at][0];
    if (t.state === 'done' || job?.done) return '和' + name + '开启新一轮，接下来想做什么？';
    if (!job || job.preparing) return '给' + name + '留言，由 Joi 安排…';
    return '给' + name + '补充要求，或问问当前进展…';
  }
  if (t.state === 'running') return '给「' + t.title + '」补充要求…';
  if (t.state === 'wait') return '补充信息，原问题仍可在卡片上回答…';
  if (t.state === 'done') return '基于「' + t.title + '」的结果，说说下一步…';
  return '给「' + t.title + '」留言，恢复后继续处理…';
}
function beginWork(t, work) {
  t.work = work;
  work.forEach((w, i) => {
    w.request ??= t.roundRequest || t.request;
    if (t.mailContext?.length) w.mailContext = t.mailContext.slice();
    w.delegated = !!t.fromJoi && !t.history.length;
    w.id = 'r' + t.history.length + 'a' + i;
    if (t.state === 'done') w.done = true;
    if (!w.preparing) msg(flowKey(t), { task: t.id, job: w });
  });
}
function uniqueTaskTitle(group, title, self) {
  const names = new Set(
    Object.values(tasks)
      .filter((item) => item.group === group && item !== self)
      .map((item) => item.title),
  );
  const original = title;
  for (let n = 2; names.has(title); n++) title = original + '（' + n + '）';
  return title;
}
function createTask(id, group, owner, title, state, summary, extra = {}) {
  title = uniqueTaskTitle(group, title);
  const t = (tasks[id] = { id, group, owner, title, state, summary, history: [], notes: [], ...extra });
  const key = flowKey(t);
  if (!t.mail && !groups[group].selected && timeline[group]?.length) {
    timeline[key] = timeline[group];
    mailUI.attach(t, timeline[key]);
    delete timeline[group];
  }
  if (t.request) {
    msg(
      key,
      t.fromJoi
        ? {
            by: 'joi',
            role: t.mail ? '邮件任务' : '代你发起',
            text: t.request,
            decision: t.arrangement ? { label: '分工依据', text: t.arrangement } : null,
          }
        : mine(t.request),
    );
  }
  beginWork(
    t,
    extra.work || [{ agent: owner, title, progress: summary, result: state === 'done' ? summary : '' }],
  );
  if (state === 'done') publishReport(t);
  return id;
}
function bookExample() {
  createTask(
    'list',
    'book',
    'lime',
    '下次共读书目',
    'done',
    '《看不见的城市》以 12 票入选，两周共读计划已排好。',
    {
      request: '从大家推荐的书里选出下次共读的书目，再排一份两周的阅读计划。',
      file: '共读计划.md',
      evidence: '《看不见的城市》获得 18 票中的 12 票。全书九章，分成五章和四章，第二周能多留一些讨论时间。',
      work: [
        {
          agent: 'violet',
          title: '筛选候选书目',
          result: '从 9 本推荐里选出 3 本适合两周读完的书。',
          detail: '筛选时考虑了篇幅和讨论空间。《看不见的城市》可以按城市主题分别阅读，适合分两次交流。',
        },
        {
          agent: 'blue',
          stage: 1,
          title: '核对读者投票',
          result: '18 份有效投票中，《看不见的城市》拿到 12 票。',
          detail: '得票率为 66.7%。另外两本合计 6 票，即使这 6 票都投给同一本书，首选也不会改变。',
        },
        {
          agent: 'lime',
          stage: 2,
          title: '编排两周共读计划',
          result: '第一周读前五章，第二周读完余下四章，周日一起聊聊最喜欢的城市。',
          detail: '第一周每人摘录一段城市描写。第二周带着摘录参加讨论，比较同一座城市给大家留下的不同印象。',
        },
      ],
    },
  );
  tasks.list.body = tasks.list.work.map((w) => w.result).join('\n');
}
function weeklyExample() {
  createTask('story', 'weekly', 'lime', '第 07 期 · AI 协作', 'running', '完成本期周刊的正文、封面和发布计划。', {
    request: '这期写 AI 协作。用三份访谈写稿，配好封面，周五发布。',
    fromJoi: true,
    arrangement: '小墨和小绘都可以直接用访谈素材开工。初稿确定篇幅后，小播就能排期。',
    work: [
      {
        agent: 'lime',
        title: '撰写协作故事',
        progress: '整理了 3 份访谈，正在写三人接力创作的开场。',
        result: '已写好导语和三个协作案例，核对了引用与署名。',
        detail:
          '开头从三人交接同一篇稿子写起。正文按起草、资料核实和校对展开，每段保留一处人工修改，说明为什么采纳或舍弃 AI 的建议。',
      },
      {
        agent: 'tangerine',
        title: '设计周刊封面',
        progress: '正在用三个角色画出接力创作的场景。',
        result: '封面已完成，采用三人接力的构图。',
        detail: '三个角色从左到右传递一页稿纸，对应起草、查证、校对。上方留白放刊名和期号。',
      },
      {
        agent: 'rose',
        stage: 1,
        title: '安排周五发布',
        handoff: '初稿已定，我让小播先排周五的发布时间。小绘继续完成封面。',
        preparing: true,
        progress: '正在整理发布渠道和时间。',
        result: '周五发布计划已整理好。',
        detail: '周五上午核对正文、封面和订阅链接，下午发布周刊并向订阅者推送。当前只整理了计划。',
      },
    ],
  });
  createTask('parallel', 'weekly', 'rose', '订阅页文案', 'running', '为订阅页准备一句标题和一段简介。', {
    request: '另外给订阅页写一段简介，方便新读者了解这份周刊。',
    work: [
      { agent: 'rose', title: '梳理订阅亮点', done: true, result: '每周一个创作故事，附一份可直接试用的清单。' },
      {
        agent: 'lime',
        stage: 1,
        title: '撰写订阅页文案',
        progress: '正在试写两种开头，突出每周五更新。',
        result: '订阅页文案已整理好。',
      },
    ],
  });
  createTask(
    'cover',
    'weekly',
    'tangerine',
    '第 07 期 · 封面提案',
    'done',
    '选了三个角色来表现分工。可以点开看大图。',
    { file: '协作的乐趣.png', art: true },
  );
}
function jobText(t, job) {
  if (job.done) return job.result || '这部分已完成。';
  if (t.state === 'wait') return t.summary;
  if (t.state !== 'running') return job.preparing ? '尚未开始。' : t.summary;
  if (job.preparing) return '准备接手。';
  return job.progress || '正在' + job.title + '。';
}
function agentCard(t, job) {
  const state = jobState(t, job),
    name = people[job.agent][0];
  const path = jobRoute(t, job),
    chat = memberChatRoute(t, job);
  const active = state === 'running';
  return fromAgent(
    job.agent,
    `<article class="bubble task agent-progress" data-agent="${job.agent}" data-job="${job.id}" data-anchor="${job.id}">
    ${go(chat, `<strong>${esc(job.title)}</strong>${badge(state)}${icon('CaretRight')}`, 'task-head')}
    ${active ? livePreview(t, job) : go(chat, esc(jobText(t, job)), 'work-summary')}
    ${state === 'wait' ? `<div class="actions">${answerChoices(t)}</div>` : ''}
    ${
      active || job.done
        ? `<div class="actions agent-actions">
      ${job.done ? go(path, '查看结论', 'pill primary agent-conclusion') : ''}
      ${button('address:' + job.agent, '@' + esc(name), 'pill agent-at', '@' + name)}
      ${active ? liveActivity(t, job) : ''}
    </div>`
        : ''
    }
    ${discussionSlot(t, job.id)}
  </article>`,
    state,
  );
}
function answerChoices(t) {
  if (t.question && !t.question.answer)
    return pill('locateQuestion:' + t.question.id, '回答 Joi · ' + t.question.topic);
  return t.choices.map((s, i) => button('answer:' + t.id + ':' + i, esc(s), i ? 'pill' : 'pill primary')).join('');
}
// The task thread and Joi share a reference to the same completed version.
function reportRoute(t, version) {
  const base = page === 'joi' ? 'joi' : groupRoute(t.group);
  return base + '/report/' + t.id + '/' + version;
}
function fileRow(action, name, origin) {
  const label = `<span class="result-file-name" dir="rtl"><bdi dir="auto">${esc(name)}</bdi></span>`;
  return button(
    action,
    icon('FileText') + label + icon(origin ? 'CaretRight' : 'ArrowUpRight'),
    'result-file',
    origin ? name + ' · ' + origin : '预览 ' + name,
  );
}
function completionMessage(t, version) {
  if (t.mail?.hidden) return '';
  const item = t.history[version] || (version === t.history.length && t.state === 'done' ? t : null);
  if (!item) return '';
  const detail = item.evidence ? decisionNote({ label: '判断依据', text: item.evidence }) : '';
  const label = '完成报告 · 第 ' + (version + 1) + ' 版';
  const open = button('go:' + reportRoute(t, version), '查看报告', 'pill primary flow-result');
  if (page === 'joi') {
    return fromAgent(
      'joi',
      `<article class="receipt result-card home-report">
      ${receiptHead(t)}
      <div class="report-body">
        <div class="report-subject">${taskFaces(item, 23)}<strong class="grow">${esc(t.title)}</strong>${badge('done')}</div>
        <div class="result-copy">${esc(item.summary)}</div>${detail}
        <div class="actions result-actions">${open}</div>
      </div>
    </article>`,
      'done',
      label,
    );
  }
  const file = item.file ? `<div class="report-files">${fileRow('preview:' + t.id + ':' + version, item.file)}</div>` : '';
  return fromAgent(
    'joi',
    `<article class="bubble result-card"><div class="result-copy">${esc(item.summary)}</div>${detail}
     <div class="actions result-actions">${file}${open}</div>
    </article>`,
    'done',
    label,
  );
}
// Stage membership belongs to the current plan. Starting or finishing a job only changes its status.
function workPlan(t) {
  const stages = new Map();
  for (const job of t.work) {
    const stage = job.stage ?? 0;
    if (!stages.has(stage)) stages.set(stage, []);
    stages.get(stage).push(job);
  }
  const rows = [...stages].sort(([a], [b]) => a - b).map(([, jobs]) => jobs);
  const node = (job) => {
    const state = jobState(t, job);
    return go(
      jobRoute(t, job),
      `${face(job.agent, 34, state)}
      <span class="grow"><b>${esc(people[job.agent][0])}</b><small>${esc(job.title)}</small></span>${badge(state)}`,
      'agent-row' + (state === 'preparing' ? ' upcoming' : ''),
    );
  };
  return `<section class="work-plan${rows.length === 1 && rows[0].length === 1 ? ' solo' : ''}" aria-label="本次任务分工">
    ${rows
      .map((jobs, index) => {
        const count = jobs.length;
        const previous = rows[index - 1]?.length ?? 1;
        const link = rows.length === 1 && count === 1 ? '' : planLink(previous, count);
        return `${link}<div class="plan-stage${count === 1 ? ' single' : count > 3 ? ' many' : ' parallel'}" role="group" aria-label="${count > 1 ? '并行分工' : '分工'}" style="--columns:${count}">${jobs.map(node).join('')}</div>`;
      })
      .join('')}</section>`;
}
function planLink(from, to) {
  const branches = (count, flip) => {
    const lanes = count > 3 ? 1 : count;
    return Array.from({ length: lanes }, (_, i) => {
      const x = (100 * (i + 0.5)) / lanes;
      const path = x === 50 ? 'M50 0V17' : `M${x} 0C${x} 17 50 2 50 17`;
      return `<path d="${path}" ${flip ? 'transform="translate(0 34) scale(1 -1)"' : ''} vector-effect="non-scaling-stroke"/>`;
    }).join('');
  };
  return `<svg class="plan-link" viewBox="0 0 100 34" preserveAspectRatio="none" aria-hidden="true">${branches(from, false)}${branches(to, true)}</svg>`;
}
function goalOverview(t) {
  if (t.archive) return drawer('这项任务已归档', pill('restore:' + t.id, '恢复到群聊'));
  const preparing = t.work.some((w) => w.preparing);
  const notes = t.notes.filter((e) => e.version === t.history.length);
  const active = t.state === 'running',
    done = t.state === 'done';
  return `<div class="drawer-body goal-body" aria-label="当前目标">
    <section class="goal-summary">${taskStatus(t)}<h2>${esc(t.title)}</h2><p>${esc(done && t.objective ? t.objective : t.summary)}</p></section>
    ${workPlan(t)}
    ${mailUI.contextSection(t)}
    ${done ? `<div class="actions">${primary('go:' + groupRoute(t.group, 'report/' + t.id), '查看报告')}</div>` : ''}
    ${t.state === 'wait' ? `<div class="actions">${answerChoices(t)}</div>` : ''}
    ${['failed', 'stopped'].includes(t.state) ? primary('resume:' + t.id, t.state === 'failed' ? '重试此任务' : '恢复任务') : ''}
    ${notes.length ? `<details><summary>本次补充 · ${notes.length} 轮</summary>${discussionLog(notes)}</details>` : ''}
    ${t.files?.length ? `<details><summary>附件</summary><p>${t.files.map(esc).join('、')}</p></details>` : ''}
    ${
      active
        ? `<details class="demo-controls"><summary>原型演示</summary><div class="actions">
     ${preparing ? pill('advance:' + t.id, '模拟进度更新') : ''}
     ${pill('complete:' + t.id, '模拟完成')}${pill('fail:' + t.id, '模拟中断')}</div></details>`
        : ''
    }
   </div>`;
}
function assignmentDetail(t, jobId) {
  if (t.archive) return goalOverview(t);
  const job = jobId
    ? t.work.find((w) => w.id === jobId) || timeline[flowKey(t)]?.find((m) => m.job?.id === jobId)?.job
    : t.work.find((w) => !w.preparing && !w.done) || t.work[0];
  if (!job) return drawer('成员进度', '<p>暂时找不到这项分工。</p>', taskRoute(t));
  if (!job.preparing && (!job.done || panel === 'chat')) return memberChat(t, job);
  const version = t.history.findIndex((v) => v.work.includes(job));
  const snapshot = version === -1 ? t : t.history[version];
  const entries = t.notes.filter((e) => e.anchor === job.id);
  if (job.done) {
    return `<section class="member-chat" aria-label="成员结论">
      ${memberHeading(t, job)}
      <div class="drawer-body">
        <div class="survey-body">${deliveryTextBlock(t, job)}</div>
        ${entries.length ? `<details><summary>与我的对话 · ${entries.length} 轮</summary>${discussionLog(entries)}</details>` : ''}
        ${snapshot.art ? button('preview:' + t.id + ':' + (version === -1 ? t.history.length : version), cover('big'), 'art-link', '查看封面') : ''}
        <div class="actions">${go(memberChatRoute(t, job), '成员对话', 'pill')}${button('address:' + job.agent, '@' + esc(people[job.agent][0]), 'pill primary')}</div>
      </div>
    </section>`;
  }
  return drawer(
    '成员进度',
    `<small>${esc(t.title)}</small>
    <h2>${esc(job.title)}</h2>${badge(jobState(t, job))}
    <p class="job-result">${esc(jobText(t, job))}</p>
    ${row(memberRoute(t.group, job.agent), esc(people[job.agent][0]), esc(people[job.agent][1]), face(job.agent, 36))}`,
    taskRoute(t),
  );
}
function startJob(t) {
  const job = t.work.find((w) => w.preparing);
  if (!job || t.state !== 'running') return;
  const finished = t.work.find((w) => !w.done && !w.preparing && w.result);
  if (finished) {
    settleMessages(t, finished);
    finished.done = true;
  }
  job.preparing = false;
  if (job.handoff) msg(flowKey(t), { by: 'joi', role: '分工更新', text: job.handoff });
  msg(flowKey(t), { task: t.id, job });
  render(true);
}
// A member can finish ahead of the goal. Keep the original card addressable while the plan follows the new work.
function followUpMember(t, previous, request) {
  const index = t.work.indexOf(previous);
  const work = {
    id: 'r' + t.history.length + 'f' + timeline[flowKey(t)].length,
    agent: previous.agent,
    stage: index === -1 ? 0 : previous.stage,
    title: '继续完善 · ' + (previous.subject || previous.title),
    subject: previous.subject || previous.title,
    request,
    progress: '正在核对上一轮的结果。',
    result: '已根据补充要求复核「' + (previous.subject || previous.title) + '」。',
  };
  if (index === -1) t.work.push(work);
  else t.work[index] = work;
  msg(flowKey(t), { task: t.id, job: work });
}
function reopenGoal(t, request, at) {
  t.history.push({
    summary: t.summary,
    file: t.file,
    body: t.body,
    fileBody: t.fileBody,
    evidence: t.evidence,
    work: t.work,
    art: t.art,
  });
  t.file = t.body = t.fileBody = t.evidence = '';
  t.art = false;
  t.state = 'running';
  t.summary = request || '基于上次的结果继续完善。';
  t.objective = '';
  t.roundRequest = request;
  const agent = at || t.owner || currentMembers(t)[0];
  if (t.id === 'list' && agent === 'blue' && /比例|百分比|得票率/.test(request || '')) {
    t.objective = '按全部有效投票计算入选书目的得票率。';
    beginWork(t, [
      {
        agent,
        title: '计算得票率',
        progress: '正在复核 18 份有效投票。',
        result: '《看不见的城市》获得 12 票，占 18 份有效投票的 66.7%。',
        detail: '12 ÷ 18 = 0.6667，换算为百分比并保留一位小数。',
      },
    ]);
    return;
  }
  if (t.id === 'survey' && agent === 'violet' && /采访|访谈/.test(request || '')) {
    t.objective = '根据读者投票选出的主题，准备三人采访提纲。';
    beginWork(t, [
      {
        agent,
        interview: true,
        title: '整理采访提纲',
        progress: '正在按三人接力的分工梳理问题。',
        result: '采访提纲已写好，分别面向起草、补充资料和校对的三位参与者。',
      },
    ]);
    return;
  }
  beginWork(t, [
    {
      agent,
      title: '继续完善',
      progress: '正在结合上次的结果整理这轮需求。',
      result: '已结合上一版结果完成这次修改。',
    },
  ]);
}
function finishReport(t) {
  const first = !t.history.length;
  for (const job of t.work) {
    settleMessages(t, job);
    if (job.preparing) {
      job.preparing = false;
      msg(flowKey(t), { task: t.id, job });
    }
    if (!job.result) job.result = '已完成「' + job.title + '」。';
    job.done = true;
  }
  t.state = 'done';
  t.file = t.title + '.md';
  t.body = t.work.map((w) => w.result).join('\n');
  if (t.id === 'survey' && t.work[0].interview) {
    t.file = '采访提纲.md';
    t.evidence = '起草、查证和校对各问一位参与者，能对照他们在哪些环节接受或修改了 AI 的建议。';
    t.summary = '围绕三人接力写稿，整理了三个采访问题。重点是每个人如何判断 AI 的建议是否值得采用。';
    t.body =
      '建议按接力顺序采访三位参与者，让他们各带一段改稿前后的文字。\n\n1. 起草时，AI 给了你哪些开头？你为什么选了现在这个版本？\n\n2. 补充资料时，哪些说法需要回到原始出处核实？你是怎么查证的？\n\n3. 最后校对时，你删掉了哪条看似合理的 AI 建议？为什么？';
  } else if (first && t.id === 'story') {
    t.summary = t.question?.answer
      ? '正文和封面已定稿。' + t.work[2].result
      : '三个协作案例和封面已定稿，周五发布计划也准备好了。';
  } else if (first && t.id === 'parallel') {
    t.summary = '订阅页文案已写好，重点突出每周五更新和可直接试用的创作清单。';
  } else if (first && t.id === 'mobile') {
    t.summary = '移动端订阅页已检查，按钮布局按你的选择处理。';
  } else if (first && t.exampleSummary) {
    t.summary = t.exampleSummary;
  } else {
    t.summary =
      t.work.length === 1 ? t.work[0].result : '已汇总' + taskCredit(t) + '的工作，分工结果可在完整结论中查看。';
    t.body = t.work.map((w) => people[w.agent][0] + ' · ' + w.title + '\n' + w.result).join('\n\n');
  }
  const unconfirmed = t.notes.filter(
    (e) => e.version === t.history.length && e.delivery === 'reviewed' && !e.reply,
  );
  if (unconfirmed.length) {
    const gap = unconfirmed.length + ' 条补充未直接送达，落实情况待核实。';
    t.summary += ' ' + gap;
    t.body += '\n\n' + gap + '\n' + unconfirmed.map((e) => e.text).join('\n');
  }
  publishReport(t);
}
function publishReport(t) {
  const completion = { report: t.id, version: t.history.length };
  for (const key of [flowKey(t), 'joi']) {
    const exists = timeline[key]?.some((m) => m.report === completion.report && m.version === completion.version);
    if (!exists) msg(key, completion);
  }
}
function showReportHistory(t) {
  if (t.archive || t.state !== 'done' || t.history.length) return;
  const request = '就用 AI 协作这个选题。帮我列三个采访问题。';
  msg(flowKey(t), mine(request));
  reopenGoal(t, request);
  finishReport(t);
}
function complete(t) {
  if (t.state !== 'running') return;
  finishReport(t);
  touch(t.group);
  render(true);
}
