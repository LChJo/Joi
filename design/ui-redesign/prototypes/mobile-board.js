'use strict';

(() => {
  const sets = {
    roots: [
      ['home', 'Joi'],
      ['groups', '群聊'],
      ['mail', '邮件'],
    ],
    work: [
      ['group', '并行任务'],
      ['goal', '当前目标'],
      ['partner', '伙伴对话'],
    ],
    post: [
      ['compose', '写邮件'],
      ['letter', '查看回信'],
      ['mailtask', '临时任务'],
    ],
    help: [
      ['activity', '全部动态'],
      ['ask', '回答 Joi'],
      ['groupask', '群内提问'],
    ],
    pair: [
      ['pair', '配对'],
      ['connection', '设备连接'],
      ['offline', '暂时离线'],
    ],
  };
  const nav = document.querySelector('nav');
  const board = document.querySelector('main');
  function size() {
    const narrow = innerWidth < 900;
    const room = narrow ? innerWidth - 38 : (innerWidth - 128) / 3;
    const height = innerHeight - document.querySelector('header').offsetHeight - 91;
    const scale = Math.min(1, room / 390, Math.max(narrow ? 0.79 : 0.67, height / 844));
    board.style.setProperty('--s', scale);
  }
  function switchSet(key) {
    if (!Object.hasOwn(sets, key)) key = 'roots';
    for (const control of nav.children) control.setAttribute('aria-pressed', String(control.dataset.set === key));
    board.innerHTML = sets[key]
      .map(([route, label]) => {
        const href = 'mobile.html#' + route;
        return (
          '<figure><div class="phone"><iframe title="' +
          label +
          '" src="' +
          href +
          '"></iframe></div>' +
          '<figcaption><a href="' +
          href +
          '">' +
          label +
          ' <span aria-hidden="true">↗</span></a></figcaption></figure>'
        );
      })
      .join('');
    board.scrollLeft = 0;
    size();
  }
  nav.addEventListener('click', (e) => {
    if (!e.target.dataset.set) return;
    const key = e.target.dataset.set;
    history.replaceState(null, '', '#' + key);
    switchSet(key);
  });
  addEventListener('resize', size);
  addEventListener('hashchange', () => switchSet(location.hash.slice(1)));
  switchSet(location.hash.slice(1));
})();
