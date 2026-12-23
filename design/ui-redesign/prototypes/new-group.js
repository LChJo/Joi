/* global $, availableModel, button, closeModal, cluster, context, displayTitles, draft, drafts, esc,
   face, filter:writable, focusText, fromAgent, go, groupRoute, groups, ib, icon, joiArt, journey, keys,
   memberRoute, mine, modal, msg, namedGroup, navigate, nextId, panel, people, pill, primary, proposals,
   refineTitles, render, route, scenes, sources, target, tasks, teamFaces, toast, touch */
/* exported filter */
/* exported askedForGroup, createFromChat, createdLink, groupComposer, groupOpening, groupOption,
   groupPlan, offerDispatch, submitGroup */

'use strict';

// Folder hints are examples. The prototype never opens the selected directory.
const groupIdeas = {
  meeting: String.raw`在 D:\项目\春季发布 目录里整理每周的会议纪要，列出决定、负责人和截止时间。`,
  editorial: '帮我策划一期关于城市散步的周刊，给出选题、封面方向和发布计划。',
  travel: '建一个叫「杭州周末游」的群，一起规划两天的旅行路线和预算。',
};
function validGroupEntry() {
  if (!panel || panel === 'target') return true;
  if (panel === 'intent')
    return (
      target === 'joi' ||
      Object.hasOwn(groups, target) ||
      (target.startsWith('flow') && Object.hasOwn(tasks, target.slice(4)))
    );
  const table = { agent: people, scene: scenes, request: proposals }[panel];
  return !!table && Object.hasOwn(table, target);
}
function initialTeam() {
  if (panel === 'agent') return [target];
  if (panel === 'scene') return [...scenes[target].members];
  return [];
}
function initialGroupText() {
  if (panel === 'intent') return drafts[target]?.text || '';
  if (panel === 'agent') return '和' + people[target][0] + '一起，' + people[target][2];
  if (panel === 'scene') return scenes[target].example;
  if (panel === 'request') return proposals[target].text;
  if (panel === 'target') return drafts.joi?.text || '';
  return '';
}
function groupComposer() {
  const d = draft(),
    model = availableModel(),
    local = !model;
  if (!d.initialized) {
    d.initialized = true;
    d.original = initialGroupText();
    d.text = panel === 'intent' && !d.original.replace(createIntent, '').trim() ? '' : d.original;
    d.localName = panel === 'scene' ? scenes[target].name : panel === 'agent' ? people[target][1] + '群' : '';
    d.members = initialTeam();
  }
  const chosen = local && !d.members.length ? ['lime'] : d.members;
  const [left, right] = chosen.length ? chosen : ['note', 'action'];
  const teamLabel = chosen.length
    ? teamFaces(chosen, 24) + chosen.map((id) => esc(people[id][0])).join('、')
    : icon('UserPlus') + '指定伙伴';
  const hint = local ? '输入群名，例如「春季发布」' : '例如，' + groupIdeas.meeting;
  const action = local ? '本地建群' : panel === 'target' ? '创建并选中' : '创建群聊';
  const intro = local
    ? '没有可用的模型。先给群起个名字，连接模型后就能聊天。'
    : '说说工作目录和要做的事，Joi 会帮你起群名、选伙伴。';
  const note =
    panel === 'request'
      ? '建好后回到原对话，由你决定是否分发原需求。'
      : panel === 'target'
        ? '建好后回到 Joi，原消息由你发送。'
        : '';
  return `<section id="stream" class="new-stream"><div class="compose-group" data-mode="${local ? 'local' : 'joi'}">
    <div class="group-illustration">${local ? icon('UsersThree') : face(left, 38) + joiArt(82, 'ready') + (right ? face(right, 38) : '')}</div>
    <h1>${local ? '先在本地建个群' : '想和伙伴们一起做什么？'}</h1>
    <p>${intro}</p>${note ? `<small>${note}</small>` : ''}
    <div class="composer">
      <textarea id="text" rows="2" aria-label="${local ? '群名' : '告诉 Joi 这个群要做什么'}" placeholder="${esc(hint)}">${esc(local ? d.localName : d.text)}</textarea>
      <div class="controls">
        <div class="folder-choice${d.folder ? ' picked' : ''}">${button('groupOption:folder', icon('FolderOpen') + '<span>' + esc(d.folder || '工作目录') + '</span>', 'mode')}${d.folder ? ib('groupOption:clear', 'X', '移除工作目录') : ''}</div>
        ${button('groupOption:team', teamLabel, 'mode ' + (d.option === 'team' ? 'active' : ''))}
        ${button('send', action + icon('ArrowUp'), 'pill primary create-send')}
      </div>
      ${groupOptions(d)}
    </div>
    ${
      d.option
        ? ''
        : `<div class="group-ideas"><small>试试这些例子</small>${keys(scenes).filter(k => k in groupIdeas)
            .map((k) => button('groupOption:idea:' + k, face(scenes[k].members[0], 24) + scenes[k].name, 'link'))
            .join('')}<button class="icon more-groups" data-do="groupOption:more" aria-label="更多预设群" aria-expanded="${!!d.more}" title="更多预设群">•••</button></div>
            ${d.more ? '<div class="preset-groups" role="group" aria-label="更多预设群">' + keys(scenes).filter(k => !(k in groupIdeas)).map(k =>
              button('groupOption:idea:' + k, face(scenes[k].members[0], 30) + '<span>' + scenes[k].name + '<small>' + scenes[k].hint + '</small></span>')).join('') + '</div>' : ''}`
    }
    ${model && sources[0] !== model ? `<small class="model-used">主模型不可用，Joi 将使用 ${esc(model.name)}。</small>` : ''}
  </div></section>`;
}
function groupOptions(d) {
  if (d.option === 'team')
    return `<div class="group-options"><div class="line"><small>${availableModel() ? '不指定时由 Joi 选择' : '未选时由小墨加入'}</small>${button('groupOption:done', '完成', 'link')}</div>
  <div class="partner-choices">${keys(people)
    .map(
      (id) =>
        `<button type="button" data-do="groupOption:member:${id}" aria-pressed="${d.members.includes(id)}">${face(id, 28)}<span>${esc(people[id][0])}<small>${esc(people[id][1])}</small></span>${d.members.includes(id) ? icon('Check') : ''}</button>`,
    )
    .join('')}</div></div>`;
  return '';
}
function groupOption(d, action, id) {
  if (action === 'folder') {
    return modal('选择工作目录', '<p>原型演示 · 请选择示例目录</p>' + ['春季发布', '季度汇报', '销售报表'].map(name => button('groupOption:pick:' + name, icon('FolderOpen') + name, 'row')).join(''));
  }
  if (action === 'more') {
    d.more = !d.more;
    render();
    return $('.more-groups').focus();
  }
  if (action === 'pick' || action === 'clear') {
    if (action === 'pick') closeModal();
    d.folder = id || '';
  } else if (action === 'idea') {
    if (availableModel()) d.text = scenes[id].example;
    else d.localName = scenes[id].name;
    d.members = [...scenes[id].members];
    d.more = false;
    d.option = '';
  } else if (action === 'member') {
    if (d.members.includes(id)) d.members = d.members.filter((a) => a !== id);
    else d.members.push(id);
  } else d.option = d.option === action || action === 'done' ? '' : action;
  render();
  if (!d.option) focusText();
  else
    document
      .querySelector('[data-do="groupOption:' + (action === 'member' ? 'member:' + id : 'done') + '"]')
      ?.focus();
}

