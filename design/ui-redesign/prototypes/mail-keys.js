/* global letters */
'use strict';

(() => {
  const { $, esc, i, dialog, sheet, btn, paper, head, review, copy, keys, save, seed, digest, toast } = letters;
  head('<a href="index.html#settings/connections">'+i('ArrowLeft')+'返回设置</a>',true);
  const url = 'https://joi.example.invalid/write';
  function view() {
    paper.innerHTML = `<div class="heading"><h1>写信密钥</h1>${btn('create',i('Plus')+'新建密钥','pill primary')}</div>
      <p>每个密钥都有独立的邮件列表。持有同一密钥的人可以查看最近 100 封邮件和回信。</p>
      <div class="share">${i('Globe')}<span class="grow">${url}</span>${btn('address','复制地址','text-action')}</div>
      <div class="key-list">${keys().map(k=>`<div class="key-item">
        <span class="key-symbol">${i('Key')}</span>
        <div class="grow"><b>${esc(k.name)}</b> <code>•••• ${k.tail}</code>
        <small>${k.used ? '最近使用 · '+k.used : '尚未使用'}${k.hook ? '　·　已设回调' : ''}</small></div>
        <small class="${k.active ? 'live-key':''}">${k.active?'使用中':'已停用'}</small>
        ${btn('manage-'+k.id,'管理','pill')}</div>`).join('') || '<p>尚未创建密钥。</p>'}</div>
      <p class="aside-note">${i('ShieldCheck')}建议为每个使用方单独生成一组密钥。停用密钥后，该组将无法发信或取回信。</p>`;
    $('#address').onclick = () => copy(url);
    $('#create').onclick = () => edit();
    keys().forEach(k => { $('#manage-'+k.id).onclick=()=>edit(k); });
  }
  function replace(id,next) {
    const list=keys().filter(k=>k.id!==id);
    if(next) list.unshift(next);
    save(list);
    sheet.close(); view();
  }
  async function issue(info) {
    const fake='DEMO-'+crypto.randomUUID();
    const hash=await digest(fake);
    replace(info.id,{...info, hash,tail:fake.slice(-4),active:info.active ?? true});
    dialog('保存写信密钥',`<p>${esc(info.name)} 的完整密钥只显示一次。请与写信地址分开发送。</p>
      <pre>${fake}</pre><small>仅供原型使用</small>
      <div class="actions">${btn('copy','复制密钥','pill primary')}${btn('saved','已保存','pill')}</div>`);
    $('#copy').onclick=()=>copy(fake);
    $('#saved').onclick=()=>sheet.close();
  }
  function edit(key) {
    dialog(key?'管理密钥':'新建密钥',`<form id="edit-key">
      <label>名称<input autofocus required placeholder="例如，运营周报" value="${esc(key?.name||'')}"></label>
      <label>HTTP 回调地址（选填）<input type="url" placeholder="https://…" value="${esc(key?.hook||'')}"></label>
      <small>调用方选择 HTTP 回调时，发送心跳和回信到这个地址。地址留空也可以用事件流取信。</small>
      <small class="warn" role="alert"></small>
      <button class="pill primary">${key?'保存':'生成随机密钥'}</button></form>
      ${key ? `<div class="controls">${btn('toggle',key.active?'停用':'启用','pill')}${btn('rotate','更换密钥','pill')}${btn('remove','撤销','pill destructive')}</div>` : ''}`);
    $('#edit-key').onsubmit=e=>{
      e.preventDefault();
      const [title,callback] = e.target.querySelectorAll('input');
      const name=title.value.trim(),hook=callback.value.trim();
      if(!name) { title.focus();return; }
      if(hook && !hook.startsWith('https://')) { $('#edit-key [role=alert]').textContent='请输入 HTTPS 地址';return; }
      if(key) replace(key.id,{...key,name,hook});
      else void issue({id:crypto.randomUUID(),name,hook});
    };
    if(!key) return;
    if(key.hook) {
      $('#edit-key').insertAdjacentHTML('afterend',`<div class="hook-result">
        <small id="delivery-status">最近回调 · 未确认收件</small>${btn('deliver','重试投递','pill')}</div>`);
      $('#deliver').onclick=()=>{
        if(!key.active) return toast('请先启用密钥');
        $('#delivery-status').textContent='最近回调 · 已确认收件';
        $('#deliver').remove();
        toast('已模拟重发同一封回信');
      };
    }
    const confirm = (label,hint,go) => {
      dialog(label+'「'+esc(key.name)+'」？','<p>'+hint+'</p><div class="actions">'+btn('yes',label,'pill primary')+btn('no','取消','pill')+'</div>');
      $('#yes').onclick=go;
      $('#no').onclick=()=>edit(key);
    };
    $('#toggle').onclick=()=> key.active
      ? confirm('停用','立即断开该密钥的连接，暂停发信、取信和回调。已接收的任务继续处理。',()=>replace(key.id,{...key,active:false}))
      : replace(key.id,{...key,active:true});
    $('#rotate').onclick=()=>confirm('更换密钥','旧密钥立即失效，新密钥的列表为空，无法再用旧回执取信。请先保存需要的回信。',()=>issue(key));
    $('#remove').onclick=()=>confirm('撤销','永久关闭本组发信、取信和回调。撤销后无法恢复。',()=>replace(key.id));
  }
  review('<a href="write.html" target="_blank" rel="noopener">打开写信页 '+i('ArrowUpRight')+'</a>'+btn('reset','重置示例'));
  $('#reset').onclick=()=>{save(seed());view();toast('已恢复示例');};
  view();
})();
