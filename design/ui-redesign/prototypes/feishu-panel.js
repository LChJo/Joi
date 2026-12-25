/* global letters */
/* exported createFeishuPanel */
'use strict';

function createFeishuPanel({bridge, account, people, art, samples, accept, openMessage, result, valid, tick}) {
  const { $, i, btn, dialog, sheet, esc } = letters;
  const identities = account.id === 'bot' ? ['远行工作室 · 林舟','远行工作室 · 小雨'] :
    account.id === 'team' ? ['青禾编辑部 · 林夏','青禾编辑部 · 陈晨'] : ['个人空间 · 小安','项目组 · 阿文'];
  const catalog = account.id === 'bot' ? ['出行助手','行程秘书'] : ['Joi 助手','周刊小编','调研助手','项目助理'];
  const keyLabel = '写信密钥 ···· '+esc(account.tail);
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
  function manage() {
    if (!valid()) return;
    const routes = bridge.bindings();
    const linked = bridge.identity;
    panel('绑定飞书', `<div class="fs-identity">
      <div class="grow"><small>${keyLabel}</small><b>${linked ? esc(linked) : '尚未绑定飞书身份'}</b></div>
      ${btn('fs-profile',linked ? '更换身份' : '连接飞书',linked ? 'text-action' : 'pill primary')}</div>
      ${linked ? `<div class="line fs-head"><b>机器人</b>${btn('fs-add',i('Plus')+'绑定机器人','text-action')}</div>
      ${routes.map(([bot,target],index) => `<div class="fs-route">
        <div class="fs-bot">${botIcon}${esc(bot)}</div>${i('ArrowRight')}
        <div class="fs-bot">${art(target,30)}${people[target][0]}</div>
        <button class="link" data-edit="${index}" aria-label="编辑 ${esc(bot)}">编辑</button></div>`).join('') ||
        '<p>选择一个飞书机器人，把消息交给 Joi 或指定群聊。</p>'}` :
        '<p>连接此密钥专属的 lark-cli 身份后，就可以为机器人选择收件人。</p>'}
      <div class="fs-foot"><small>单聊机器人，或在飞书群里 @ 它，每条消息都会寄出一封新信。</small>
      ${routes.length ? btn('fs-try','模拟飞书消息 '+i('ArrowRight'),'pill primary') : ''}</div>`);
    $('#fs-profile').onclick = profile;
    if (!linked) return;
    $('#fs-add').onclick = () => edit();
    sheet.querySelectorAll('[data-edit]').forEach(el => el.onclick = () => edit(...routes[el.dataset.edit]));
    if (routes.length) $('#fs-try').onclick = () => simulate();
  }
  function profile() {
    const options = identities.filter(name => bridge.identity !== name);
    panel('连接飞书身份', `<p>${keyLabel} · 仅演示此密钥可用的身份。</p>
      <label>飞书身份（lark-cli）<select id="fs-account">${select(options.map(id => [id,id]))}</select></label>
      <p>${bridge.identity ? '更换或断开后，原机器人的绑定将解除，旧卡片停止更新。原信和回信仍可在此密钥下查收。' : '由设备端确认授权。网页不接收飞书凭据。'}</p>
      <div class="line fs-actions">${bridge.identity ? btn('fs-disconnect','断开身份','link') : cancel}
      ${btn('fs-allow',bridge.identity ? '模拟授权并更换' : '模拟授权并连接','pill primary')}</div>`);
    $('#fs-allow').onclick = () => { bridge.connect($('#fs-account').value); manage(); };
    if (bridge.identity) $('#fs-disconnect').onclick = () => {
      panel('断开飞书身份？', `<p>解除此密钥下的机器人绑定，停止接收消息和更新卡片。已收的邮件保留。</p>
        <div class="line">${cancel}${btn('fs-confirm','确认断开','pill primary')}</div>`);
      back();
      $('#fs-confirm').onclick = () => { bridge.connect(null); manage(); };
    };
    else back();
  }
  function edit(bot, target = 'joi') {
    const available = catalog.filter(id => !bridge.bindings().some(([name]) => name === id));
    panel(bot ? '编辑绑定' : '绑定机器人', `<p>${esc(bridge.identity)} · ${keyLabel}</p>
      <label>飞书机器人${bot ? `<b class="fs-bot">${botIcon}${esc(bot)}</b>` :
        `<select id="fs-bot">${select(available.map(name => [name,name]))}<option value="">授权其他机器人…</option></select>`}</label>
      <label id="fs-extra" hidden>模拟授权的机器人名称<input id="fs-custom" placeholder="例如，运营助手"></label>
      <label>邮件收件人<select id="fs-target">${select(Object.entries(people).map(([id,[name]]) =>
        [id,id === 'joi' ? 'Joi' : '群聊 · '+name]),target)}</select></label>
      <p id="fs-note"></p><small class="warn" role="alert"></small>
      <div class="line fs-actions">${bot ? btn('fs-remove','解除绑定','link') : cancel}
      ${btn('fs-save',bot ? '保存' : '确认绑定','pill primary')}</div>`);
    const picker = $('#fs-target');
    picker.onchange = () => { $('#fs-note').textContent = people[picker.value][1]+'。'+(bot?'更改只影响新邮件。':''); };
    picker.onchange();
    if (bot) $('#fs-remove').onclick = () => {
      panel('解除绑定？', `<p>「${esc(bot)}」将停止收信和更新卡片。保留已有邮件及回信。</p>
        <div class="line">${cancel}${btn('fs-confirm','解除绑定','pill primary')}</div>`);
      back();
      $('#fs-confirm').onclick = () => { bridge.unbind(bot); manage(); };
    };
    else {
      back();
      $('#fs-bot').onchange = () => { $('#fs-extra').hidden = !!$('#fs-bot').value; };
      $('#fs-bot').onchange();
    }
    $('#fs-save').onclick = () => {
      const name = bot || $('#fs-bot').value || $('#fs-custom').value.trim();
      if (!name || (!bot && bridge.bindings().some(([id]) => id === name))) {
        $('.fs-panel [role=alert]').textContent = name ? '该示例机器人已经绑定，可返回编辑。' : '请填写示例名称。';
        return;
      }
      bridge.bind(name,picker.value);
      manage();
    };
  }
  function send(bot, body, chat, mentioned) {
    return bridge.receive({identity:bridge.identity, connection:bridge.connection(bot), bot, tenant:'demo',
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
    const content = step === 2 ? '<div class="fs-answer" hidden>'+esc(result(active))+'</div>'
      : '<strong>'+(step ? '处理中' : '已送达')+'</strong>'+(step ? '<p>'+esc(handler)+'</p>' : '');
    el.innerHTML = `${content}
      ${btn('fs-action',step === 2 ? '查看回信' : '刷新状态','pill')}`;
    $('#fs-action').onclick = () => {
      if (!valid() || !bridge.owns(active)) return;
      if (step === 2) {
        const reply = $('.fs-answer');
        reply.hidden = !reply.hidden;
        $('#fs-action').textContent = reply.hidden ? '查看回信' : '收起回信';
      } else {
        tick();
        if (active.step === step) $('#fs-action').textContent = '已同步';
      }
    };
  }
  return {manage, preview, card, update:changes => { if (changes.includes(active)) update(); }};
}
