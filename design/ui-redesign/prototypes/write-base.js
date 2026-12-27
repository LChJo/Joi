/* global icons, joiArt, signature */
/* exported letters */
'use strict';

const letters = (() => {
  const $ = s => document.querySelector(s);
  const esc = value => String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#39;');
  const answer = value => esc(value).replace(/\*\*([^*\n]+)\*\*/g,'<strong>$1</strong>');
  const i = name => icons[name];
  const sheet = $('#sheet');
  const paper = $('#paper');
  const btn = (id, label, style = 'link') => `<button type="button" id="${id}" class="${style}">${label}</button>`;
  const head = (tools = '', admin = false) => {
    $('#headbar').innerHTML = `<div class="bar">
      <div class="brand">${joiArt(36)}${signature}<span>${admin ? '设备连接' : '写信'}</span></div>
      <div class="bar-tools">${tools}</div></div>`;
  };
  const dialog = (title, html) => {
    if (sheet.open) sheet.close();
    sheet.innerHTML = `<div class="line"><h2 id="sheet-title">${title}</h2>
      <button id="exit-sheet" class="icon" aria-label="关闭">${i('X')}</button></div>${html}`;
    $('#exit-sheet').onclick = () => sheet.close();
    sheet.showModal();
  };
  let timer;
  function toast(text) {
    const el = $('#notice');
    el.textContent = text;
    el.classList.add('show');
    clearTimeout(timer);
    timer = setTimeout(() => el.classList.remove('show'), 2300);
  }
  async function copy(text) {
    try { await navigator.clipboard.writeText(text); toast('已复制'); }
    catch { toast('请选中文字后复制'); }
  }
  function review(extra) {
    $('#review').innerHTML = `<span>离线原型 · 仅使用示例数据</span>${extra}
      ${btn('mode', i('Moon'), 'icon')}`;
    $('#mode').ariaLabel = '切换明暗';
    $('#mode').onclick = () => {
      $('#mode').innerHTML = i(document.body.classList.toggle('dark') ? 'Sun' : 'Moon');
    };
  }
  // The two offline demos share fictional key records. No real credentials or mail are stored.
  const store = 'joi.write.prototype.v1';
  const demo = 'DEMO-letters-7K26';
  const seed = () => [
    { id: 'team', name: '编辑部', tail: '7K26', active: true, used: '今天 10:24' },
    { id: 'bot', name: '周报机器人', tail: '2A89', active: true, hook: 'https://example.invalid/replies', used: '昨天 17:05' },
    { id: 'old', name: '春季活动', tail: '9P03', active: false, used: '12 月 18 日' },
  ];
  let fallback = seed();
  function keys() {
    try { return JSON.parse(localStorage.getItem(store)) || fallback; }
    catch { return fallback; }
  }
  function save(rows) {
    fallback = rows;
    try { localStorage.setItem(store, JSON.stringify(rows)); } catch { toast('示例变更仅保留在本页'); }
  }
  async function digest(text) {
    const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
    return Array.from(new Uint8Array(bytes), x => x.toString(16).padStart(2, '0')).join('');
  }
  return { $, esc, answer, i, sheet, paper, btn, head, dialog, toast, copy, review, keys, save, seed, digest, demo, store };
})();
