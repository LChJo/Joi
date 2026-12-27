/* global mobile, joiArt, signature */
'use strict';
mobile.studio = (() => {
  const { s, $, icon, btn, ib, clockBar } = mobile;
  const linksByGroup = {
    三个入口: [
      ['home', 'ChatsCircle', 'Joi 对话'],
      ['groups', 'UsersThree', '群聊列表'],
      ['mail', 'EnvelopeSimple', '邮件'],
    ],
    在群里工作: [
      ['group', 'Stack', '并行任务'],
      ['goal', 'GitBranch', '本轮目标'],
      ['partner', 'At', '与伙伴对话'],
      ['report', 'FileText', '完成报告'],
      ['new', 'Plus', '新建群聊'],
    ],
    邮件流转: [
      ['compose', 'NotePencil', '写邮件'],
      ['letter', 'EnvelopeSimpleOpen', 'Joi 回信'],
      ['mailtask', 'ClockCountdown', '临时任务'],
    ],
    需要你时: [
      ['activity', 'Bell', '全部动态'],
      ['ask', 'Question', '回答 Joi'],
      ['groupask', 'UsersThree', '群内提问'],
      ['error', 'WarningCircle', '本轮未完成'],
    ],
    连接与恢复: [
      ['pair', 'QrCode', '首次配对'],
      ['connection', 'Plugs', '设备连接'],
      ['offline', 'WifiSlash', '暂时离线'],
      ['legacy', 'Monitor', '旧版电脑'],
      ['empty', 'Sparkle', '初次见面'],
      ['loading', 'Clock', '首次同步'],
    ],
  };
  const hints = {
    home: ['和 Joi 说一声', '打开投票报告看两版结果，或点下方的灵感周刊进入正在执行的任务。'],
    group: ['同一个群，两条进度', '试着给小墨写一句补充，先别发。切换到「订阅页文案」，再切回来看看。'],
    groups: ['从原处接着聊', '点群名进入任务。点群旁的小信封，直接读这个群的来信。'],
    mail: ['从一封信到一项任务', '发给不同群的来信各自处理。切到灵感周刊，试试下方的收信检查。'],
    letter: ['回信和任务在一起', '回信在原信下面展开。进入任务单后，可以保留、隐藏，或直接续聊。'],
    report: ['读完整结论', '切换报告版本，横向浏览表格。群名可以带你回到对应的任务。'],
    compose: ['用谁的名义寄信', '先选发件身份和收件人。写到一半返回，内容会存在发件方的草稿里。'],
    partner: ['只聊这份工作', '展开工具记录或直接补充要求。返回群聊时，定向消息会回到这位伙伴的卡片中。'],
    new: ['建群与开工分开', '从预设选一组伙伴，也可以用一句话描述想做的事。进群后再开始第一项任务。'],
    activity: ['优先处理等你回答的事', '点一条问题，回到它在会话里的位置。确认答案后再回来，待办会同步减少。'],
    pair: ['先和电脑配对', '可模拟扫码成功或二维码过期。手动连接用 DEMO 即可。'],
    error: ['保留已经完成的工作', '展开明细查看原因，再试一次。失败提示留在所属对话中。'],
    offline: ['草稿还在', '离线时继续编辑，重新连接后再发送。'],
    mailtask: ['临时任务的五分钟', '点倒计时旁的 × 永久保留。也可以快进五分钟，再从邮件重开同一项任务。'],
    goal: ['看谁在一起做', '正文和封面并行。前序交付后，小播接手发布。'],
  };
  function links() {
    return Object.entries(linksByGroup)
      .map(
        ([label, rows]) =>
          '<div class="scene-section"><h3>' +
          label +
          '</h3>' +
          rows
            .map(([id, i, title]) =>
              btn('scene:' + id, icon(i) + title, 'scene-link', '', s.scene === id ? 'aria-current="page"' : ''),
            )
            .join('') +
          '</div>',
      )
      .join('');
  }
  function actions() {
    return (
      '<div class="sim-grid">' +
      btn('demo:check', icon('ClockClockwise') + '下一次收信', 'sim-button') +
      btn('demo:finish', icon('PaperPlaneTilt') + '完成并回信', 'sim-button') +
      btn('demo:expire', icon('ClockCountdown') + '快进 5 分钟', 'sim-button') +
      btn(
        'demo:offline',
        icon(s.offline ? 'Plugs' : 'WifiSlash') + (s.offline ? '重新连接' : '模拟断线'),
        'sim-button',
      ) +
      '</div>'
    );
  }
  function render() {
    $('#system').innerHTML = clockBar();
    const list = $('#index'),
      offset = list.scrollTop;
    list.innerHTML =
      '<div class="studio-brand">' +
      joiArt(38) +
      signature +
      '<span>手机端</span></div>' +
      '<a href="mobile-board.html" class="board-link">' +
      icon('SquaresFour') +
      '并排看三屏' +
      icon('ArrowUpRight') +
      '</a>' +
      links();
    list.scrollTop = offset;
    const [headline, sub] = hints[s.scene] ||
      hints[s.current.view] || ['手机端交互原型', '通过返回键回到原来的内容，或者从左侧跳到另一个场景。'];
    $('#guide').innerHTML =
      '<div class="studio-tools">' +
      ib('demo:theme', document.body.classList.contains('dark') ? 'Sun' : 'Moon', '切换深浅外观') +
      btn('demo:reset', icon('ArrowCounterClockwise') + '重置', 'reset') +
      '</div>' +
      '<div class="tips"><h2>' +
      headline +
      '</h2><p>' +
      sub +
      '</p></div>' +
      '<div class="sim"><h3>演示控制</h3>' +
      actions() +
      '<small>离线样本 · 时间由你推进</small></div>';
  }
  return { render, actions, links };
})();
