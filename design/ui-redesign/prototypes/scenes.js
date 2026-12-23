/* global button, closeModal, context, createTask, displayTitles, drafts, editDraft, esc, face, groups,
   icon, joiArt, journey, keys, modal, msg, navigate, nextId, orders, pill, primary, refineTitles, tasks,
   touch */
/* exported firstHome, memberships, sampleMessage, sceneDispatch, sceneList, showExamples */

'use strict';

// Starter sets own templates. A group's current membership never defines a reusable scene.
const starterAgents = {
  lime: ['小墨', '文案编辑', '把素材串成故事，交付可修改的初稿。', '常驻'],
  tangerine: ['小绘', '视觉设计', '把选题变成封面，把需求画成界面。', '常驻'],
  rose: ['小播', '发布运营', '拟好发布日历，列出每个渠道的下一步。', '常驻'],
  violet: ['小研', '用户研究', '从访谈中找出问题，保留原话作依据。', '临时'],
  mint: ['小码', '工程开发', '复现问题，修改代码并验证。', '临时'],
  blue: ['小数', '数据分析', '核对口径，找出增长变化的原因。', '常驻'],
  note: ['小记', '会议记录', '分清会上定下的结论和还没解决的问题。', '常驻'],
  action: ['小办', '待办跟进', '逐项列出负责人、截止日和待确认项。', '常驻'],
  route: ['小路', '路线规划', '按路程和开放时间排出每天的行程。', '常驻'],
  budget: ['小算', '出行预算', '按人头拆分交通、住宿和餐饮开销。', '常驻'],
  ledger: ['小财', '财报分析', '对照原始财报，核实收入、利润和现金流的变化，标明报告期与出处。', '常驻'],
  value: ['小估', '估值研究', '结合业务和可比公司做情景估值，区分已知数据、关键假设和不确定性。', '常驻'],
  balance: ['小衡', '投资风险', '根据投资目标、期限和风险偏好比较方案，说明下行风险和改变判断的条件，不代为交易。', '常驻'],
  review: ['小审', '代码审查', '沿改动检查调用方和异常路径，给出有依据的缺陷、影响和代码位置。', '常驻'],
  test: ['小测', '测试验证', '复现异常，找出触发条件，验证修复并说明还没覆盖的情况。', '常驻'],
  slides: ['小呈', 'PPT 策划', '提炼每页结论、论据和讲稿，制作可编辑的演示文稿。', '常驻'],
  sheet: ['小表', 'Excel 报表', '核对数据类型，制作带公式和图表的报表，校验合计与异常值。', '常驻'],
  source: ['小查', '资料调研', '查找一手资料，交叉核对不同来源，保留出处、日期和有分歧的结论。', '常驻'],
};
const starterScenes = {
  editorial: {
    name: '编辑部',
    title: '策划一期周刊',
    members: ['lime', 'tangerine', 'rose'],
    example: '帮我策划一期关于城市散步的周刊，给出选题、封面方向和发布计划。',
    hint: '从选题到发布',
    group: '周刊策划',
    matches: /周刊|封面|稿件|推文/,
    jobs: ['列出周刊大纲', '构思封面', '整理发布计划'],
  },
  product: {
    name: '产品开发',
    title: '改进订阅页',
    members: ['violet', 'mint', 'tangerine'],
    example: '帮我改进官网的订阅页，找出影响注册的问题，给出界面与开发方案。',
    hint: '从反馈到实现',
    group: '订阅页改版',
    matches: /官网|网页|订阅页|开发|产品设计/,
    jobs: ['梳理注册阻力', '拆解实现方案', '绘制改版草图'],
  },
  growth: {
    name: '增长运营',
    title: '分析订阅增长',
    members: ['blue', 'rose'],
    example: '帮我整理本月订阅增长的复盘提纲，列出要看的指标和下月的运营动作。',
    hint: '从数据到行动',
    group: '增长复盘',
    matches: /增长|运营|复盘指标/,
    jobs: ['核对增长指标', '拟定下月运营动作'],
  },
  meeting: {
    name: '会议跟进',
    title: '整理会议纪要',
    members: ['note', 'action'],
    example: '帮我整理会议纪要和待办。今天确定周五发布，小林周三交文案，小陈周四验收。',
    hint: '从结论到待办',
    group: '周五发布跟进',
    matches: /会议|开会|会后|纪要|周会|例会/,
    jobs: ['提炼会议结论', '整理负责人和时间'],
  },
  travel: {
    name: '出行规划',
    title: '安排周末旅行',
    members: ['route', 'budget'],
    example: '帮我安排两个人的杭州周末旅行，周六早到、周日晚回，总预算 2,000 元。',
    hint: '从路线到预算',
    group: '周末旅行',
    matches: /旅行|旅游|行程|住宿|出行|路线/,
    jobs: ['规划两天路线', '拆分两人预算'],
  },
  ppt: {
    name: 'PPT 制作',
    title: '制作季度汇报',
    members: ['slides', 'tangerine'],
    example: '把工作目录里的季度总结做成一份给管理层汇报的 PPT，突出成果、问题和下季度计划，配上图表和讲稿。',
    hint: '从汇报大纲到演示文稿',
    group: '季度汇报',
    matches: /PPT|演示文稿|幻灯片/i,
    jobs: ['梳理汇报大纲与讲稿', '设计图表和页面'],
  },
  excel: {
    name: 'Excel 分析',
    title: '制作销售报表',
    members: ['sheet', 'blue'],
    example: '整理工作目录里的 Excel 销售明细，按月份和地区汇总销售额，标出异常数据，另存一份带公式和趋势图的报表。',
    hint: '从原始数据到公式与图表',
    group: '销售报表',
    matches: /Excel|电子表格|销售明细/i,
    jobs: ['制作汇总表和趋势图', '核对异常和口径'],
  },
  fundamentals: {
    name: '基本面分析',
    title: '对比财报',
    members: ['ledger', 'value'],
    example: '对比小米集团最近两份年报，看看利润增长有没有现金流支撑，哪些因素最影响估值？',
    hint: '从财报到估值',
    group: '年报研究',
    matches: /财报|年报|基本面|估值/i,
    jobs: ['核实利润与现金流', '评估关键假设'],
  },
  investment: {
    name: '投资建议',
    title: '比较投资策略',
    members: ['value', 'balance'],
    example: '我打算用五年闲钱分批投资，比较宽基指数和高股息策略，说明各自适合什么情况。',
    hint: '比较收益假设与下行风险',
    group: '投资策略',
    matches: /投资|指数|股息/i,
    jobs: ['比较收益情景', '核对下行风险'],
  },
  review: {
    name: '代码审查',
    title: '审查分支改动',
    members: ['review', 'test'],
    example: 'Review 当前分支相对主分支的改动，指出可能引起回归的地方和复现方法，先不改代码。',
    hint: '查找缺陷与测试盲区',
    group: '代码审查',
    matches: /代码审查|review|回归/i,
    jobs: ['核查变更影响', '确认复现方式'],
  },
  debug: {
    name: '项目调试',
    title: '定位启动报错',
    members: ['test', 'mint'],
    example: '帮我 Debug 当前项目的启动报错，找出原因，做最小修复并验证能正常启动。',
    hint: '从复现到修复验证',
    group: '启动报错',
    matches: /调试|debug|启动报错|修复/i,
    jobs: ['复现启动问题', '定位并修复'],
  },
  research: {
    name: '专题调研',
    title: '调研团队知识库',
    members: ['source', 'blue', 'lime'],
    example: '调研三款团队知识库的定价和权限差异，给 20 人团队一份带来源的选型简报。',
    hint: '从资料核实到研究简报',
    group: '选型调研',
    matches: /调研|知识库|选型/i,
    jobs: ['核实产品信息', '对比价格', '撰写选型简报'],
  },
};
const people = {},
  scenes = {};
