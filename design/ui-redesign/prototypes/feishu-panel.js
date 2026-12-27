/* global letters */
/* exported createFeishuPanel */
'use strict';

function createFeishuPanel({bridge, account, people, art, samples, accept, openMessage, result, valid, tick}) {
  const { $, i, btn, dialog, sheet, esc } = letters;
  const identities = account.id === 'bot' ? ['林舟','小雨'] :
    account.id === 'team' ? ['林夏','陈晨'] : ['个人空间 · 小安','项目组 · 阿文'];
  const catalog = account.id === 'bot' ? ['出行助手','行程秘书'] : ['Joi 助手','周刊小编','调研助手','项目助理'];
  const keyLabel = '写信密钥 ···· '+esc(account.tail);
  const collapsed = new WeakSet();
  let active;
  const panel = (title, html) => {
    active = null;
    dialog(title, `<section class="fs-panel">${html}</section>`);
    sheet.scrollTop = 0;
  };
  function back(action = manage) { $('#fs-back').onclick = action; }
  const cancel = btn('fs-back','返回','pill');
  const botIcon = `<div class="fs-symbol">${i('ChatsCircle')}</div>`;
  const select = (list, value) => list.map(([id,label]) =>
    `<option value="${esc(id)}" ${id === value ? 'selected' : ''}>${esc(label)}</option>`).join('');
  const recipient = target => `<span class="fs-bot">${art(target,32)}<b>${esc(people[target][0])}</b></span>`;
  const assigned = target => bridge.bindings().find(([,to]) => to === target)?.[0];
  const free = () => bridge.grants().filter(bot => !bridge.connection(bot));
  const robot = bot => `<span class="fs-name"><b>${esc(bot)}</b><small>授权人 ${esc(bridge.owner(bot))}</small></span>`;

  function manage() {
    if (!valid()) return;
    const routes = bridge.bindings();
    const available = free().length;
    const targets = Object.keys(people).sort((a,b) =>
      Number(b === 'joi') - Number(a === 'joi') || Number(!!assigned(b)) - Number(!!assigned(a)));
    panel('绑定飞书', `<div class="fs-main">
      <p>单聊机器人或在群里 @ 它，消息会寄给对应的收件人。</p>
      <div class="line fs-tools"><label>${i('MagnifyingGlass')}<input id="fs-search" type="search"
        aria-label="搜索收件人或机器人" placeholder="搜索收件人或机器人"></label>
        ${bridge.grants().length ? btn('fs-grants',i('SlidersHorizontal')+'管理授权','text-action') : ''}</div>
      <div class="fs-head"><span>收件人</span><span>飞书机器人</span><span>状态</span></div>
      <div class="fs-rows"></div>
      <div class="fs-foot"><small>${keyLabel}${available?' · '+available+' 个机器人待绑定':''}</small>
        <small>每个收件人可绑定一个机器人，仅在此密钥下生效。</small></div>
      ${routes.length ? btn('fs-try','模拟飞书消息 '+i('ArrowRight'),'text-action') : ''}
      </div>`);
    function rows() {
      const search = $('#fs-search').value.trim().toLocaleLowerCase();
      const matches = targets.filter(id => [people[id][0],assigned(id),bridge.owner(assigned(id))]
        .some(label => label?.toLocaleLowerCase().includes(search)));
      $('.fs-rows').innerHTML = matches.map(id => {
        const bot = assigned(id);
        return `<div class="fs-route">${recipient(id)}
          ${bot ? robot(bot) : '<small class="fs-empty">未绑定</small>'}
          ${bot ? `<button class="fs-state" data-status="${id}" aria-expanded="false"
             aria-label="${esc(people[id][0])} 权限与事件">${i('CheckCircle')}已连接 ${i('CaretDown')}</button>` : ''}
          <div class="fs-buttons">
          <button class="${bot?'text-action':'fs-bind'}" data-pick="${id}" aria-label="为 ${esc(people[id][0])} ${bot?'更换':'绑定'}机器人">
            ${bot?'更换':i('Plus')+'绑定机器人'}</button>
          ${bot?`<button class="icon" data-edit="${id}" aria-label="编辑 ${esc(people[id][0])} 的绑定">···</button>`:''}</div>
          ${bot?`<div class="fs-checks" hidden>权限与事件 · 单聊、群内 @、回信、卡片、消息事件和卡片回调均已配置。</div>`:''}
        </div>`;
      }).join('') || '<p role="status">找不到匹配的收件人或机器人</p>';
      sheet.querySelectorAll('[data-pick]').forEach(el => el.onclick = () => pick(el.dataset.pick));
      sheet.querySelectorAll('[data-edit]').forEach(el => el.onclick = () => edit(el.dataset.edit));
      sheet.querySelectorAll('[data-status]').forEach(el => el.onclick = () => {
        const details = el.closest('.fs-route').querySelector('.fs-checks');
        details.hidden = !details.hidden;
        el.setAttribute('aria-expanded',String(!details.hidden));
      });
    }
    rows();
    $('#fs-search').oninput = rows;
    if ($('#fs-grants')) $('#fs-grants').onclick = manageGrants;
    if (routes.length) $('#fs-try').onclick = () => simulate();
  }

  function pick(target, authorized) {
    const bot = assigned(target);
    const choices = authorized ? [authorized] : free();
    let selected = choices[0];
    const authorizeButton = btn('fs-setup',choices.length ? i('Plus')+'授权新机器人' : '授权新机器人',
      choices.length ? 'fs-bind' : 'pill primary');
    panel(bot ? '更换机器人' : '绑定机器人', `<div class="line fs-target">${recipient(target)}
      ${bot?`<small>当前机器人 · ${esc(bot)}</small>`:''}</div>
      ${choices.length && !authorized ? '<p>选择已授权的机器人</p>' : ''}
      ${choices.map((item,k) => `<button data-choice="${k}" class="fs-choice" aria-pressed="${k===0}">
        ${botIcon}${robot(item)}${i('CheckCircle')}</button>`).join('')}
      ${authorized?'':`<p>可以用不同的飞书账号授权不同的机器人。确认绑定后才开始收信。</p>
        ${choices.length?authorizeButton:''}`}
      ${bot?'<p>更换后，原机器人停止收发，保留授权。</p>':''}
      <small class="warn" role="alert"></small>
      <div class="line fs-actions">${btn('fs-back',authorized?'稍后绑定':'取消','pill')}
        ${choices.length?btn('fs-save',bot?'确认更换':'确认绑定','pill primary'):authorizeButton}</div>`);
    back();
    if (!authorized) $('#fs-setup').onclick = () => setup(target);
    const buttons = sheet.querySelectorAll('[data-choice]');
    buttons.forEach(el => el.onclick = () => {
      selected = choices[el.dataset.choice];
      buttons.forEach(button => button.setAttribute('aria-pressed',String(el === button)));
    });
    if (choices.length) $('#fs-save').onclick = () => {
      if (!valid() || !bridge.bind(selected,target,bot))
        return $('.fs-panel [role=alert]').textContent = '绑定已变更，请返回重新选择。';
      manage();
    };
  }

  function setup(target) {
    const names = catalog.filter(name => !bridge.owner(name));
    panel('授权新机器人', `${recipient(target)}
      <p>模拟飞书授权。其他机器人继续收信。</p>
      <label>机器人名称<input id="fs-custom" value="${esc(names[0]||'')}" placeholder="例如，运营助手"></label>
      <label>飞书授权人<select id="fs-account">${select(identities.map(id => [id,id]))}</select></label>
      <small class="warn" role="alert"></small>
      <div class="line fs-actions">${cancel}${btn('fs-allow','模拟授权','pill primary')}</div>`);
    back(() => pick(target));
    $('#fs-allow').onclick = () => {
      const name = $('#fs-custom').value.trim();
      if (!name || bridge.owner(name)) {
        $('.fs-panel [role=alert]').textContent = name ? '同名演示机器人已经授权。请换一个名字。' : '请填写示例名称。';
        return;
      }
      if (valid() && bridge.authorize(name, $('#fs-account').value)) pick(target,name);
    };
  }

  function manageGrants() {
    const grants = bridge.grants();
    const routes = new Map(bridge.bindings());
    panel('管理授权', `${cancel}<p>每个机器人单独授权。移除某个机器人的授权不会影响其他机器人。</p>
      ${grants.map((bot,index) => `<div class="line fs-target">
      ${robot(bot)}<small>${routes.has(bot)?esc(people[routes.get(bot)][0]):'未绑定'}</small>
      <button class="fs-revoke" data-revoke="${index}">移除授权</button></div>`).join('')}`);
    back();
    sheet.querySelectorAll('[data-revoke]').forEach(el => el.onclick = () => {
      const bot = grants[el.dataset.revoke];
      panel('移除授权', `${robot(bot)}<p>这个机器人将停止收发。历史邮件仍可查阅，再次使用需要重新授权。</p>
        <div class="line fs-actions">${cancel}${btn('fs-confirm','确认','pill primary')}</div>`);
      back(manageGrants);
      $('#fs-confirm').onclick = () => { bridge.revoke(bot); manage(); };
    });
  }

  function edit(target) {
    const bot = assigned(target);
    panel('编辑绑定', `${robot(bot)}<label>邮件收件人<select id="fs-target">
      ${Object.entries(people).map(([id,[name]]) => {
        const taken = assigned(id) && id !== target;
        return `<option value="${id}" ${taken?'disabled':''} ${id===target?'selected':''}>${esc(name)}${taken?' · 已绑定其他机器人':''}</option>`;
      }).join('')}</select></label><p>更换收件人只影响之后的新信。</p>
      <div class="line fs-actions">${btn('fs-remove','解除绑定','fs-revoke')}${cancel}
        ${btn('fs-save','确认绑定','pill primary')}</div>`);
    back();
    $('#fs-remove').onclick = () => {
      panel('解除绑定', `${robot(bot)}<p>解除后将停止收发，保留授权与历史邮件。</p>
        <div class="line fs-actions">${cancel}${btn('fs-confirm','确认','pill primary')}</div>`);
      back(() => edit(target));
      $('#fs-confirm').onclick = () => { bridge.unbind(bot); manage(); };
    };
    $('#fs-save').onclick = () => {
      if (valid() && bridge.bind(bot,$('#fs-target').value)) manage();
    };
  }
  function send(bot, body, chat, mentioned) {
    return bridge.receive({identity:bridge.owner(bot), connection:bridge.connection(bot), bot, tenant:'demo',
      message:crypto.randomUUID(), sender:'user', chat, mentions:mentioned?[bot]:[], body}, accept);
  }
  function preview() {
    const first = bridge.bindings()[0];
    if (!first) return manage();
    const [bot,target] = first;
    card(send(bot,samples[target === 'joi' ? 'weekly' : target][1],'group',true));
  }
  function simulate(preferred) {
    const routes = bridge.bindings();
    panel('模拟飞书消息', `<p>${esc(bridge.identity)} · 仅在原型内演示</p>
      <label>发给<select id="fs-receiver">${select(routes.map(([id,to]) => [id,id+' → '+people[to][0]]),preferred)}</select></label>
      <div class="fs-modes"><button id="fs-dm" aria-pressed="true">单聊</button><button id="fs-group" aria-pressed="false">群聊</button></div>
      <label id="fs-mention" hidden><input type="checkbox" checked> <span></span></label>
      <textarea id="fs-text" aria-label="飞书消息" placeholder="写一条消息"></textarea>
      <small role="status" id="fs-feedback">每条消息独立处理，进度会同步到原会话。</small>
      <div class="line fs-actions">${cancel}${btn('fs-send','模拟发送 '+i('PaperPlaneTilt'),'pill primary')}</div>`);
    back();
    const picker = $('#fs-receiver'), text = $('#fs-text'), mention = $('#fs-mention');
    let sample;
    picker.onchange = () => {
      const target = routes.find(([id]) => id === picker.value)[1];
      const body = samples[target === 'joi' ? 'weekly' : target][1];
      if (!text.value || sample === text.value) text.value = body;
      sample = body;
      $('#fs-mention span').textContent = '@'+picker.value;
    };
    picker.onchange();
    function mode(group) {
      mention.hidden = !group;
      $('#fs-dm').setAttribute('aria-pressed',String(!group));
      $('#fs-group').setAttribute('aria-pressed',String(group));
      $('#fs-feedback').textContent = group ? '群里只有 @ 这个机器人才会寄信。' : '单聊消息直接寄出。';
    }
    $('#fs-dm').onclick = () => mode(false);
    $('#fs-group').onclick = () => mode(true);
    $('#fs-send').onclick = () => {
      if (!valid()) return;
      const bot = picker.value;
      const item = send(bot,text.value,mention.hidden?'p2p':'group',$('#fs-mention input').checked);
      if (item) return card(item);
      $('#fs-feedback').textContent = text.value.trim() ? '未 @ 该机器人，没有寄出邮件。' : '请填写消息正文。';
    };
  }
  function card(item) {
    if (!valid()) return;
    if (!bridge.owns(item)) {
      panel('飞书卡片已停止同步', `<p>原绑定已解除。仍可在网页查看这封信的最新状态和回信。</p>${btn('fs-web','查看邮件','pill')}`);
    } else {
      panel('飞书消息演示', `<div class="fs-chat">
        <small>${item.source.chat === 'group' ? '群聊 · 工作讨论组' : '单聊'} · ${esc(item.source.bot)}</small>
        <div class="fs-sent">${item.source.chat === 'group' ? '@'+esc(item.source.bot)+' ' : ''}${esc(item.body)}</div>
        <div class="fs-bot">${botIcon}${esc(item.source.bot)}</div>
        <article class="fs-reply">
          <blockquote class="fs-quote">回复我&#x3000;${esc(item.body)}</blockquote>
          <div id="fs-card" aria-live="polite"></div>
        </article></div>
        <div class="line fs-actions">${btn('fs-more','再发一封','text-action')}${btn('fs-web','查看邮件 '+i('ArrowRight'),'pill')}</div>`);
      active = item;
      update();
      $('#fs-more').onclick = () => simulate(item.source.bot);
    }
    $('#fs-web').onclick = () => { sheet.close(); openMessage(item); };
  }
  function update() {
    const el = $('#fs-card');
    if (!sheet.open || !active || !el) return;
    const {step,target,route} = active;
    const handler = target === 'joi' && route !== target ? '由'+people[route][0]+'处理，Joi 回信' :
      '由'+people[target][0]+'处理并回信';
    const hidden = collapsed.has(active);
    const content = step === 2 ? '<div class="fs-answer"'+(hidden ? ' hidden' : '')+'>'+letters.answer(result(active))+'</div>'
      : '<strong>'+(step ? '处理中' : '已送达')+'</strong>'+(step ? '<p>'+esc(handler)+'</p>' : '');
    el.innerHTML = `${content}
      ${btn('fs-action',step === 2 ? (hidden ? '查看回信' : '收起回信') : '刷新状态','pill')}`;
    $('#fs-action').onclick = () => {
      if (!valid() || !bridge.owns(active)) return;
      if (step === 2) {
        if (hidden) collapsed.delete(active);
        else collapsed.add(active);
        update();
        $('#fs-action').focus();
      } else {
        tick();
        if (active.step === step) $('#fs-action').textContent = '已同步';
      }
    };
  }
  return {manage, preview, card, update:changes => { if (changes.includes(active)) update(); }};
}