const createIntent =
  /^(?:请|麻烦|帮我|给我|帮忙|你来|再|Joi[，, ]*)*(?:新建|创建|建立|开(?!发|启|会|始)|建(?!议|设)|拉|组(?!织|装|合))(?:一个新|一个|个|一|新)?(?:(?:名为|叫做?|取名)[^，,。！？\n]+?的|([^，,。！？\n]+?))?群(?:聊)?(?!体|组权限)[，,。 ]*/i;
function askedForGroup(text) {
  return createIntent.test(text) && !/[?？]$|群(?:聊)?(?:怎么|如何|是什么意思|的步骤|功能)/.test(text);
}

// This deliberately small fixture stands in for Joi's structured suggestion, never for a live model.
function groupPlan(text, options) {
  const path =
    text.match(/["“「]((?:[A-Za-z]:[\\/]|\/|~\/)[^"”」\n]+)["”」]/)?.[1] ||
    text.match(
      /(?:^|在|到|从|用|[:：\s])((?:[A-Za-z]:[\\/]|\/|~\/)[^，。！？、,;\n\s]*?)(?=目录|文件夹|里|下[，。\s]|[，。！？、,;\s]|$)/,
    )?.[1];
  const folder = options.folder?.trim() || path || '';
  const label =
    text.match(/(?:名为|叫做?|取名|群名[是为]?)[\s:：]*[「“"《]([^」”"》\n]+)[」”"》]/)?.[1] ||
    text.match(/(?:名为|叫做?|取名|群名[是为]?)[\s:：]*([^，,。；\s]+?)(?=的群|[，,。；\s]|$)/)?.[1];
  const work = (path ? text.replace(path, ' ') : text)
    .replace(createIntent, '')
    .replace(path ? /^[在到从用]?\s*["“「]?\s*["”」]?\s*(?:目录|文件夹)?[里下]?[，,。 ]*/ : /^$/, '')
    .replace(/^帮我/, '')
    .trim();
  const scene = keys(scenes).find((k) => scenes[k].matches.test(work || label || text));
  const named = keys(people).filter((id) => work.includes(people[id][0]));
  const members = options.members?.length
    ? [...options.members]
    : named.length
      ? named
      : scene
        ? [...scenes[scene].members]
        : ['lime'];
  const chosen = label?.trim() || text.match(createIntent)?.[1]?.trim();
  const titles = displayTitles(text, scene);
  return { ...namedGroup(chosen, titles.group), folder, members, scope: work, scene, chosen };
}

// Both entry points submit the same structured arguments. The tool never posts chat messages or starts work.
function createGroupTool({ name, fullName, folder, members, scope, scene }) {
  const id = nextId();
  groups[id] = {
    name,
    fullName,
    folder,
    scope,
    members: [...members],
    project: fullName || name,
    time: '刚刚',
    created: true,
  };
  // Reusing a scene must never assign an absent role to a smaller group.
  if (scene && scenes[scene].members.every((person) => members.includes(person))) groups[id].scene = scene;
  filter = '';
  touch(id);
  return id;
}
function createWithModel(model, text, { folder, members } = {}) {
  // Offline stand-in for the model call. Only the visible brief and explicit choices inform the suggestion.
  const plan = model.suggestGroup(text, { folder, members });
  const id = createGroupTool(plan);
  if (!plan.chosen || plan.fullName) refineTitles({ group: groups[id], brief: plan.fullName || plan.scope });
  return id;
}
function submitGroup(d, text) {
  if (location.hash.slice(1) !== route) return;
  const model = availableModel();
  if (!text) {
    focusText();
    return toast(model ? '说说这个群要做什么' : '给新群起个名字');
  }
  if (!validGroupEntry()) return navigate('joi');
  const id = model
    ? createWithModel(model, text, d)
    : createGroupTool({
        ...namedGroup(text, '本地群聊'),
        scope: '',
        scene: panel === 'scene' ? target : undefined,
        members: d.members.length ? d.members : ['lime'],
        folder: d.folder?.trim() || '',
      });
  if (d.folder) groups[id].bound = true;
  delete drafts[context];
  journey.focus = true;
  if (panel === 'request') {
    proposals[target].created = id;
    return navigate('joi');
  }
  if (panel === 'target' && drafts.joi) {
    drafts.joi.to = id;
    drafts.joi.direct = false;
    return navigate('joi');
  }
  if (panel === 'intent' && drafts[target]?.text === d.original) drafts[target].text = '';
  navigate(groupRoute(id));
}
function createFromChat(d, text) {
  const model = availableModel();
  if (
    !model ||
    (!text.replace(createIntent, '').trim() &&
      !text.match(createIntent)?.[1]?.trim() &&
      !/名为|叫|取名/.test(text))
  ) {
    const key = 'new/intent/' + context;
    if (drafts[key]?.original !== d.text) delete drafts[key];
    return navigate(key);
  }
  const id = createWithModel(model, text);
  d.text = '';
  msg(context, mine(text), { created: id });
  render(true);
  focusText();
}
function createdLink(id) {
  const g = groups[id];
  return fromAgent(
    'joi',
    `<div class="bubble">建好「${esc(g.name)}」了。${esc(g.members.map((a) => people[a][0]).join('、'))}已加入。</div>
 ${button('go:' + (g.archive ? 'archive/groups' : groupRoute(id)), cluster(id, 30) + esc(g.name) + ' · ' + (g.archive ? '查看归档' : '进入群聊') + icon('ArrowUpRight'), 'pill created-link')}`,
    'ready',
  );
}
function groupOpening(id) {
  const g = groups[id];
  return `<section id="stream" class="greeting"><div class="group-start">
 ${cluster(id, 80)}<h1>${esc(g.name)}</h1>
 <p>${esc(g.scope || '群聊已创建，随时可以在这里接着聊。')}</p>
 <div class="start-people">${g.members.map((a) => go(memberRoute(id, a), face(a, 30) + '<span>' + esc(people[a][0]) + '<small>' + esc(people[a][1]) + '</small></span>', 'link')).join('')}</div>
 <div class="actions">${pill('go:' + groupRoute(id, 'info'), icon('UsersThree') + '群资料')}
 ${g.folder ? pill('go:' + groupRoute(id, 'files'), icon('FolderOpen') + esc(g.folder) + ' · ' + (g.bound ? '已绑定' : '待绑定')) : ''}</div></div></section>`;
}
function offerDispatch(id) {
  const g = proposals[id]?.created;
  const sendTo =
    g && !groups[g].archive ? primary('pick:' + g + ':' + id, '分发到「' + esc(groups[g].name) + '」') : '';
  return `<div class="actions">${sendTo}${pill('resolve:' + id, sendTo ? '其他选择' : '选择群聊')}</div>`;
}
