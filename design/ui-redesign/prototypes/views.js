/* global agentTasks, assignmentDetail:writable, blank, button, closeModal, cluster, cover, current,
   demoVersion, draft, editDraft, esc, face, fileRow, flowKey, flowRoute, globalTools, go, goalOverview,
   groupId, groupPlan, groupRoute, groups, ib, icon, identity, itemAction, jobRoute, journey, keys,
   lastChat, list, memberRoute, memberships, modal, msg, navigate, nextId, offline:writable, onboarding, options,
   orders, page, panel, people, pill, primary, renameGroup, render, reopenGoal, reportRoute,
   resetForQuestion, route, row, running, sampleTitles, saveTitle, sceneList, scenes, selected,
   starterAgents, states, target, taskCredit, taskFaces, taskRoute, taskStatus, tasks, toast, touch,
   waiting */
/* exported drawerContent, fullPage, submitView, viewAction */

'use strict';

const taskRow = (t) =>
  row(
    t.assignment ? jobRoute(t, t.assignment) : flowRoute(t),
    (t.mail ? '邮件 · ' : '') + esc(t.title),
    esc(groups[t.group].name + ' · ' + (t.assignment ? t.assignment.title : taskCredit(t))),
    t.assignment ? face(t.assignment.agent, 29) : taskFaces(t, 27),
    taskStatus(t),
  );
function toolBody(title, body) {
  return `<div class="drawer-body" aria-label="${esc(title)}">${body}</div>`;
}
function drawer(title, body, back = '') {
  return `<div class="line drawer-head">${back ? ib('go:' + back, 'ArrowLeft', '返回上一级') : ''}<h2 class="grow">${esc(title)}</h2>${ib('go:' + current(), 'X', '关闭详情')}</div><div class="drawer-body">${body}</div>`;
}
function report(t) {
  const versions = t.state === 'done' ? [...t.history, t] : t.history;
  const onJoi = page === 'joi';
  const requested = Number(route.split('/')[onJoi ? 3 : 4]);
  const i = Number.isNaN(requested) ? versions.length - 1 : requested;
  const item = versions[i];
  if (!item)
    return drawer(
      '完成报告',
      blank('暂时找不到这份报告', '可以回到任务对话查看已有结果。', pill('go:' + flowRoute(t), '查看任务')),
    );
  const recent = versions.slice(-99).reverse();
  const picker = recent.length > 1
    ? `<div class="tabs report-versions" role="group" aria-label="完成报告">${recent.map((_, offset) => {
        const n = versions.length - 1 - offset;
        return `<button type="button" data-do="go:${esc(reportRoute(t, n))}" class="${n === i ? 'selected' : ''}" aria-pressed="${n === i}">v${n + 1}</button>`;
      }).join('')}</div>`
    : '';
  return drawer(
    '完成报告',
    `${picker}<small>${esc(groups[t.group].name)} · 版本 ${i + 1}</small><h2>${esc(t.title)}</h2>
    ${item.art ? cover('big') : ''}<h3>完整结论</h3><p class="conclusion">${esc(item.body || item.summary)}</p>
    <h3>交付文件</h3>${fileRow('preview:' + t.id + ':' + i, item.file || '结果摘要.md')}
    <h3>成员分工</h3>${item.work.map((job) => row(jobRoute(t, job), esc(job.title), esc(people[job.agent][0]), face(job.agent, 30))).join('')}
    <div class="actions">${t.archive ? primary('restore:' + t.id, '恢复到群聊') : pill('go:' + flowRoute(t), onJoi ? '进入任务对话' : '回到对话')}${pill('export:' + t.id, '导出报告')}</div>`,
    onJoi ? '' : taskRoute(t),
  );
}
function presence(jobs) {
  const state = ['wait', 'failed', 'running'].find((s) => jobs.some((t) => t.state === s)) || 'idle';
  const active = jobs.filter((t) => t.state === 'running').length;
  const label =
    [['wait', 'failed'].includes(state) ? states[state] : '', active ? active + ' 项进行中' : '']
      .filter(Boolean)
      .join(' · ') || '可协作';
  return { state, label };
}
function memberDetail(id) {
  const p = people[id],
    jobs = agentTasks(id, groupId);
  return drawer(
    '群成员',
    `<div class="identity">${face(id, 74, presence(jobs).state)}<h2>${esc(p[0])}</h2>${esc(p[1])} · ${p[3]} · ${presence(jobs).label}<p>${esc(p[2])}</p>
    ${primary('at:' + id, '在本群 @' + esc(p[0]))}</div><h3>本群的任务</h3>${jobs.map(taskRow).join('') || blank('还没接到任务')}
    ${row('agents/edit/' + id, '查看伙伴配置', '全局模板与工具', icon('SlidersHorizontal'))}`,
    groupRoute(groupId, 'info'),
  );
}
const deskTabs = [
  ['files', '文件'],
  ['changes', '变更'],
  ['git', 'Git'],
  ['browser', '浏览器'],
];
const tabs = (items, chosen, prefix) =>
  `<div class="tabs">${items.map(([key, label]) => go(prefix + key, label, chosen === key ? 'selected' : '')).join('')}</div>`;