function installDefaults() {
  for (const [id, profile] of Object.entries(starterAgents)) people[id] ??= [...profile];
  for (const [id, s] of Object.entries(starterScenes)) scenes[id] ??= { ...s, members: [...s.members] };
}
installDefaults();

function memberships(id) {
  return keys(scenes)
    .filter((k) => scenes[k].members.includes(id))
    .map((k) => scenes[k].name)
    .join(' · ');
}
function teamFaces(ids, size = 36) {
  return `<span class="team-faces">${ids.map((id) => face(id, size)).join('')}</span>`;
}
function sceneList() {
  return (
    `<p class="catalog-note">${icon('CheckCircle')} 已自动安装 ${keys(scenes).length} 个场景和 ${keys(starterAgents).length} 位伙伴。使用时再建群。</p>` +
    keys(scenes)
      .map((k) => {
        const s = scenes[k];
        return `<section class="row scene-row">${teamFaces(s.members, 38)}
      <div class="grow"><strong>${s.name}</strong><small>${s.members.map((id) => esc(people[id][0])).join('、')} · ${s.hint}</small></div>
      <div>${button('example:' + k, '试一试', 'link')}${pill('scene:' + k, '加入群聊')}</div></section>`;
      })
      .join('')
  );
}
function sampleMessage(k) {
  const entry = (drafts.joi ??= { text: '', files: [], skills: [], model: '跟随群设置', agents: true });
  const s = scenes[k];
  const apply = () => {
    entry.text = s ? s.example : '你能帮我做什么？';
    entry.to = null;
    entry.direct = !s;
    closeModal();
    if (context === 'joi') editDraft();
    else {
      journey.focus = true;
      navigate('joi');
    }
  };
  if (entry.text.trim() && entry.text !== s?.example && entry.text !== '你能帮我做什么？') {
    modal(
      '替换当前草稿？',
      `<p>选用示例会替换 Joi 输入框里的文字。</p>${primary('useExample:' + k, '使用示例')} ${pill('close', '保留草稿')}`,
    );
    return;
  }
  apply();
}
function showExamples() {
  modal(
    '想从哪件事开始？',
    `<p>选一个例子填入输入框，改好再发。</p>` +
      keys(scenes)
        .map((k) => {
          const s = scenes[k];
          return button(
            'example:' + k,
            teamFaces(s.members, 27) +
              `<span class="grow"><b>${s.title}</b><small>${s.name} · ${s.members.map((id) => esc(people[id][0])).join('、')}</small></span>${icon('ArrowUpRight')}`,
            'row',
          );
        })
        .join(''),
  );
}
function sceneDispatch(k, text, files) {
  const s = scenes[k];
  const titles = displayTitles(text, k);
  const prior = orders.find((id) => groups[id].scene === k && !groups[id].archive);
  const g = prior || nextId();
  if (!prior)
    groups[g] = {
      name: titles.group,
      scope: s.hint,
      members: [...s.members],
      scene: k,
      time: '刚刚',
    };
  const team = groups[g];
  const plan = text === s.example ? examplePlans[k] : null;
  const work = s.members.map((agent, i) => {
    const assignment = plan?.jobs?.[agent];
    return { agent, title: s.jobs[i], result: plan ? exampleResults[k][i] : '', ...assignment };
  });
  const id = createTask(nextId(), g, null, titles.task, 'running', s.jobs.join('、') + '。', {
    fromJoi: true,
    exampleSummary: text === s.example ? exampleSummaries[k] : '',
    arrangement: plan?.why,
    files,
    request: text + (files.length ? '\n附件 · ' + files.join('、') : ''),
    work,
  });
  refineTitles({ group: prior ? null : team, task: tasks[id], brief: text });
  msg('joi', {
    by: 'joi',
    text: '交给「' + team.name + '」了。' + s.members.map((id, i) => people[id][0] + s.jobs[i]).join('，') + '。',
    receipt: [id],
  });
  touch(g);
}
function firstHome() {
  return `<div class="first-home">${joiArt(96, 'ready')}<h1>今天想做点什么？</h1>
    <p>直接和我聊就好。需要一起做的事，我会找合适的伙伴。</p>
    <div class="ideas">${button('example:chat', icon('ChatsCircle') + '你能做什么？', 'pill')}
    ${button('example:meeting', face('note', 22) + '整理会议纪要', 'pill')}
    ${button('example:travel', face('route', 22) + '安排周末旅行', 'pill')}</div>
    ${button('examples', '看看全部 ' + keys(scenes).length + ' 个场景' + icon('CaretRight'), 'link')}</div>`;
}

