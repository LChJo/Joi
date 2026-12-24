/* global mailUI, $, availableModel, button, closeModal, context, current, device:writable, drafts, esc, face, filter:writable,
   focusText, groups, ib, icon, installDefaults, joiArt, keys, modal, modelSource, navigate, offline:writable,
   options, orders, page, panel, people, pill, positions, primary, proposals, render, routines,
   sampleMessage, scenes, showExamples, signature, skillSet:writable, sources:writable, starterAgents, tasks, teamFaces,
   timeline, viewAction */
/* exported device, filter, offline, skillSet */
/* exported connectionNote, onboarding, syncJourney */

'use strict';

// Only synthetic UI state is kept. No password, credential, real path or external connection is used.
const journey = {
  platform: 'win',
  location: '默认安装位置',
  phase: '',
  password: false,
  saved: false,
  provider: 'Codex',
  plan: 0,
  protocol: 0,
  device: false,
  fresh: false,
  returnTo: '',
  selected: 'meeting',
  focus: false,
};
const providerDrafts = {};
const apiPlans = {
  DeepSeek: ['DeepSeek API'],
  Kimi: ['开放平台 API', 'Kimi Code'],
  GLM: ['开放平台 API', 'GLM Coding Plan'],
  Qwen: ['百炼 API', '百炼 Coding Plan', '百炼 Token Plan'],
  豆包: ['火山方舟 API', '方舟 Coding Plan'],
  MiniMax: ['开放平台 API', 'MiniMax Token Plan'],
  通用平台: ['自定义接口'],
};
let stepTimer;
function openStart(path) {
  closeModal();
  if (location.hash === '#' + path) render();
  else navigate(path);
}
function cleanStart() {
  journey.saved = false;
  journey.password = false;
  journey.returnTo = '';
  journey.started = true;
  journey.selected = 'meeting';
  journey.provider = 'Codex';
  journey.plan = journey.protocol = 0;
  journey.device = false;
}
function enterHome(connected, example = false) {
  installDefaults();
  if (journey.returnTo) {
    const path = journey.returnTo;
    journey.returnTo = '';
    if (connected) {
      const known = sources.find((s) => s.name === journey.provider);
      if (known) known.ready = true;
      else sources.push(modelSource(journey.provider));
    }
    navigate(path);
    return;
  }
  // Switching to the first-run fixture discards only the seeded review session.
  if (!journey.fresh || journey.started) {
    for (const table of [tasks, groups, drafts, timeline, proposals, positions]) {
      for (const key of keys(table)) delete table[key];
    }
    mailUI.reset();
    timeline.joi = [];
    orders.length = routines.length = 0;
    sources = connected ? [modelSource(journey.provider)] : [];
    device = false;
    skillSet = [];
    filter = '';
    offline = false;
  }
  journey.started = false;
  journey.fresh = true;
  journey.saved = true;
  if (example) return sampleMessage(journey.selected);
  if (location.hash === '#welcome') location.replace('#joi');
  else navigate('joi');
}
function connectionNote() {
  return availableModel()
    ? ''
    : `<div class="model-note">${icon('Plugs')}<span>连接模型后，Joi 就能回复。草稿会保留。</span>${pill('connectModel', '连接模型')}</div>`;
}
function requestModel() {
  journey.returnTo = context ? current() : 'settings';
  journey.saved = true;
  navigate('setup/connect');
}
function syncJourney() {
  clearTimeout(stepTimer);
  if (page === 'install' && panel === 'progress')
    stepTimer = setTimeout(() => location.replace('#install/complete'), 1750);
  if (page === 'loading')
    stepTimer = setTimeout(
      () => location.replace(panel === 'new' ? '#setup' : panel === 'browser' ? '#login' : '#joi'),
      950,
    );
  if (page === 'setup' && panel === 'checking')
    stepTimer = setTimeout(() => location.replace('#setup/ready'), 1250);
  if (journey.focus && $('#text')) {
    journey.focus = false;
    focusText();
  }
}
const forward = (cmd, label) => button(cmd, label + icon('ArrowRight'), 'pill primary next');
const previous = (cmd, label = '返回') => button(cmd, icon('ArrowLeft') + label, 'link prev');
const stamp = (pending = false) =>
  `<div class="installed">${teamFaces(['lime', 'mint', 'note', 'route'], 27)}<span>${keys(scenes).length} 个场景 · ${keys(starterAgents).length} 位伙伴<small>${pending ? '正在准备' : '已自动安装'}</small></span></div>`;