function workspace(g) {
  const files = list(groupId).filter((t) => t.file);
  let block;
  if (panel === 'files')
    block = `<h3>群里的文件</h3>${files.map((t) => fileRow('go:' + groupRoute(groupId, 'report/' + t.id), t.file, t.title)).join('') || blank('还没有交付文件')}`;
  if (panel === 'changes')
    block = `<h3>尚未提交</h3><details open><summary>周刊模板.md</summary><pre>+ 署名与引用\n+ 延伸阅读</pre></details>${pill('go:' + groupRoute(groupId, 'git'), '打开 Git')}`;
  if (panel === 'git')
    block = `<h3>${icon('GitBranch')} main</h3><p>${g.commit ? '最近提交 · ' + esc(g.commit) : '1 个文件已修改'}</p><form id="git"><label>提交说明<input name="note" required></label><button class="pill">模拟提交</button></form>`;
  if (panel === 'browser')
    block = `<h3>浏览器预览</h3><div class="preview">${cover('big')}<p>订阅灵感周刊</p></div>${pill('refresh', '刷新预览')}`;
  if (panel === 'changes' && (groupId !== 'weekly' || g.commit)) block = blank('没有待提交的变更');
  if (panel === 'browser' && groupId !== 'weekly') block = blank('本群没有浏览器预览');
  if (panel === 'git' && groupId !== 'weekly') block = blank('本群还没有 Git 仓库');
  return toolBody(
    '群工作区',
    `${tabs(deskTabs, panel, groupRoute(groupId) + '/')}<div class="line"><small>${g.bound ? '已绑定 · 群共享目录' : '按任务分配目录'}</small>${button('bind', g.bound ? '解除绑定' : '绑定目录', 'link')}</div>${g.folder ? `<p class="workspace-path">${g.bound ? '已选择' : '建议目录 · 尚未绑定'} · ${esc(g.folder)}</p>` : ''}${block}`,
  );
}
function drawerContent() {
  const g = groups[groupId],
    t = tasks[target],
    path = (s) => groupRoute(groupId, s);
  if (!g && panel === 'report' && t && Object.hasOwn(tasks, target)) return report(t);
  if (!g) return '';
  if (panel === 'goal')
    return selected
      ? goalOverview(selected)
      : toolBody(
          '当前目标',
          blank(
            '还没有任务',
            '在群里发出第一条需求后，这里会显示目标和分工。',
            pill('go:' + current(), '回到群聊'),
          ),
        );
  if (t && t.group === groupId) {
    if (panel === 'task' || panel === 'layer') return goalOverview(t);
    if (panel === 'work' || panel === 'chat') return assignmentDetail(t, route.split('/')[4]);
    if (panel === 'report') return report(t);
  }
  if (panel === 'member' && g.members.includes(target)) return memberDetail(target);
  if (panel === 'tasks')
    return toolBody(
      '群任务',
      `<p>${running(groupId).length} 项进行中 · ${waiting(groupId).length} 项等你处理</p>${[...waiting(groupId), ...running(groupId), ...list(groupId).filter((job) => ['done', 'stopped'].includes(job.state))].map(taskRow).join('') || blank('还没有任务')}`,
    );
  if (deskTabs.some(([k]) => k === panel)) return workspace(g);
  if (panel === 'context')
    return drawer(
      '群资料与上下文',
      `<form id="context"><label>群名<input name="name" required value="${esc(g.fullName || g.name)}"></label>
    <label>项目<input name="project" value="${esc(g.project || g.name)}"></label><label>工作范围<textarea name="scope">${esc(g.scope)}</textarea></label><button class="pill primary">保存</button></form>
    <h3>当前工作与近期结果</h3>${list(groupId).map(taskRow).join('') || blank('暂无记录')}`,
      path('info'),
    );
  if (panel === 'evolution')
    return drawer(
      '自主进化',
      `<h3>本群参与</h3><p>在已有验收记录上评测方法。普通聊天不会自动写入长期记忆。</p>${pill('evolve', g.evolve ? '暂停参与' : '开启参与')}
    <h3>生效方法</h3><p>${g.evolve ? '已参与 · 等待评测证据' : '沿用全局方法'}</p>${go('settings/skills', '管理全局技能', 'link')}`,
      path('info'),
    );
  if (panel !== 'info') return '';
  return toolBody(
    '群资料',
    `<div class="identity">${cluster(groupId, 72)}<h2>${esc(g.name)}</h2><small>${g.members.length} 位伙伴· ${esc(g.scope)}</small></div>
    <div class="line"><h3>群成员</h3>${pill('invite:' + groupId, icon('UserPlus') + '邀请伙伴')}</div>
    ${g.members.map((id) => row(memberRoute(groupId, id), esc(people[id][0]), esc(people[id][1]), face(id, 34))).join('')}
    ${row(path('context'), '群信息与上下文', '项目、工作范围、结果', icon('PencilSimple'))}
    ${row(path('files'), '群工作区', g.folder ? (g.bound ? '已绑定 · ' : '建议目录 · ') + esc(g.folder) : '文件、变更、Git、浏览器', icon('FolderOpen'))}
    ${row(path('evolution'), '自主进化', g.evolve ? '已参与' : '未参与', icon('Sparkle'))}
    <div class="actions">${pill('manage:' + groupId, '管理群聊')}${pill('go:agents', '查看伙伴')}</div>`,
  );
}
function invite(group) {
  modal(
    '邀请到「' + groups[group].name + '」',
    keys(people)
      .map((id) => {
        const added = groups[group].members.includes(id);
        const html =
          face(id, 34) + `<span class="grow">${esc(people[id][0])}<small>${esc(people[id][1])}</small></span>`;
        return added
          ? `<div class="row">${html}<small>已在群里</small></div>`
          : button('join:' + group + ':' + id, html + icon('Plus'), 'row');
      })
      .join('') + go('agents/new', '创建伙伴', 'link'),
  );
}
function directory() {
  const editing = panel === 'edit' && people[target],
    p = editing || ['', '', '', '常驻', 'blue'];
  if (editing || panel === 'new')
    return `${go('agents', icon('ArrowLeft') + ' 查看伙伴', 'link')}<h2>${editing ? '编辑' : '创建'}伙伴</h2>
    <form id="agent"><div class="portraits">${keys(people)
      .filter((id) => Object.hasOwn(starterAgents, id))
      .map(
        (id) =>
          `<label><input type="radio" name="shape" value="${id}" ${(p[4] || target) === id ? 'checked' : ''}>${face(id, 44)}${esc(people[id][1])}</label>`,
      )
      .join('')}</div>
    <div class="fields"><label>名字<input required name="name" value="${esc(p[0])}"></label><label>职责<input required name="role" value="${esc(p[1])}"></label></div><label>擅长什么<textarea name="desc">${esc(p[2])}</textarea></label>
    <div class="fields"><label>驻留方式<select name="life">${options(
      [
        ['常驻', '常驻'],
        ['临时', '临时'],
      ],
      p[3],
    )}</select></label>
    <label>连接方式<select name="engine">${options(
      [
        ['本机', '本机 · Pi'],
        ['CLI', '本机 · CLI'],
        ['A2A', '远程 · A2A'],
      ],
      p[5],
    )}</select></label></div>
    <label>模型或服务名称<input name="source" value="${esc(p[6] || '默认模型')}"></label>
    <details><summary>技能、知识与工具</summary><label>知识范围<input name="knowledge" value="${esc(p[7] || '所属群')}"></label>
      ${['文本整理', '文件读取', '浏览器'].map((name) => check(name, name, p[8]?.includes(name) ?? true)).join('')}</details>
    <button class="pill primary">保存伙伴</button></form>`;
  return `<div class="line">${tabs(
    [
      ['list', '全部伙伴'],
      ['scenes', '场景组合'],
    ],
    panel || 'list',
    'agents/',
  )}${go('agents/new', icon('Plus') + '创建伙伴', 'pill primary')}</div>
    ${
      panel === 'scenes'
        ? sceneList()
        : `<div class="directory">${keys(people)
            .map((id) => {
              const a = people[id],
                status = presence(agentTasks(id));
              return `<article>${face(id, 60, status.state)}<h2>${esc(a[0])}</h2><strong>${esc(a[1])}</strong>
      <p>${esc(a[2])}</p><small class="catalog-scene">${memberships(id)}</small><small>${a[3]} · ${status.label}</small>
      <div class="actions">${pill('addTo:' + id, '加入群聊')}${go('agents/edit/' + id, '编辑', 'link')}</div></article>`;
            })
            .join('')}</div>`
    }`;
}
function check(name, label, checked) {
  return `<label class="check"><input type="checkbox" name="${esc(name)}" ${checked ? 'checked' : ''}>${esc(label)}</label>`;
}
const routines = [{
  name: '读者反馈周报', g: 'research', when: '每周五', time: '16:00', on: true, legacy: true,
  instructions: '汇总本周读者反馈，整理下期选题建议。',
}];
function routineForm(t, index) {
  const plan = routines[index] || {};
  const group = t?.group || plan.g || '';
  const groupOptions = orders.filter(g => !groups[g].archive).map(g => [g, groups[g].name]);
  modal(
    index !== undefined ? '编辑定时任务' : '新建定时任务',
    `<form id="plan" data-index="${index ?? ''}">
    <div class="fields"><label>群聊<select name="g" required><option value="" disabled ${group ? '' : 'selected'}>选择群聊</option>${options(groupOptions, group)}</select></label>
    ${plan.legacy ? '' : '<label>关联任务<select name="goal"></select></label>'}</div>
    <p class="plan-hint" role="status"></p>
    <label>名称<input required name="name" value="${esc(plan.name || t?.title)}"></label>
    <label>${plan.legacy ? '提示词' : '续聊指令'}<textarea name="instructions" required>${esc(plan.instructions)}</textarea></label><div class="fields">
    <label>重复<select name="when">${options(
      ['每天', '工作日', '每周一', '每周五'].map((x) => [x, x]),
      plan.when,
    )}</select></label>
    <label>本地时间<input type="time" name="time" required value="${plan.time || '09:00'}"></label></div><button class="pill primary">保存计划</button></form>`,
  );
  const form = document.querySelector('#plan');
  const hint = form.querySelector('.plan-hint');
  if (plan.legacy) {
    hint.textContent = '每次运行都在所选群里新建任务，不续聊已有任务。';
    return;
  }
  const { g, goal } = form.elements;
  const fillTasks = (id = '') => {
    const choices = g.value ? list(g.value).reverse() : [];
    const auto = g.value && (!choices.length || (plan.awaiting && plan.g === g.value));
    const label = !g.value ? '请先选择群聊' : auto ? '默认' : '请选择任务';
    goal.innerHTML = `<option value="" ${auto ? '' : 'disabled'} ${id ? '' : 'selected'}>${label}</option>` +
      options(choices.map(task => [task.id, task.title]), id);
    goal.required = !auto;
    goal.disabled = !choices.length;
    const describe = () => {
      hint.textContent = goal.value ? '运行中的任务会等到收官后再继续，错过的触发会合并一次。'
        : auto ? '首次运行时会创建并绑定任务，以后都在这个任务中续聊。' : '';
      hint.hidden = !hint.textContent;
    };
    goal.onchange = describe;
    describe();
  };
  g.onchange = () => fillTasks();
  fillTasks(t?.id || plan.goal);
}
function schedule() {
  return `<div class="line"><h2>按本机时间运行</h2>${primary('plan', '新建定时任务')}</div>${
    routines
      .map(
        (r, i) => `<div class="row">${r.g ? cluster(r.g) : icon('ClockClockwise')}
    <span class="grow"><strong>${esc(r.name)}</strong><small>${r.reassign ? '请重新指定任务' : esc(groups[r.g].name)} · ${r.when} ${r.time} · ${r.legacy ? '创建新任务' : r.goal ? '继续：' + esc(tasks[r.goal]?.title) : '默认 · 首次运行时绑定'}</small></span>
    ${r.reassign ? pill('editPlan:' + i, '重新指定') : pill('toggle:' + i, r.on ? '暂停' : '启用')}${ib('editPlan:' + i, 'PencilSimple', '编辑')}${ib('removePlan:' + i, 'Trash', '删除计划')}</div>`,
      )
      .join('') || blank('暂无定时任务')
  }`;
}
function archive() {
  const tab = panel === 'groups' ? 'groups' : 'tasks';
  const body =
    tab === 'tasks'
      ? Object.values(tasks)
          .filter((t) => t.archive && !groups[t.group].archive)
          .map(
            (t) =>
              `<div class="row archive-row">${taskFaces(t, 36)}<span class="grow">${esc(t.title)}
   <small>${esc(groups[t.group].name)} · ${esc(t.summary || states[t.state])}</small></span>
   <div class="actions">${pill('restore:' + t.id, '恢复')}${t.state === 'done' ? pill('revive:' + t.id, '继续任务') : ''}</div></div>`,
          )
      : orders
          .filter((id) => groups[id].archive)
          .map(
            (id) =>
              `<div class="row archive-row">${cluster(id)}<span class="grow">${esc(groups[id].name)}
  <small>${Object.values(tasks).filter((t) => t.group === id).length} 项任务</small></span>${pill('restoreGroup:' + id, '恢复群聊')}</div>`,
          );
  return (
    tabs(
      [
        ['tasks', '任务'],
        ['groups', '群聊'],
      ],
      tab,
      'archive/',
    ) + (body.join('') || blank('这里还没有归档记录'))
  );
}

