/* global letters, joiArt, demoMailRecipient, createLetterList, createFeishuBridge, createFeishuPanel */
'use strict';

(() => {
  const { $, esc, i, sheet, paper, btn, head, dialog, toast, copy, review, keys, save, digest, demo, store } = letters;
  const people = {
    joi: ['Joi', '优先交给合适的群，由 Joi 回信', []],
    weekly: ['灵感周刊', '编辑、插画与每周发布', ['lime', 'tangerine', 'rose']],
    research: ['读者研究', '访谈、问卷与选题反馈', ['violet']],
    site: ['官网改版', '订阅页与移动端体验', ['mint','tangerine']],
    insights: ['增长分析', '订阅与留存数据', ['blue','rose']],
    book: ['读书会', '共读笔记与讨论', ['blue','violet','lime']],
    trip: ['周末出行', '短途旅行计划与备忘', ['route','budget']],
  };
  const samples = {
    weekly: ['确认周刊发布时间', '请确认第 07 期周刊能否在周五发出，并告诉我最晚交稿时间。', '可以按计划在**周五 10:00** 发布。请在**周四 16:00 前**交齐正文和封面，留出两小时校对。'],
    research: ['整理选题投票', '请整理这次读者投票的结果，给一个下期选题建议。', '128 位读者中有 76 位选择了 AI 协作。建议下一期从三个人如何接力写稿讲起。'],
    site: ['检查订阅页', '请检查移动端订阅页的首屏。', '手机上订阅按钮落在首屏下方。建议把邮箱和订阅按钮放到标题下面。'],
    insights: ['核对新增订阅', '请帮我看一下本周的订阅增长。', '本周新增 86 位订阅者，其中 52 位来自朋友转发。'],
    book: ['确定共读书目', '本月读书会选了哪本书？', '《看不见的城市》以 12 票入选，下周三讨论前三章。'],
    trip: ['周末骑行路线', '请推荐一条轻松的周末骑行路线。', '建议沿河往返 16 公里，上午 9 点从南门出发，中途在湖畔休息。'],
    joi: ['润色一句问候', '请把「欢迎阅读本期内容」改得亲切一点。', '很高兴又见到你。找个舒服的位置，一起看看这周的新鲜事吧。'],
  };
  const names = Object.keys(people);
  const boxes = new Map();
  const bridges = new Map();
  let feishu;
  const drafts = new Map();
  let records, account, timer, current, editing;
  const art = (id, size = 32) => {
    if (id === 'joi') return joiArt(size);
    const group = people[id][2];
    return `<span class="cluster count${group.length}" style="--side:${size}px" aria-hidden="true">${group.map(c =>
      `<span class="face ${c} idle" style="--size:${Math.round(size * [0,.8,.66,.57][group.length])}px"><i class="shape"></i><i class="eyes"></i><i class="prop"></i></span>`).join('')}${group.length === 1 ? '<i>'+i('UsersThree')+'</i>' : ''}</span>`;
  };
  const rail = $('#recent');
  const mobile = $('#mobile-list');
  const frame = $('#write-space');
  const compact = matchMedia('(max-width: 820px)');
  function closeList() {
    if (mobile.open) mobile.close();
    frame.prepend(rail);
  }
  mobile.onclose = () => { if (!mobile.open) frame.prepend(rail); };
  compact.addEventListener('change', closeList);

  function remember() {
    if (!$('#letter')) return;
    const subject = $('#subject').value, body = $('#body').value;
    if (!subject && !body && $('#to').dataset.id === 'joi') {
      drafts.delete(editing);
      return;
    }
    drafts.set(editing, {target:$('#to').dataset.id, subject, body});
  }
  function fresh() {
    if ($('#letter') && !$('#subject').value && !$('#body').value && $('#to').dataset.id === 'joi') {
      closeList(); $('#subject').focus(); return;
    }
    remember();
    compose();
    $('#subject').focus();
  }
  function openMessage(item) {
    if (!valid() || !item || item !== records.get(item.id)) return;
    remember();
    records.sync(Date.now());
    show(item);
  }
  function when(time) {
    const d = new Date(time);
    return d.toDateString() === new Date().toDateString()
      ? d.toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit'})
      : (d.getMonth()+1)+'/'+d.getDate();
  }
  function phaseLabel(item) {
    if (item.offline) return '待重连';
    if (item.unread) return '新回信';
    if (item.step === 2) return '已回信';
    return item.step ? '处理中' : '已送达';
  }
  function updateRows(items) {
    for (const item of items) {
      const row = rail.querySelector('[data-item="'+item.id+'"] .mail-state');
      if (!row) continue;
      row.textContent = phaseLabel(item);
      row.classList.toggle('unseen',!!item.unread && !item.offline);
      row.classList.toggle('in-flight',item.step !== 2 || !!item.offline);
    }
    const recent = records.recent();
    const pending = recent.filter(item => item.step < 2).length;
    const unread = recent.filter(item => item.unread && !item.offline).length;
    $('#pending-count').textContent = pending ? pending+' 封进行中' : '';
    $('#open-list').innerHTML = i('List')+'邮件'+(unread ? ' · '+unread : '');
  }
  function drawList() {
    const offset = rail.scrollTop;
    const focus = rail.contains(document.activeElement) ? document.activeElement.dataset.item : null;
    const items = records.recent();
    const writing = [...drafts].filter(([id]) => current || id !== editing);
    rail.innerHTML = `<div class="list-top">
      ${btn('new-mail',i('Plus')+'新建邮件','pill primary')}
      <button id="close-list" class="icon" aria-label="关闭列表">${i('X')}</button></div>
      ${writing.length ? '<small class="section-label">未发送</small>' : ''}
      ${writing.map(([id,d]) => `<button class="draft-link" data-draft="${id}">${i('NotePencil')}<span>${esc(d.subject.trim() || d.body.trim() || '未命名邮件')}</span></button>`).join('')}
      <div class="section-label"><span>最近邮件</span><small id="pending-count"></small></div>
      ${items.map(item=>`<button class="mail-preview-row" data-item="${item.id}" aria-current="${item === current}">
        ${art(item.target,35)}
        <span class="grow"><span class="mail-route"><b>${esc(item.subject)}</b><time>${when(item.started)}</time></span>
        <span class="mail-route"><small>${people[item.target][0]}${item.source ? ' · 飞书' : ''}</small>
        <small class="mail-state"></small></span></span></button>`).join('') ||
        '<p class="empty-mails">发出后，邮件会列在这里。</p>'}
      ${items.length === 100 ? '<small class="list-end">仅显示最近 100 封，早期邮件可凭回执查收。</small>' : ''}`;
    rail.scrollTop = offset;
    if (focus) rail.querySelector('[data-item="'+focus+'"]')?.focus({preventScroll:true});
    $('#new-mail').onclick = fresh;
    $('#close-list').onclick = closeList;
    updateRows(items);
  }
  rail.onclick = event => {
    const row = event.target.closest('button');
    if (row?.dataset.item) openMessage(records.get(row.dataset.item));
    if (row?.dataset.draft) {
      remember();
      const id = row.dataset.draft;
      const d = drafts.get(id);
      compose(d.target,[d.subject,d.body],id);
    }
  };
  function tick() {
    if (!account) return;
    const changes = records.sync(Date.now());
    if (current && !current.offline && changes.includes(current)) {
      const expanded = paper.querySelector('details')?.open;
      const top = $('#reading').scrollTop;
      show(current, true);
      if (expanded) paper.querySelector('details').open = true;
      $('#reading').scrollTop = top;
    }
    if (changes.length) {
      updateRows(changes);
      feishu.update(changes);
    }
    if ($('#beat') && current && !current.offline && current.beats) $('#beat').textContent = '连接正常 · 刚刚同步';
  }
  function enter(key, scene) {
    stop();
    closeList();
    account = key;
    current = null;
    drafts.clear();
    const scope = key.id + '/' + (key.hash || key.tail);
    if (!boxes.has(scope)) boxes.set(scope,createLetterList());
    records = boxes.get(scope);
    if (!bridges.has(scope)) {
      const bot = createFeishuBridge();
      if (!key.hash && key.id === 'team') {
        bot.authorize('Joi 助手','林夏');
        bot.authorize('周刊小编','陈晨');
        bot.authorize('调研助手','林夏');
        bot.bind('Joi 助手','joi');
        bot.bind('周刊小编','weekly');
      } else if (!key.hash && key.id === 'bot') {
        bot.authorize('出行助手','林舟');
        bot.bind('出行助手','trip');
      }
      bridges.set(scope,bot);
    }
    feishu = createFeishuPanel({bridge:bridges.get(scope), account, people, art, samples,
      accept:letter => {
        const demo = Object.values(samples).find(([,body]) => body === letter.body);
        const item = deliver({...letter, subject:demo?.[0] || letter.body.split('\n')[0]});
        drawList();
        return item;
      }, openMessage, result, valid, tick});
    if (!records.recent().length && !key.hash) {
      if (key.id === 'team') {
        fixture('research',2,'M-48FV','research',7200000);
        fixture('book',2,'M-81RL','book',3900000);
        fixture('joi',2,'M-6E1K','joi',1700000).unread = true;
        if (!['offline','waiting'].includes(scene)) fixture('weekly',2,'M-7K24','joi',1200000);
        fixture('site',1,'M-A310','site',6500);
        fixture('insights',0,'M-B225','insights',0);
      } else if (key.id === 'bot') {
        fixture('trip',2,'M-26BF','trip',6400000);
      }
    }
    records.sync(Date.now());
    document.body.classList.add('with-rail');
    rail.hidden = false;
    rail.scrollTop = 0;
    bar();
    timer = setInterval(tick,1000);
  }
  function stop() { clearInterval(timer); }
  function lock(message = '') {
    stop();
    closeList();
    drafts.clear();
    rail.replaceChildren();
    rail.hidden = true;
    document.body.classList.remove('with-rail');
    account = current = records = feishu = null;
    sheet.replaceChildren();
    sheet.close();
    head();
    paper.innerHTML = `<div class="gate">
      ${joiArt(78,'private')}<h1>给 Joi 或群聊写信</h1>
      <p>用写信密钥发送新邮件，也可以凭回执取回这封信的回复。</p>
      <form id="auth"><label>写信密钥<input id="secret" type="password" autocomplete="off" required placeholder="粘贴你的写信密钥"></label>
      <small class="warn" role="alert">${esc(message)}</small>
      <button class="pill primary">进入写信页 ${i('ArrowRight')}</button></form>
      ${btn('trial','使用示例密钥','text-action')}<small>请勿在原型中输入真实密钥</small></div>`;
    $('#trial').onclick = () => { $('#secret').value = demo; $('#auth').requestSubmit(); };
    $('#auth').onsubmit = async e => {
      e.preventDefault();
      const value = $('#secret').value.trim();
      $('#secret').value = '';
      const hash = await digest(value);
      const list = keys();
      const match = list.find(k => k.active && (k.hash ? k.hash === hash : k.id === 'team' && value === demo));
      if (!e.target.isConnected) return;
      if (!match) { $('#auth [role=alert]').textContent = '密钥无效或已停用，请核对后重试。'; return; }
      match.used = '刚刚';
      save(list);
      enter(match);
      compose();
    };
  }
  function valid() {
    if (account && keys().some(k => k.id === account.id && k.active && k.tail === account.tail && k.hash === account.hash)) return true;
    lock('写信密钥已失效，请重新验证。');
    return false;
  }
  window.addEventListener('storage', e => { if (e.key === store && account) valid(); });
  function bar() {
    head(btn('open-list',i('List')+'邮件')+btn('retrieve', i('EnvelopeSimpleOpen')+'凭回执查收') +
      `<span class="key-tail">${i('Key')} •••• ${esc(account.tail)}</span>` + btn('logout','退出'));
    $('.brand').insertAdjacentHTML('beforeend',btn('feishu-bind',i('Plugs')+'绑定飞书','link'));
    $('#feishu-bind').onclick = feishu.manage;
    $('#open-list').onclick = () => {
      remember();
      drawList();
      mobile.append(rail);
      mobile.showModal();
    };
    $('#logout').onclick = () => lock();
    $('#retrieve').onclick = () => {
      dialog('查收回信', `<p>使用发信时的密钥和回执编号，只查这一封。</p>
        <form id="lookup"><label>回执编号<input required autofocus placeholder="例如 M-7K24" autocomplete="off"></label>
        <small role="alert" class="warn"></small><button class="pill primary">查收</button></form>
        <small>仅可查询当前密钥的邮件，包括列表中隐藏的旧信。</small>`);
      $('#lookup').onsubmit = e => {
        e.preventDefault();
        if (!valid()) return;
        const id = $('#lookup input').value.trim().toUpperCase();
        const item = records.get(id);
        if (!item) { $('#lookup small').textContent = '未找到这封信，请核对密钥和回执编号。'; return; }
        sheet.close(); openMessage(item);
      };
    };
  }
  function choose(target, onPick) {
    dialog('选择收件人', `<label class="find">${i('MagnifyingGlass')}<input type="search" aria-label="搜索收件人" autofocus placeholder="搜索群聊或 Joi"></label><div id="matches"></div>`);
    function filter() {
      const query = $('.find input').value.toLowerCase().trim();
      const subset = names.filter(id => people[id].slice(0,2).join(' ').toLowerCase().includes(query));
      $('#matches').innerHTML = subset.map(id => `${id === subset.find(n => n !== 'joi') ? '<small class="separator">群聊</small>' : ''}
        <button class="recipient" data-to="${id}" aria-pressed="${id === target}">${art(id,38)}<span class="grow">${people[id][0]}<small>${people[id][1]}</small></span>${id === target ? i('Check') : ''}</button>`).join('') || '<p>没有匹配的收件人</p>';
    }
    filter(); $('.find input').oninput = filter;
    $('#matches').onclick = e => {
      const id = e.target.closest('button')?.dataset.to;
      if (id) { sheet.close(); onPick(id); $('#to').focus(); }
    };
  }
  function compose(target = 'joi', preset, draftId = crypto.randomUUID()) {
    if (!valid()) return;
    closeList();
    current = null;
    editing = draftId;
    $('#reading').scrollTop = 0;
    drawList();
    paper.innerHTML = `<div class="heading"><h1>新邮件</h1>${btn('example',i('Sparkle')+'填入示例','text-action')}</div>
      <form id="letter" class="letter">
        <div class="address"><span>收件人</span>${btn('to','','who')}</div>
        <label class="address"><span>主题</span><input id="subject" required placeholder="用一句话概括这封信" autocomplete="off"></label>
        <textarea id="body" aria-label="正文" required placeholder="写下你想了解的事，或希望对方帮你完成的工作…"></textarea>
        <div class="send-row"><small id="hint"></small><button class="pill primary" id="send">发送 ${i('PaperPlaneTilt')}</button></div>
      </form>
      <div class="aside-note">${i('EnvelopeSimple')}多封邮件可同时处理，收到回信后会在列表中提醒。</div>`;
    function select(id) {
      target = id;
      $('#to').dataset.id = id;
      $('#to').innerHTML = art(id) + people[id][0] + i('CaretDown');
      $('#hint').textContent = id === 'joi' ? 'Joi 优先派给合适的群，再回信。' : '由「'+people[id][0]+'」处理并回信。';
    }
    select(target);
    $('#to').onclick = () => choose(target,select);
    function fill(sample) { $('#subject').value = sample[0]; $('#body').value = sample[1]; }
    if (preset) fill(preset);
    $('#example').onclick = () => {
      const sample = samples[target === 'joi' ? 'weekly' : target];
      if (!$('#subject').value && !$('#body').value) return fill(sample);
      dialog('替换正在写的内容？','<p>当前主题和正文将替换为示例。</p>'+btn('replace','填入示例','pill primary'));
      $('#replace').onclick = () => { sheet.close(); fill(sample); };
    };
    $('#letter').onsubmit = e => {
      e.preventDefault();
      if (!valid()) return;
      const subject = $('#subject').value.trim(), body = $('#body').value.trim();
      if (!subject || !body) { toast('请填写主题和正文'); $(!subject?'#subject':'#body').focus(); return; }
      drafts.delete(editing);
      show(deliver({target,subject,body}));
    };
  }
  function deliver({target, subject, body, source}) {
    const route = target === 'joi' ? demoMailRecipient(subject,body) : target;
    const id = 'M-' + crypto.randomUUID().slice(0,8).toUpperCase();
    rail.scrollTop = 0;
    return records.put({id, subject, body, target, route, source, owner:account.id, step:0, beats:0, started:Date.now()});
  }
  function fixture(route, step, id, target = 'joi', age = step === 2 ? 60000 : step*6000) {
    const [subject, body] = samples[route];
    return records.put({id,subject,body,route,target,step,beats:step*2,started:Date.now()-age});
  }
  function result(item) {
    if (item.problem) return '这封信需要访问未提供的资料，现有群聊无法完成核对。我没有创建任务。你可以另写一封信，附上可供核对的文字。';
    const [subject,body,reply] = samples[item.route];
    if (item.subject !== subject || item.body !== body) return '这是离线模拟回信。正式使用时，这里会显示对这封邮件的处理结果。';
    return (item.target === 'joi' && item.route !== 'joi' ? '我和'+people[item.route][0]+'确认过了。' : '') + reply;
  }
  function show(item, refresh = false) {
    if (!valid() || records.get(item.id) !== item) return;
    if (!refresh) closeList();
    current = item;
    if (!item.offline && item.step === 2) item.unread = false;
    if (!refresh) drawList();
    $('#reading').scrollTop = 0;
    const {id,subject,body,target,route,step} = item;
    const done = step === 2 && !item.offline;
    const text = !step ? '已送达，等待收件人查看。' : target !== 'joi' ? '群聊正在处理，完成后会直接回信。'
      : route === 'joi' ? '没有匹配的群聊，Joi 正在亲自回复。' : '「'+people[route][0]+'」处理中，Joi 会在完成后回信。';
    paper.innerHTML = `<div class="heading"><h1>${done ? '收到回信' : '等待回信'}</h1>${btn('new',i('NotePencil')+'新建邮件','pill')}</div>
      <section class="letter response"><div class="from">${art(target,44)}<div class="grow"><b>${people[target][0]}</b>
      <small>${done ? '回复 · ' : '收件人 · '}${esc(subject)}</small></div>
      <span class="phase">${i(done?'CheckCircle':'Clock')}${done?'已回信':step?'处理中':'已送达'}</span></div>
      ${done ? `<div class="answer">${letters.answer(result(item))}</div>` : `<div class="waiting">${target === 'joi' ? joiArt(62,'thinking') : art(target,56)}
      <p>${text}</p><small id="beat"></small>${item.offline ? btn('reconnect','重新连接','pill') : ''}</div>`}
      ${item.source ? `<div class="line fs-origin"><small>来自飞书 · ${esc(item.source.bot)}</small>${btn('fs-view','查看飞书卡片','text-action')}</div>` : ''}
      <details><summary>查看原信 ${i('CaretDown')}</summary><p>${esc(body)}</p></details>
      <div class="letter-code"><small>回执编号 <code>${id}</code></small>${btn('copy','复制编号','text-action')}</div></section>
      <div class="aside-note">${i('Key')}保留回执编号，下次可用同一组密钥查收。</div>`;
    if (item.source) $('#fs-view').onclick = () => feishu.card(item);
    $('#copy').onclick = () => copy(id);
    $('#new').onclick = fresh;
    if (done) return;
    if (item.offline) {
      $('#beat').textContent = '连接中断，邮件仍在处理。';
      $('#reconnect').onclick = () => { item.offline = false; openMessage(item); };
    } else $('#beat').textContent = item.beats ? '连接正常 · 刚刚同步' : '保持连接中，收到回信会自动显示。';
  }
  function http() {
    const item = current || { id:'M-7K24',target:'joi',route:'weekly',subject:samples.weekly[0],body:samples.weekly[1] };
    const recipient = item.target === 'joi' ? {kind:'joi'} : {kind:'group',id:item.target};
    const request = {recipient,subject:item.subject,body:item.body};
    dialog('HTTP 调用演示',`<p>示例使用占位密钥，不发起网络请求。</p>
    <div class="actions">${btn('http-stream','事件流','pill primary')}${btn('hook','HTTP 回调','pill')}</div>
    <pre>POST /api/v1/letters
Authorization: Bearer &lt;MAIL_KEY&gt;
Idempotency-Key: &lt;REQUEST_ID&gt;
Content-Type: application/json

<span id="request"></span>

202 Accepted
{"id":"${item.id}","state":"queued"}</pre>
    <pre id="get-stream">GET /api/v1/letters/${item.id}/events
Authorization: Bearer &lt;MAIL_KEY&gt;
Accept: text/event-stream</pre>
    <div class="line"><b>回信事件</b>${btn('play','模拟心跳与回信','pill')}</div>
    <pre id="events" role="log">等待连接</pre>
    <small>已配置 HTTP 回调的密钥也会收到相同的事件。回信发出后，心跳停止。</small>`);
    let n=0, webhook=false;
    const mode = flag => {
      webhook = flag;
      $('#request').textContent = JSON.stringify(flag ? {...request,notify:'webhook'} : request,null,2);
      $('#get-stream').hidden = flag;
      $('#http-stream').classList.toggle('primary', !flag);
      $('#hook').classList.toggle('primary', flag);
      $('#events').textContent = flag ? '等待投递至预设地址' : '等待连接';
    };
    mode(false);
    $('#http-stream').onclick=()=>mode(false);
    $('#hook').onclick=()=>mode(true);
    $('#play').onclick = () => {
      const log = $('#events');
      n=0;
      log.textContent = '';
      $('#play').disabled=$('#hook').disabled=$('#http-stream').disabled=true;
      const pump = () => {
        if (!log.isConnected || !sheet.open) return;
        n++;
        const end=n===3;
        const data = {id:item.id,eventId:item.id+'-'+n, type:end?'reply':'heartbeat',state:end?'replied':n===1?'queued':'processing',
          ...(end ? {from:recipient,body:result(item)} : {})};
        log.textContent += webhook ? 'POST /replies\n'+JSON.stringify(data)+'\n204 No Content\n\n' :
          'event: '+data.type+'\ndata: '+JSON.stringify(data)+'\n\n';
        log.scrollTop = log.scrollHeight;
        log.scrollIntoView({block:'nearest'});
        if (end) $('#play').disabled=$('#hook').disabled=$('#http-stream').disabled=false;
        else setTimeout(pump,800);
      };
      pump();
    };
  }
  review(btn('demo-menu','演示场景 '+i('CaretDown')));
  $('#demo-menu').onclick = () => {
    dialog('演示场景', `<p>使用虚构数据。原型将等待时间加快，每 3 秒模拟一次心跳。</p>
    ${[['compose','密钥 A · 并发写信'],['feishu','绑定飞书'],['feishu-card','飞书交互卡片'],['other','密钥 B · 独立列表'],['hundred','密钥 A · 超过 100 封'],['waiting','Joi 转交群聊'],['direct','Joi 直接回信'],['group','指定群聊处理'],['offline','断线后重新查收'],['problem','无法独立完成'],['http','HTTP 回信事件'],['login','验证密钥']].map(([k,v]) => btn(k+'-demo',v+i('CaretRight'),'row')).join('')}`);
    sheet.querySelectorAll('.row').forEach(button => button.onclick = () => {sheet.close(); start(button.id.split('-')[0]);});
  };
  function start(scene) {
    if (scene === 'feishu' && account) return feishu.manage();
    if (scene === 'feishu-card' && account) return feishu.preview();
    if (!['feishu','feishu-card','other','hundred','compose','waiting','direct','group','offline','problem','http','reply'].includes(scene)) return lock();
    if (scene === 'http' && account) return http();
    const key = keys().find(k => k.id === (scene === 'other' ? 'bot' : 'team') && k.active && !k.hash);
    if (!key) return lock('示例密钥已停用或更换。');
    enter(key, scene);
    if (scene === 'feishu' || scene === 'feishu-card') {
      compose();
      if (scene === 'feishu') return feishu.manage();
      return feishu.preview();
    }
    if (scene === 'other') return compose();
    if (scene === 'hundred') {
      for (let n=1; n<=101; n++) {
        const example = names[n % names.length];
        fixture(example,2,'M-OLD'+n,example,86400000*n).subject = samples[example][0]+' · 第 '+n+' 期';
      }
      return compose();
    }
    if (scene === 'compose') return compose('joi',samples.weekly);
    const pending = ['waiting','offline'].includes(scene);
    const reference = pending && records.get('M-7K24') ? 'M-'+crypto.randomUUID().slice(0,8).toUpperCase() : 'M-7K24';
    const item = fixture(scene==='direct'||scene==='problem'?'joi':scene==='group'?'research':'weekly',
      pending?1:2,['reply','http','waiting','offline'].includes(scene)?reference:'M-'+scene.toUpperCase(),scene==='group'?'research':'joi');
    if (scene==='problem') Object.assign(item,{problem:true,subject:'核对未公开的档案',body:'请从内部档案里找出去年签收的名单。'});
    item.offline=scene==='offline';
    show(item);
    if(scene==='http') http();
  }
  window.addEventListener('hashchange', () => { sheet.close(); start(location.hash.slice(1)); });
  start(location.hash.slice(1));
})();