function sceneShowcase() {
  const k = journey.selected,
    s = scenes[k];
  return `<div class="try-scene">${s.members.map((id) => `<div>${face(id, 50)}<b>${esc(people[id][0])}</b><small>${esc(people[id][1])}</small></div>`).join('')}</div>
    <div class="scene-sample">${esc(s.example)}</div>`;
}
function journeyPicture(mood, caption, sub) {
  const orbit = page === 'install' || mood === 'ready';
  const team = page === 'setup' && panel === 'ready' ? scenes[journey.selected].members : [];
  const satellites = team.length ? team : ['lime', 'route', 'note', 'tangerine', 'blue', 'rose'];
  return `<div class="illustration">
    <div class="constellation ${orbit ? 'orbit' : 'solo'} team${team.length}">
      <div class="track"></div><div class="track inner"></div>
      ${joiArt(192, mood)}
      ${orbit ? satellites.map((id, i) => `<span class="satellite p${i}">${face(id, 56)}</span>`).join('') : ''}
    </div>
    <div class="scene-copy"><b>${caption}</b><p>${sub}</p></div></div>`;
}
function stage(
  content,
  {
    mood = 'idle',
    title = '你好，我是 Joi',
    sub = '有事直接和我聊，遇到需要协作的事，我会去找合适的伙伴。',
    steps = '',
    extra = '',
  } = {},
) {
  return `<main class="journey ${page}">
    <section class="visual-field" id="journey-art"><div class="wordmark">${signature}</div>${journeyPicture(mood, title, sub)}</section>
    <section class="setup-panel">
      <div class="journey-top">${steps}<span class="spacer"></span>${ib('theme', document.body.classList.contains('dark') ? 'Sun' : 'Moon', '切换外观')}${ib('go:guide', 'SquaresFour', '原型导览')}</div>
      <div class="journey-inner"><div class="mini-joi">${joiArt(74, mood)}</div>${content}</div>
      <div class="journey-bottom"><span>交互演示 · 不会修改你的设备</span>${extra || button('go:identity', '认识 Joi', 'link')}</div>
    </section></main>`;
}
function installView() {
  const mac = panel === 'mac' || (panel && journey.platform === 'mac');
  const platform = `<div class="os-switch">${button('platform:win', icon('WindowsLogo') + 'Windows', !mac ? 'active' : '')}${button('platform:mac', icon('AppleLogo') + 'macOS', mac ? 'active' : '')}</div>`;
  const visual = { steps: platform, title: '从一句话开始', sub: '写一篇稿子，开完会理清待办，或计划一次旅行。' };
  if (panel === 'progress')
    return stage(
      `<h1>正在安装 Joi</h1><p>正在准备应用、默认场景和伙伴。</p><div class="progress"><i></i></div>
    ${stamp(true)}${previous('go:install/paused', '取消安装')}`,
      { ...visual, mood: 'thinking', steps: '' },
    );
  if (panel === 'paused' || panel === 'failed') {
    const failed = panel === 'failed';
    return stage(
      `<h1>${failed ? '无法写入安装位置' : '安装已取消'}</h1><p>${failed ? '请选择其他位置，再重新安装。' : '准备好后，可随时重新安装。'}</p>
      ${forward(mac ? 'platform:mac' : 'platform:win', failed ? '更改安装位置' : '返回安装')}`,
      visual,
    );
  }
  if (panel === 'complete') {
    installDefaults();
    return stage(
      `<h1>Joi 已安装</h1><p>打开桌面应用，完成首次设置。默认场景和伙伴已经准备好。</p>
      ${stamp()}${forward('launch', '打开 Joi')}`,
      {
        ...visual,
        steps: '',
        mood: 'ready',
        title: '伙伴们都到齐了',
        sub: '第一次分工时，Joi 会把合适的伙伴请到群里。',
      },
    );
  }
  if (mac)
    return stage(
      `<h1>把 Joi 放进应用程序</h1><p>将左侧的 Joi 拖到右侧文件夹，或点下方按钮演示拷贝。</p>
    <div class="dmg"><div draggable="true" id="dragJoi"><div class="app-icon">${joiArt(61)}</div>Joi</div>${icon('ArrowRight')}<div id="dropApp">${icon('FolderOpen')}应用程序</div></div>
    ${forward('install:mac', '拷贝到应用程序')}`,
      visual,
    );
  return stage(
    `<h1>安装 Joi</h1><p>为当前用户安装。打开后就能和 Joi 一起安排工作。</p>
    <div class="install-detail">
      <div class="line">${icon('FolderOpen')}<div class="grow"><strong>${journey.location}</strong><small>${journey.location === '默认安装位置' ? '当前用户的应用目录' : '自选应用目录'}</small></div>${button('location', '更改', 'link')}</div>
      <div class="line">${icon('Package')}<div class="grow"><strong>默认场景与伙伴</strong><small>${keys(scenes).length} 个场景 · ${keys(starterAgents).length} 位伙伴，随应用安装</small></div>${button('contents', '查看', 'link')}</div>
    </div>
    ${forward('install:win', '开始安装')}
    <small class="hint">会在桌面和开始菜单创建快捷方式。</small>`,
    { ...visual, extra: button('go:install/failed', '演示安装失败', 'link') },
  );
}
function steps(n) {
  return `<div class="setup-steps"><span class="${n === 1 ? 'active' : ''}">${n > 1 ? icon('CheckCircle') : '1'} 本机设置</span><i></i><span class="${n === 2 ? 'active' : ''}">2 连接模型</span></div>`;
}
function passwordView(login = false) {
  const mismatch = panel === 'mismatch';
  const filled = journey.password || mismatch;
  const locked = journey.saved && !login;
  const field = (text, i) =>
    `<div class="fake-field"><span>${text}</span>${button('fillSecret', icon('LockKey') + `<span>${filled ? (mismatch && i ? '••••••' : '••••••••') : '使用示例密码'}</span>`, 'secret-btn')}</div>`;
  return stage(
    `<h1>${login ? '欢迎回来' : locked ? '管理密码已设置' : '设置管理密码'}</h1>
    <p>${login ? '使用这台电脑上设置的管理密码登录。' : '管理这台电脑上的 Joi 时会用到它。请设置至少 6 个字符。'}</p>
    ${locked ? stamp() : field('管理密码', false) + (login ? '' : field('确认密码', true))}
    ${mismatch ? '<p class="issue" role="alert">两次输入不同，请重新确认。</p>' : ''}
    ${login ? '' : `<details class="local-info"><summary>${icon('ShieldCheck')} 当前仅此电脑可访问 ${icon('CaretDown')}</summary><p>不用开启其他设备访问。以后可以在「设置 → 设备连接」里配对。</p></details>`}
    ${forward(login ? 'loginDemo' : locked ? 'go:setup/connect' : mismatch ? 'fixSecret' : 'password', login ? '使用示例身份登录' : locked ? '继续' : mismatch ? '重新确认示例密码' : filled ? '保存并继续' : '用示例密码继续')}
    <small class="hint">演示使用虚拟密码，无需输入真实信息。</small>`,
    {
      steps: login ? '' : steps(1),
      mood: filled && !locked ? 'private' : 'idle',
      title: login ? '接着上次聊' : '你好，我是 Joi',
      sub: login ? '回到原来的群，继续没做完的工作。' : '有事直接和我聊，需要帮手时，我会找合适的伙伴。',
      extra: login || locked ? '' : button('go:setup/mismatch', '演示密码不一致', 'link'),
    },
  );
}
function accountView() {
  const j = journey,
    p = j.provider,
    subscriptions = ['Codex', 'Antigravity'],
    isPlan = subscriptions.includes(p);
  const back = previous('go:setup/connect', '更换方式');
  const visual = {
    steps: steps(2),
    title: '用你熟悉的模型',
    sub: '现在只接一个就够了。以后还可以在设置里添加或更换。',
  };
  const skip = button('skip', journey.returnTo ? '返回' : '稍后连接', 'link skip');
  const inner = (markup, options = {}) => stage(markup, { ...visual, ...options });
  if (panel === 'checking')
    return inner(
      `<h1>正在验证连接</h1><p>${p} · 检查模型是否可以回复。</p><div class="progress"><i></i></div>${previous('go:setup/connect', '取消验证')}`,
      { mood: 'thinking' },
    );
  if (panel === 'failed' || panel === 'expired') {
    const expired = panel === 'expired';
    return inner(`<h1>${expired ? '本次授权已过期' : '连接没有成功'}</h1>
    <p role="alert">${expired ? '重新发起授权即可，已安装的场景和成员不会改变。' : '暂时无法连接 ' + p + '，已保留接入选项。检查网络后可以重试，或稍后再连接。'}</p>
    ${forward(expired ? 'go:setup/authorize' : 'go:setup/checking', expired ? '重新授权' : '重试连接')}<div class="line">${back}${skip}</div>`);
  }
  if (panel === 'authorize') {
    return inner(
      `<h1>等待 ${p} 授权</h1><p>${j.device ? '在另一台设备上打开授权页，输入设备码完成登录。' : '在浏览器里确认账户，授权后回到 Joi。'}</p>
    <div class="auth-note">${icon('Globe')}<span>${j.device ? '设备码登录演示' : '浏览器授权演示'}<small>这里不会发起真实登录。</small></span></div>
    ${forward('go:setup/checking', '模拟授权完成')}${previous('go:setup/connect', '取消授权')}`,
      { mood: 'thinking', extra: button('go:setup/expired', '演示授权过期', 'link') },
    );
  }
  if (panel === 'credentials' && (isPlan || Object.hasOwn(apiPlans, p))) {
    if (isPlan) {
      return inner(`${back}<h1>连接 ${p}</h1><p>使用已有的订阅登录。验证连接可能用到少量模型额度。</p>
       ${p === 'Codex' ? `<div class="os-switch auth-tabs">${button('auth:web', '浏览器登录', !j.device ? 'active' : '')}${button('auth:device', '设备码登录', j.device ? 'active' : '')}</div>` : ''}
       ${forward('go:setup/authorize', '继续授权')}${skip}`);
    }
    const pref = (providerDrafts[p] ??= {});
    const plans = apiPlans[p],
      simple = p === 'DeepSeek' || (['Kimi', 'GLM', '豆包'].includes(p) && !j.plan);
    const select = (id, label, items, selected) =>
      `<label>${label}<select id="${id}">${options(
        items.map((name, i) => [i, name]),
        selected,
      )}</select></label>`;
    return inner(
      `${back}<h1>连接 ${p}</h1>
       <p>验证时会向模型发送测试请求，可能产生少量用量。</p>
       <div class="source-setup">${plans.length > 1 ? select('accessPlan', '接入方式', plans, j.plan) : ''}
       ${simple ? '' : select('protocol', '接口协议', ['OpenAI 兼容', 'Anthropic 兼容'], j.protocol)}
       ${p === '通用平台' ? `<label>服务名称<input data-pref="name" value="${esc(pref.name ?? '示例服务')}"></label><label>接口地址<input data-pref="address" value="${esc(pref.address ?? 'https://example.invalid/v1')}"></label>` : ''}
       <div class="fake-field"><span>API Key</span><div class="secret-btn">${icon('Key')} 已填入演示密钥</div></div>
       <details><summary>模型与高级选项</summary><label>模型 ID<input data-pref="model" placeholder="使用默认模型" value="${esc(pref.model ?? (p === '通用平台' ? 'demo-model' : ''))}"></label><label>上下文窗口<input data-pref="window" value="${esc(pref.window)}" placeholder="使用推荐值"></label></details></div>
       ${forward('go:setup/checking', '验证连接')}${skip}`,
      { extra: button('go:setup/failed', '演示验证失败', 'link') },
    );
  }
  if (panel === 'ready') {
    return inner(
      `<div class="connected">${icon('CheckCircle')} ${p} 已连接</div>
      <h1>可以开始聊了</h1><p>${keys(scenes).length} 个场景和 ${keys(starterAgents).length} 位伙伴已安装。直接说需求，Joi 会找合适的伙伴。</p>
      <div class="scene-pick" ${j.returnTo ? 'hidden' : ''}>${keys(scenes)
        .map((k) => button('pickScene:' + k, scenes[k].name, k === j.selected ? 'active' : ''))
        .join('')}</div>
      ${j.returnTo ? '' : sceneShowcase()}${j.returnTo ? forward('enter', '返回并保留草稿') : forward('enterExample', '带着示例进入 Joi') + button('enter', '空白进入', 'link skip')}`,
      { mood: 'ready', steps: '', title: '准备好了', sub: '一般问题我来答，复杂的事可以到群里一起做。' },
    );
  }
  return inner(
    `<h1>连接一个模型</h1><p>Joi 和伙伴们用它来理解需求、回答问题。可以先看看首页，稍后再连接。</p>
    <h3>用已有订阅登录</h3>${subscriptions.map((s) => button('provider:' + s, icon('Globe') + `<strong class="grow">${s}</strong>` + icon('CaretRight'), 'provider')).join('')}
    <h3>使用 API 或套餐</h3><div class="api-grid">${keys(apiPlans)
      .map((s) => button('provider:' + s, s, 'api-choice'))
      .join('')}</div>
    <div class="line bottom-actions">${j.returnTo ? '' : previous('go:setup')}<span class="spacer"></span>${skip}</div>`,
    { extra: button('demoConnect', '用示例模型体验 ' + icon('ArrowRight'), 'link') },
  );
}
function onboarding() {
  if (page === 'install') return installView();
  if (page === 'loading' || page === 'error') {
    const error = page === 'error',
      browser = panel === 'browser';
    return stage(
      `<h1>${error ? (browser ? '请先在电脑上完成设置' : '暂时无法连接') : '正在打开 Joi'}</h1>
       <p role="status">${error ? (browser ? '在桌面应用里完成首次设置，再回来登录。' : '本机服务暂时没有响应。已有内容会保留，可以稍后再试。') : '正在读取本机设置和群聊记录。'}</p>
       ${error ? forward('go:loading/' + (browser ? 'browser' : 'return'), '重新连接') : '<div class="progress"><i></i></div>'}`,
      { mood: error ? 'idle' : 'thinking' },
    );
  }
  if (page === 'login') return passwordView(true);
  if (!panel || ['mismatch', 'access'].includes(panel)) return passwordView();
  return accountView();
}
function journeyAction(a, b, c) {
  const j = journey;
  switch (a) {
    case 'platform':
      j.platform = b;
      return openStart(b === 'mac' ? 'install/mac' : 'install');
    case 'demoRestore':
      location.replace('#' + b);
      return location.reload();
    case 'location':
      return modal(
        '选择安装位置',
        ['默认安装位置', '其他位置 · D 盘']
          .map((s, i) => button('path:' + i, icon('FolderOpen') + s, 'row'))
          .join('') + '<small>仅演示目录选择，不会访问文件。</small>',
      );
    case 'path':
      j.location = b === '0' ? '默认安装位置' : '其他位置 · D 盘';
      closeModal();
      return render();
    case 'contents':
      return modal(
        '随 Joi 自动安装',
        keys(scenes)
          .map(
            (k) =>
              `<div class="row">${teamFaces(scenes[k].members, 30)}<div><b>${scenes[k].name}</b><small>${scenes[k].members.map((id) => esc(people[id][0])).join('、')}</small></div></div>`,
          )
          .join('') + primary('close', '知道了'),
      );
    case 'install':
      j.platform = b;
      cleanStart();
      return navigate('install/progress');
    case 'launch':
      cleanStart();
      return navigate('loading/new');
    case 'fillSecret':
    case 'fixSecret':
      j.password = true;
      return openStart(page === 'login' ? 'login' : 'setup');
    case 'password':
      j.saved = true;
      j.password = false;
      installDefaults();
      return navigate('setup/connect');
    case 'loginDemo':
      j.password = false;
      return navigate('joi');
    case 'provider':
      j.provider = b;
      j.device = false;
      j.plan = j.protocol = 0;
      return navigate('setup/credentials');
    case 'auth':
      j.device = b === 'device';
      return render();
    case 'pickScene':
      j.selected = b;
      return render();
    case 'demoConnect':
      j.provider = '示例模型';
      return navigate('setup/checking');
    case 'skip':
      return enterHome(false);
    case 'connectModel':
      return requestModel();
    case 'enter':
      return enterHome(true);
    case 'enterExample':
      return enterHome(true, true);
    case 'examples':
      return showExamples();
    case 'useExample':
      drafts.joi.text = '';
      return sampleMessage(b);
    case 'example':
      return sampleMessage(b);
    default:
      return viewAction(a, b, c);
  }
}
document.addEventListener('input', (e) => {
  const key = e.target.dataset.pref;
  if (key) providerDrafts[journey.provider][key] = e.target.value;
});
document.addEventListener('change', (e) => {
  if (e.target.id === 'accessPlan') {
    journey.plan = +e.target.value;
    journey.protocol = 0;
    render();
  }
  if (e.target.id === 'protocol') journey.protocol = +e.target.value;
});
document.addEventListener('dragstart', (e) => {
  if (e.target.closest('#dragJoi')) e.dataTransfer.setData('text/plain', 'joi-demo');
});
document.addEventListener('dragover', (e) => {
  if (e.target.closest('#dropApp')) e.preventDefault();
});
document.addEventListener('drop', (e) => {
  if (e.target.closest('#dropApp')) {
    e.preventDefault();
    if (e.dataTransfer.getData('text/plain') === 'joi-demo') journeyAction('install', 'mac');
  }
});