const config = [
  ['models', '模型连接', 'Plugs'],
  ['skills', '技能', 'Sparkle'],
  ['connections', '设备连接', 'Desktop'],
  ['security', '安全', 'LockKey'],
  ['version', '版本与外观', 'Sun'],
  ['diagnostics', '诊断', 'Wrench'],
];
const modelSource = (name) => ({ name, ready: true, suggestGroup: groupPlan, suggestTitles: sampleTitles });
const availableModel = () => sources.find((s) => s.ready);
let sources = [modelSource('本机默认模型')],
  device = true,
  skillSet = ['整理访谈'];
function settings(modelsOnly = false) {
  const key = panel || 'models';
  const contents = {
    models:
      sources
        .map(
          ({ name, ready }, i) =>
            `<div class="row">${icon('Plugs')}<span class="grow">${esc(name)}<small>${i ? '备用' : '主模型'} · ${ready ? '示例连接正常' : '示例不可用'}</small></span>${i ? pill('prefer:' + i, '设为主模型') : ''}${button('availability:' + i, ready ? '模拟不可用' : '恢复连接', 'link')}</div>`,
        )
        .join('') + (availableModel() ? pill('source', '添加模型来源') : primary('connectModel', '连接模型')),
    skills: `<form id="skills"><p>按需选择本机技能。</p>${['整理访谈', '检查文稿', '对比数据'].map((s) => check(s, s, skillSet.includes(s))).join('')}<button class="pill primary">保存技能</button></form>`,
    connections: `<p>管理与本机相连的设备。</p>${device ? `<div class="row">${icon('Monitor')}<span class="grow">示例平板<small>已配对</small></span>${pill('unpair', '解除配对')}</div>` : blank('没有已配对设备')}${pill('pair', '配对设备')}
      <h3>远程写信</h3><p>管理写信页与 HTTP 接口共用的密钥。</p>
      <a class="pill" href="mail-keys.html">管理写信密钥</a> <a class="link" href="write.html" target="_blank" rel="noopener">打开写信页 ↗</a>`,
    security: `<h3>本机访问</h3><p>管理登录与备份。本原型不接收真实密码。</p><div class="actions">${pill('backup', '备份与恢复')}${pill('go:login', '退出登录')}</div>`,
    version: `<h3>Joi&emsp;v${demoVersion}</h3><h3>外观</h3>${pill('theme', document.body.classList.contains('dark') ? '切换浅色' : '切换深色')}<h3>界面语言</h3><p>简体中文 · 各设备分别保存</p><h3>桌面更新</h3>${pill('update', '检查更新')}`,
    diagnostics: `<h3>状态更新</h3><p>${offline ? '已断开' : '连接正常'} · 仅演示状态，不包含对话内容</p>${pill('offline', '演示断开连接')}<h3>运行时</h3><p>使用本地示例数据</p>`,
  };
  if (modelsOnly) return contents.models;
  return `<div class="settings"><nav id="settings-nav">${config.map(([k, s, i]) => go('settings/' + k, icon(i) + s, key === k ? 'selected' : '')).join('')}</nav><section><h2>${config.find(([k]) => k === key)?.[1] || '设置'}</h2>${contents[key] || contents.models}</section></div>`;
}
function stats() {
  return `<p>最近 7 天 · 本机观测的用量示例</p><h2>186,420 tokens</h2>
    <div class="bars">${[32, 72, 53, 85, 58, 40, 66].map((v, i) => `<div><i style="height:${v}%"></i>${'一二三四五六日'[i]}</div>`).join('')}</div>
    <h3>模型用量</h3><p>主模型&emsp;146,200&emsp;&emsp;&emsp;备用模型&emsp;40,220</p>
    <h3>按群查看任务</h3>${orders
      .filter((g) => !groups[g].archive)
      .map((g) => row(groupRoute(g, 'tasks'), esc(groups[g].name), list(g).length + ' 项任务', cluster(g, 32)))
      .join('')}`;
}
function guide() {
  return `<p>离线交互样稿。刷新恢复示例，所有操作仅影响当前页面。按 Esc 关闭详情。</p>
    ${[
      ['install', '从安装开始', 'Windows 与 macOS · 首次使用全流程'],
      ['identity', '认识 Joi', '品牌原画、头像尺寸、状态表情'],
      ['welcome', '新用户首页', `已预装 ${keys(scenes).length} 个场景、${keys(starterAgents).length} 位伙伴`],
      ['agents/scenes', '默认场景', '查看分工或用示例向 Joi 提需求'],
      ['joi', '和 Joi 聊', '问候、分发或选择已有群'],
      ['ask-home', '首页 · Joi 提问', '确认采访对象，再交给灵感周刊'],
      ['ask-group', '群聊 · Joi 提问', '确认发布范围，让小播接手'],
      ['new', '新建群聊', '说说目录和要做的事，Joi 帮你组群'],
      ['mail/weekly', '群聊邮箱', '合并两封、并发一项、暂缓一封，试试临时任务的隐藏与重开'],
      ['group/weekly', '灵感周刊', '查看小墨、小绘的进度和准备中的小播'],
      ['group/book', '读书会 · 查看成果', '查看三位成员的分工，直接发送下一轮需求'],
      ['parallel', '同群两项并行', '切换两条对话，试试续聊和新任务'],
      ['fold', '任务对话自动收起', '查看回答与补充如何收进原卡，展开回看'],
      ['group/weekly/chat/story/r0a0', '成员对话', '查看小墨的正文和工具动态，直接给她发消息'],
      ['group/weekly/task/story', '分工与进度', '模拟完成、中断、停止和恢复'],
      ['group/research', 'Joi 的完成报告', '查看选题投票的摘要、完整结论和原始文件'],
      ['reports', '对话里的完成历史', '从读者投票到采访提纲，逐版查看结论'],
      ['group/weekly/report/cover', '完成报告', '查看文件和继续任务'],
      ['group/research/info', '单伙伴群', '试着再邀请一位成员'],
      ['group/site/task/mobile', '待回答', '就地作答，其他任务继续'],
      ['group/weekly/files', '群工作区', '文件、变更、Git 和浏览器'],
      ['agents', '查看伙伴', '编辑、场景、加入群聊'],
      ['models', '模型连接', '连接与选择模型'],
      ['routines', '定时任务', '创建与暂停'],
      ['stats', '用量统计', '回到群任务'],
      ['archive', '归档', '恢复群内任务与群聊'],
      ['settings', '设置', '切换外观、模拟断连'],
      ['setup', '首次设置', '本机密码、连接模型与跳过'],
      ['login', '登录', '仅使用示例身份'],
      ['error', '异常恢复', '演示加载失败与重试'],
    ]
      .map(([k, s, sub]) =>
        resetForQuestion(k) ||
        (k === 'reports' &&
          (journey.fresh ||
            !tasks.survey ||
            tasks.survey?.history.length ||
            groups.research?.archive ||
            tasks.survey?.archive)) ||
        (journey.fresh && (k === 'parallel' || k === 'mail/weekly' || k.startsWith('group/'))) ||
        (k === 'fold' && (journey.fresh || !tasks.mobile || tasks.mobile?.notes.length || groups.site?.archive))
          ? button(
              'demoRestore:' + k,
              '<span class="grow"><strong>' +
                s +
                '</strong><small>重置并打开示例 · ' +
                sub +
                '</small></span>' +
                icon('CaretRight'),
              'row',
            )
          : row(k, s, sub),
      )
      .join('')}
    <a class="row" href="write.html">远程写信 · 密钥验证、收件人和回信 ${icon('ArrowUpRight')}</a>
    <a class="row" href="mail-keys.html">写信密钥 · 创建、更换、停用与撤销 ${icon('ArrowUpRight')}</a>
    <div class="actions">${pill('theme', '切换明暗')}${pill('reset', '重置演示')}</div>`;
}
function fullPage() {
  const views = {
    identity: ['认识 Joi', identity],
    agents: ['查看伙伴', directory],
    models: ['模型连接', () => settings(true)],
    routines: ['定时任务', schedule],
    stats: ['用量统计', stats],
    archive: ['归档', archive],
    settings: ['设置', settings],
    guide: ['原型导览', guide],
  };
  if (['install', 'setup', 'login', 'error', 'loading'].includes(page)) return onboarding();
  const [title, view] = Object.hasOwn(views, page) ? views[page] : views.guide;
  return `<div class="full"><header>${button('go:' + lastChat, icon('ArrowLeft') + '返回聊天', 'link')}<span class="spacer"></span></header><div class="scroll"><main class="page"><h1>${title}</h1>${view()}</main></div>${globalTools()}</div>`;
}
function addAgents(g, ids) {
  const group = groups[g],
    diff = ids.filter((id) => !group.members.includes(id));
  if (!diff.length) return toast('成员已在群里');
  group.members.push(...diff);
  const shown = selected?.group === g ? selected : tasks[group.selected];
  msg(shown ? flowKey(shown) : g, { event: diff.map((id) => people[id][0]).join('、') + ' 加入了群聊' });
  touch(g);
  navigate(groupRoute(g, 'info'));
  toast('已加入「' + group.name + '」');
}
function viewAction(a, b, c) {
  const g = groups[groupId],
    t = tasks[b];
  switch (a) {
    case 'invite':
      return invite(b);
    case 'join':
      return addAgents(b, [c]);
    case 'scene':
    case 'addTo':
      return modal(
        '加入群聊',
        orders
          .filter((id) => !groups[id].archive)
          .map((id) =>
            button((a === 'scene' ? 'apply:' : 'join:') + id + ':' + b, cluster(id) + esc(groups[id].name), 'row'),
          )
          .join('') + pill('createFor:' + a + ':' + b, '在新群中使用'),
      );
    case 'apply':
      return addAgents(b, scenes[c].members);
    case 'fail':
      t.suspendedSummary = t.summary;
      t.state = 'failed';
      t.summary = '模型连接中断，已有工作已保留。';
      return render();
    case 'preview': {
      const r = t.history[Number(c)] || t;
      return modal(
        r.file || '文件预览',
        (r.art ? cover('big') : '') +
          `<p class="preview-body">${esc(r.fileBody || r.body || r.summary)}</p>` +
          pill('go:' + groupRoute(t.group, 'files'), '在群工作区查看'),
      );
    }
    case 'export':
      return modal(
        '导出报告',
        `<p>${esc(t.title)} · 仅预览导出选项，不生成真实文件。</p>${pill('exported', 'A4 PDF')} ${pill('exported', '1080px PNG')}`,
      );
    case 'exported':
      closeModal();
      return toast('导出演示完成');
    case 'plan':
      return routineForm(t);
    case 'editPlan':
      return routineForm(null, +b);
    case 'toggle':
      routines[b].on = !routines[b].on;
      return render();
    case 'removePlan':
      return modal('删除这项计划？', primary('confirmPlan:' + b, '确认删除') + pill('close', '保留'));
    case 'confirmPlan':
      routines.splice(+b, 1);
      closeModal();
      return render();
    case 'archive':
      return itemAction('archiveItem', 'task', b);
    case 'restore':
    case 'revive':
      if (groups[t.group].archive) return navigate('archive/groups');
      t.archive = false;
      if (a === 'revive') {
        reopenGoal(t);
      }
      return navigate(flowRoute(t));
    case 'manage':
      return modal(
        '管理群聊',
        `<p>${esc(g.name)} · 归档后可在归档区恢复。</p>${pill('archiveGroup:' + b, '归档群聊')} ${pill('merge', '合并群聊')} ${pill('deleteGroup', '删除群聊')}`,
      );
    case 'deleteGroup':
      return itemAction('deleteItem', 'group', groupId);
    case 'merge':
      return modal(
        '合并群聊',
        `<p>涉及 ${list(groupId).length} 项任务、${g.members.length} 位伙伴。此原型只预览影响范围。</p>
        <label>目标群<select>${options(orders.filter((id) => id !== groupId && !groups[id].archive).map((id) => [id, groups[id].name]))}</select></label>
        ${pill('close', '返回群资料')}`,
      );
    case 'archiveGroup':
      return itemAction('archiveItem', 'group', b);
    case 'restoreGroup':
      groups[b].archive = false;
      return navigate(groupRoute(b));
    case 'evolve':
      g.evolve = !g.evolve;
      return render();
    case 'bind':
      g.bound = !g.bound;
      render();
      return toast('目录变更仅用于演示');
    case 'options': {
      const d = draft();
      return modal(
        '本群对话设置',
        `<form id="options"><label>模型<select name="model">${options(
          ['跟随群设置', ...sources.map((s) => s.name)].map((s) => [s, s]),
          d.model,
        )}</select></label>
        <label>工具与扩展</label>${check('agents', '允许子任务协作', d.agents)}${check('browser', '浏览器', d.browser)}
        <label>本次使用的技能</label>${skillSet.map((s) => check(s, s, d.skills.includes(s))).join('') || go('settings/skills', '选择技能', 'link')}
        <small>继承本群上下文与已生效方法</small><button class="pill primary">保存设置</button></form>`,
      );
    }
    case 'theme':
      document.body.classList.toggle('dark');
      return render();
    case 'offline':
      offline = true;
      return navigate('joi');
    case 'refresh':
      return toast('预览已刷新');
    case 'backup':
      return modal('备份与恢复', '<p>备份不含伙伴凭据。恢复后需要重新连接设备。</p>' + pill('close', '知道了'));
    case 'update':
      return toast('演示版本已是最新');
    case 'pair':
      return modal(
        '配对设备',
        '<p>在另一台设备上确认配对。原型使用示例设备，不会生成真实二维码。</p>' +
          primary('paired', '模拟配对完成'),
      );
    case 'unpair':
    case 'paired':
      device = a === 'paired';
      closeModal();
      return render();
    case 'source':
      return modal(
        '添加模型来源',
        `<form id="source"><label>来源名称<input name="name" required placeholder="例如，本机模型"></label><label>接入方式<select><option>API</option><option>Coding Plan</option><option>Token Plan</option></select></label><small>只演示连接流程，无需密钥。</small><button class="pill primary">模拟连接</button></form>`,
      );
    case 'availability':
      sources[b].ready = !sources[b].ready;
      return render();
    case 'prefer':
      sources.unshift(...sources.splice(+b, 1));
      return render();
    case 'reset':
      location.hash = 'joi';
      return location.reload();
  }
}
function submitView(f, data) {
  switch (f.id) {
    case 'edit-title':
      return saveTitle(f, data.name);
    case 'context':
      {
        const group = groups[groupId];
        renameGroup(group, data.name.trim(), data.scope);
        Object.assign(group, { project: data.project, scope: data.scope });
      }
      return navigate(groupRoute(groupId, 'info'));
    case 'agent':
      people[panel === 'edit' ? target : nextId()] = [
        data.name,
        data.role,
        data.desc,
        data.life,
        data.shape,
        data.engine,
        data.source,
        data.knowledge,
        ['文本整理', '文件读取', '浏览器'].filter((k) => data[k]),
      ];
      return navigate('agents');
    case 'source':
      sources.push(modelSource(data.name));
      closeModal();
      render();
      return toast('已添加示例来源');
    case 'plan': {
      const i = f.dataset.index;
      const legacy = routines[i]?.legacy === true;
      const plan = { ...data, legacy, awaiting: !legacy && !data.goal, on: i === '' ? true : routines[i].on };
      if (i === '') routines.push(plan);
      else routines[i] = plan;
      return navigate('routines');
    }
    case 'skills':
      skillSet = keys(data);
      render();
      return toast('技能已保存');
    case 'options':
      Object.assign(draft(), {
        model: data.model,
        agents: !!data.agents,
        browser: !!data.browser,
        skills: skillSet.filter((s) => data[s]),
      });
      return editDraft();
    case 'git':
      groups[groupId].commit = data.note;
      render();
      return toast('已模拟提交');
  }
}
render();
