/* global $, badge, button, chatBubble, current, esc, face, ib, icon, jobState, jobText, modal, people,
   taskRoute */
/* exported memberHeading, surveyAction, surveyWork */

'use strict';

function memberHeading(t, job) {
  const state = jobState(t, job);
  return `<div class="line drawer-head">
    ${ib('go:' + taskRoute(t), 'ArrowLeft', '返回当前目标')}
    ${face(job.agent, 32, state)}
    <div class="grow"><h2>${esc(people[job.agent][0])} ${badge(state)}</h2><small>${esc(job.title)}</small></div>
    ${ib('go:' + current(), 'X', '关闭详情')}
  </div>`;
}

function deliveryTextBlock(t, job) {
  if (!job.surveyNotes) {
    return `<p class="job-result">${esc(jobText(t, job))}</p>${job.detail ? `<p>${esc(job.detail)}</p>` : ''}`;
  }
  return `<p><strong>128 位读者</strong>参与投票，76 位选择了「AI 协作」，占 59.4%。其中 47 位留下了具体建议。</p>
    <h3>读者建议明细</h3>
    <div class="survey-table">
      <div class="survey-tools">
        <span class="grow">47 行 · 12 列</span>
        <span class="survey-paging">
          ${ib('notesLeft', 'CaretLeft', '向左查看更多列')}${ib('notesRight', 'CaretRight', '向右查看更多列')}
        </span>
        ${button('notesSwitch', icon('List') + '<span>逐条查看</span>', 'survey-view', '逐条查看')}
        ${ib('notesExpand', 'ArrowUpRight', '放大表格')}
      </div>
      ${surveyGrid()}
      <ol class="survey-records" hidden></ol>
    </div>
    <p>建议从一次真实的交稿讲起，分别呈现起草、核实与校对三个环节。</p>`;
}

const surveyKeys = ['#','建议主题','回答 ID','选题','渠道','状态','优先级','跟进日期','负责人','提交时间','原文','备注'];
const surveyTopics = [
  '三人接力写稿的分工', '从访谈到初稿的第一步', '怎样保留作者的语气', '交稿前的核对清单',
  '写作工具如何选', '编辑和作者怎样协作', '素材整理的习惯', '下期选题的讨论方式',
];
const surveyEntries = Array.from({length: 47}, (_, i) => [
  i + 1, surveyTopics[i % surveyTopics.length], 9012400101 + i, 'AI 协作', i % 2 ? '邮件' : '站内投票',
  '已核对', i % 3 ? 'P2' : 'P1', '2026-12-31', '小研', '2026-12-23 09:' + (i + 10),
  button('notesOriginal:' + i, '查看', 'survey-link'), i % 3 ? '归入素材库' : '<strong>适合采访</strong>',
]);

function surveyGrid() {
  return `<div class="survey-grid" tabindex="0" role="region" aria-label="47 行 · 12 列"><table>
    <thead><tr>${surveyKeys.map(h => '<th>' + h + '</th>').join('')}</tr></thead>
    <tbody>${surveyEntries.map(cells => '<tr><td>' + cells.join('</td><td>') + '</td></tr>').join('')}</tbody>
  </table></div>`;
}

function surveyAction(a, b) {
  const block = $('.survey-table'), grid = $('.survey-table .survey-grid'), records = $('.survey-records');
  if (a === 'notesOriginal') {
    const item = surveyEntries[Number(b)];
    return modal('读者建议', '<p>希望下一期可以详细讲讲「' + item[1] + '」，最好用一个真实的例子说明。</p>');
  }
  if (a === 'notesExpand') {
    modal('47 行 · 12 列', surveyGrid());
    const enlarged = $('#dialog .survey-grid');
    const selected = records.querySelector('details[open]');
    enlarged.scrollTop = !records.hidden && selected ? selected.parentElement.offsetTop - records.offsetTop : grid.scrollTop;
    enlarged.scrollLeft = grid.scrollLeft;
    return;
  }
  if (a === 'notesSwitch') {
    const showRecords = records.hidden;
    records.hidden = !showRecords;
    grid.hidden = showRecords;
    block.querySelector('.survey-paging').hidden = showRecords;
    const toggle = block.querySelector('.survey-view');
    const title = showRecords ? '表格视图' : '逐条查看';
    toggle.setAttribute('aria-label', title);
    toggle.title = title;
    toggle.innerHTML = icon(showRecords ? 'SquaresFour' : 'List') + '<span>' + title + '</span>';
    if (!records.children.length) records.innerHTML = surveyEntries.map(cells => `<li><details>
      <summary><span>${cells[0]}</span><strong class="grow">${cells[1]}</strong>${icon('CaretRight')}</summary>
      <dl>${cells.map((value, i) => '<dt>' + surveyKeys[i] + '</dt><dd>' + value + '</dd>').join('')}</dl>
    </details></li>`).join('');
    return;
  }
  grid.scrollLeft += (a === 'notesLeft' ? -1 : 1) * Math.floor((grid.clientWidth - 38) * .85);
}

function surveyWork(s) {
  const action = (fail) => `<details class="survey-command">
    <summary>${icon('Wrench')} 执行命令 ${fail ? '2 次 <span>1 次失败</span>' : icon('Check')}${icon('CaretDown')}</summary>
    <div>${fail ? '<code>node scripts/count.js responses.csv</code><span>未找到输入文件</span>' : ''}
    <code>node scripts/${fail ? 'count' : 'topics'}.js data/responses.csv</code>处理完毕</div>
  </details>`;
  return chatBubble(s, 'agent', '我先按回答编号去重，再核对两份记录。') + action(true) +
    chatBubble(s, 'agent', '共 128 份有效回答，接下来按主题整理补充建议。') + action(false) +
    `<div class="chat-turn chat-agent">${face(s.job.agent, 24)}<div class="chat-bubble survey-body">${deliveryTextBlock(s.task, s.job)}</div></div>`;
}