const examplePlans = {
  editorial: {
    why: '大纲和封面可以围绕同一个选题同时准备。大纲确定后，小播就能安排校对和发刊。',
    jobs: { rose: { stage: 1, preparing: true, handoff: '大纲已定，我让小播先排校对和发刊时间。' } },
  },
  product: {
    why: '先找出读者在哪一步放弃注册，再让设计和开发围绕同一处问题给出方案。',
    jobs: {
      mint: { stage: 1, preparing: true, handoff: '小研发现订阅流程中有几处填写负担。我让小码先拆解实现方案。' },
      tangerine: { stage: 1, preparing: true, handoff: '小绘会把缩减后的表单画成草图，方便核对手机上的操作。' },
    },
  },
  growth: { why: '小数负责核对增长数据，小播同步整理可尝试的运营动作。拿到真实数据后再判断哪些渠道更有效。' },
  meeting: { why: '小记整理会上确认的决定，小办从同一份记录里核对负责人和时间，两份结果可以相互校验。' },
  travel: { why: '行程和预算要一起看。小路按两天安排景点，小算核对两个人的开销能否控制在 2,000 元内。' },
};
const exampleSummaries = {
  editorial: '本期主题定为「沿河慢走」，封面用绿色步道串起三个地点，计划周五发刊。',
  product: '优先缩减表单字段，让读者在手机上也能直接看到订阅入口和提交反馈。',
  growth: '下一步分别试验站内推荐和读者分享。增长结论还需要实际数据验证。',
  meeting: '周三交文案，周四验收，周五发布。发布负责人还需要确认。',
  travel: '两天安排了白堤、九溪和龙井，两人预算合计 2,000 元。',
};
const exampleResults = {
  editorial: [
    '本期主题「沿河慢走」。开头从桥下的旧书摊写起，正文记录三次停留，结尾附一条步行路线。',
    '封面沿用街巷地图的折线，用一条绿色步道串起书摊、老桥和河岸。',
    '周三确定选题，周四完成校对与封面，周五发刊。',
  ],
  product: [
    '先检查按钮是否易找到、表单字段是否过多，再观察提交后的反馈。',
    '先缩减必填字段，再补充提交中、成功和失败状态，最后验证窄屏。',
    '首屏展示一段样刊，邮箱框与订阅按钮并排，窄屏改为上下排列。',
  ],
  growth: [
    '跟踪新增、退订和净增长，按来源对比转化率。结论待真实数据核对。',
    '下月分别试验站内推荐位和老读者分享，按周对照新增订阅。',
  ],
  meeting: [
    '会议决定周五发布。文案交付和验收安排在发布前完成。',
    '周三 · 小林交文案。周四 · 小陈验收。周五 · 发布，负责人待确认。',
  ],
  travel: [
    '周六从断桥沿白堤散步，下午去北山街。周日走九溪和龙井，傍晚返程。',
    '两人预算示例，往返交通 600 元、住宿 500 元、餐饮 500 元、市内交通 200 元、预留 200 元。共 2,000 元。',
  ],
};
