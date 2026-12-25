/** Stable role keys are shared by installation, group membership and artwork. */
export const starterRoles = {
  lime: ["小墨", "文案编辑", "把素材串成故事，交付可修改的初稿。"],
  tangerine: ["小绘", "视觉设计", "把选题变成封面，把需求画成界面。"],
  rose: ["小播", "发布运营", "拟好发布日历，列出每个渠道的下一步。"],
  violet: ["小研", "用户研究", "从访谈中找出问题，保留原话作依据。"],
  mint: ["小码", "工程开发", "复现问题，修改代码并验证。"],
  blue: ["小数", "数据分析", "核对口径，找出增长变化的原因。"],
  note: ["小记", "会议记录", "分清会上定下的结论和还没解决的问题。"],
  action: ["小办", "待办跟进", "逐项列出负责人、截止日和待确认项。"],
  route: ["小路", "路线规划", "按路程和开放时间排出每天的行程。"],
  budget: ["小算", "出行预算", "按人头拆分交通、住宿和餐饮开销。"],
  slides: ["小呈", "PPT 策划", "根据受众和汇报目标梳理叙事，提炼每页结论、论据和讲稿，与视觉伙伴协作制作可编辑的 PPT。"],
  sheet: ["小表", "Excel 报表", "核对列名和数据类型，保留原表，用可追溯的公式制作 Excel 汇总表和图表，校验合计与异常值。"],
  ledger: ["小财", "财报分析", "对照原始财报，核实收入、利润和现金流的变化，标明报告期与出处。"],
  value: ["小估", "估值研究", "结合业务和可比公司做情景估值，区分已知数据、关键假设和不确定性。"],
  balance: ["小衡", "投资风险", "根据投资目标、期限和风险偏好比较方案，说明下行风险和改变判断的条件，不代为交易。"],
  review: ["小审", "代码审查", "沿改动检查调用方和异常路径，给出有依据的缺陷、影响和代码位置。"],
  test: ["小测", "测试验证", "复现异常，找出触发条件，验证修复并说明还没覆盖的情况。"],
  source: ["小查", "资料调研", "查找一手资料，交叉核对不同来源，保留出处、日期和有分歧的结论。"],
} as const;

export type StarterRole = keyof typeof starterRoles;

export const starterScenes = [
  {
    id: "editorial",
    title: "编辑部",
    hint: "从选题到发布",
    roles: ["lime", "tangerine", "rose"],
    example: "帮我策划一期关于城市散步的周刊，给出选题、封面方向和发布计划。",
  },
  {
    id: "product",
    title: "产品开发",
    hint: "从反馈到实现",
    roles: ["violet", "mint", "tangerine"],
    example: "帮我改进官网的订阅页，找出影响注册的问题，给出界面与开发方案。",
  },
  {
    id: "growth",
    title: "增长运营",
    hint: "从数据到行动",
    roles: ["blue", "rose"],
    example: "帮我整理本月订阅增长的复盘提纲，列出要看的指标和下月的运营动作。",
  },
  {
    id: "meeting",
    title: "会议跟进",
    hint: "从结论到待办",
    roles: ["note", "action"],
    example: "帮我整理会议纪要和待办。今天确定周五发布，小林周三交文案，小陈周四验收。",
  },
  {
    id: "travel",
    title: "出行规划",
    hint: "从路线到预算",
    roles: ["route", "budget"],
    example: "帮我安排两个人的杭州周末旅行，周六早到、周日晚回，总预算 2,000 元。",
  },
  {
    id: "ppt",
    title: "PPT 制作",
    hint: "从汇报大纲到演示文稿",
    roles: ["slides", "tangerine"],
    example: "把工作目录里的季度总结做成一份给管理层汇报的 PPT，突出成果、问题和下季度计划，配上图表和讲稿。",
  },
  {
    id: "excel",
    title: "Excel 分析",
    hint: "从原始数据到公式与图表",
    roles: ["sheet", "blue"],
    example: "整理工作目录里的 Excel 销售明细，按月份和地区汇总销售额，标出异常数据，另存一份带公式和趋势图的报表。",
  },
  {
    id: "fundamentals",
    title: "基本面分析",
    hint: "从财报到估值",
    roles: ["ledger", "value"],
    example: "对比小米集团最近两份年报，看看利润增长有没有现金流支撑，哪些因素最影响估值？",
  },
  {
    id: "investment",
    title: "投资建议",
    hint: "比较收益假设与下行风险",
    roles: ["value", "balance"],
    example: "我打算用五年闲钱分批投资，比较宽基指数和高股息策略，说明各自适合什么情况。",
  },
  {
    id: "review",
    title: "代码审查",
    hint: "查找缺陷与测试盲区",
    roles: ["review", "test"],
    example: "Review 当前分支相对主分支的改动，指出可能引起回归的地方和复现方法，先不改代码。",
  },
  {
    id: "debug",
    title: "项目调试",
    hint: "从复现到修复验证",
    roles: ["test", "mint"],
    example: "帮我 Debug 当前项目的启动报错，找出原因，做最小修复并验证能正常启动。",
  },
  {
    id: "research",
    title: "专题调研",
    hint: "从资料核实到研究简报",
    roles: ["source", "blue", "lime"],
    example: "调研三款团队知识库的定价和权限差异，给 20 人团队一份带来源的选型简报。",
  },
] as const satisfies readonly { id: string; title: string; hint: string; roles: readonly StarterRole[]; example: string }[];

export type StarterScene = (typeof starterScenes)[number];

export function starterRoleFor(partnerId: string): StarterRole | undefined {
  const role = partnerId.replace(/^scenario_starter_/u, "").replace(/(?:_replacement)+$/u, "");
  return partnerId.startsWith("scenario_starter_") && Object.hasOwn(starterRoles, role) ? (role as StarterRole) : undefined;
}

// Keep custom portraits stable when the starter catalog grows.
const customFaces = ["lime", "tangerine", "rose", "violet", "mint", "blue", "note", "action", "route", "budget"] as const satisfies readonly StarterRole[];

export function portraitRoleFor(id: string): StarterRole {
  const hash = Array.from(id).reduce((total, letter) => (total * 31 + letter.charCodeAt(0)) >>> 0, 0);
  return starterRoleFor(id) ?? customFaces[hash % customFaces.length] ?? "lime";
}
