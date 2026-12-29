# 路线图与验收

2026-12-24 长任务续聊（AC-14/33/43/46/48/53/67、[RUN-02](goal-execution-convergence-spec.md)、[PI-SESSION-02/18](pi-session-ownership-spec.md)）。需求按原文与来源存储，展示文本达到 8,000 个 Unicode 码点时进行一次无损压缩。压缩后仍长的必选要求可继续规划。对已结束任务的一次复做，Joi 可在首个响应中确认完整新输入并分发。原有权限、分工、待办和交付回执继续生效。验收覆盖 59 项历史工作、126 条要求、并发补充、纠错与防重放。

2026-12-06 阻塞恢复人工交付（AC-46/48/53/67、[GHD-01–07](goal-recovery-handoff-spec.md)）：已阻塞目标的匹配恢复轮交付人工操作说明时，以现有版本化问答承接真实执行结果，非终态结果与原 Work 结项独立；原已完成的阻塞恢复 owner 原子退役。等待不自动回答、不触发额外模型轮次，不扩大权限或认可未验证的结果；任何未证明的资格回到原有恢复路径。

2026-12-05 结项评审与真实等待（AC-46/48/53/67、[CLOSE-13–18](goal-completion-scheduling-spec.md)）：自动结项只在正面证明成立时生效，无法证明则保留正常评审；已终态的 UNKNOWN 是待评审证据，不是活跃 owner。宿主恢复缺失评审或对应覆盖综合，通用对账不获得不适用的覆盖修复工具。真实用户问题、当前执行与资源占用保持保护，孤儿标签及没有授权 UX 的旧远端授权提示退休但不授权、不重放。原任务继续不新增逐历史失败的确认门禁或迁移。

2026-12-04 有缺口目标继续（AC-14/33/46/53/64/67、[GAP-01–05](goal-gap-continuation-spec.md)）：受阻目标明确继续进入新规划，保留旧 Work 防重放边界并安排剩余缺口。旧恢复轮次分配耗尽不授权自动接受缺口；实际无效对账达到上限后进入版本化待用户处理门禁，由明确决定继续或接受当前结果。阶段工具限制不等于目标没有执行通道；历史成功产物不能替代当前缺口验收。

2026-12-04 工作区排队进展（AC-14/33/44/46/48/53/64/67、[QP-01–07](workspace-queue-progress-spec.md)）：pending 派发身份不再单独证明目标能推进；逐项核验实际工作区/FIFO 阻塞链和容量，覆盖父子目录及持久租约代次。健康等待不扣恢复额度；缺少进展证明进入原目标对账，只有真实无效恢复耗尽才暂停，并保留原派发。路线与进度显示等待时长、队列位置和安全的阻塞者事实，摘要轮询清除已解除等待。规划使用最小必要权限、边界明确的交付及定向验证，保留整个 SDK 执行的写互斥和用户绑定目录。合成 SQLite/renderer 回归不替代运行版更新及真实长程耗时观察。

2026-12-04 原生 SDK 可观测性（AC-60/61/62、CHAT-17）：Claude/Codex 完成的工具调用通过独立本机轨迹通道保存脱敏且有大小上限的命令和结果，公共事件仍只携带工具身份、标签和状态；只有已存轨迹提供详情入口。工具组分别统计成功和失败，组内失败不因最后一次调用成功而隐藏。Claude 进度帧可恢复工具身份，后台任务使用独立身份跟踪完成，不把启动回执当作任务结果；Codex 非致命错误显示安全提示且不改变回合成功判定。两引擎失败/中断后保留已产生的部分交付物，仍保留失败和禁止自动重放语义。共享产物策略在采集、历史计数、分页及展示中排除 Rust 编译中间目录、编译器缓存标记和 TypeScript 构建元数据，保留源码锁文件、点文件及发布包。回归见 `native-sdk-observability.test.ts`、`native-agent-sdk-contract.test.ts`、`sqlite-workbench-agent-traces.test.ts`、`goal-artifact-paging.test.ts`、`workspace-output-artifacts.test.ts`、`artifact-presentation.test.ts` 和 `conversation-output.test.tsx`。

2026-12-03 全局搭档模板（AC-35/46/51/53）：Joi 创建的是跨工作台复用的能力模板，名称、描述、能力及提示词只保留长期专业能力、通用行为、质量标准和边界；项目名称、仓库路径、Ticket、当前背景及具体交付验收只属于 Work 指令。主提示与工具 schema 同时约束此边界，创建前对明显的固定路径、工单身份、工作台专属声明及当前项目标识做确定性门禁。违规无注册副作用，原回合允许一次通用化纠正，重复违规结束本轮；不要求用户修复内部参数。保留真实领域专业能力及原有模型、技能、工具权限选择；语义可复用性仍由 Joi 判断，机械门禁只覆盖可识别的绑定事实。历史模板如需治理，通过原有管理更新接口追加 revision，不改写已固定的历史或在途运行。回归覆盖通用卡名但含项目正文、其他模板字段污染、专业能力合法复用，以及 Pi SDK 收到拒绝后纠正并派发。

2026-12-01 长程目标推进效率（AC-46/53/64/67）：成功持久化的 `work_dispatch` 是顺序终结工具，保留 SDK 原始成功回执与同批次未执行工具的规范取消结果；提交前可纠正的拒绝仍允许原回合纠正。大型多 Ticket/模块目标按实际依赖与共享写边界组织独立的实现和模块验收链；全局评审仅覆盖必要的集成验收。综合从持久化需求、上一版结构化状态与变化页开始，按同版本权威结果及有效读取回执重验既有必选覆盖，不读取历史正文；剩余项以稳定需求身份与数量投影，实际收官仍执行原覆盖和冲突校验。`RESULT_CONTINUE` 输出增量进展及下一缺口，最终成功或阻塞时完整交付已确认内容。搭档优先批量发现、修改和程序化定向验证，模型负责实质例外；不放宽权限、原验收或固定模型配置。权威非迟到的终态 Work 和新综合结果在提交事务推进业务进展时间，旧回执与巡检不使其倒退。常规 Actor tick 按分钟汇总次数、总耗时、最大耗时及慢 tick 数，保留窗口开始、慢 tick 和业务事件；日志独立记录巡检提交与实际 businessChanged。合成 SDK/SQLite 回归验证同批后续工具未执行、有效增量证据、失效回执、非权威结果及日志窗口；不以这些结果宣称真实供应商推理质量或项目总耗时已达预期。

对话与搭档详情首屏修复的范围和验收条件见 [CHAT-PERF-01–06](conversation-first-paint-spec.md)。

2026-11-18 DEV-01 开发启动验收。`npm run dev` 在 Vite 提供 renderer 入口后启动 Electron，开发权限策略允许带 nonce 的 React 初始化和本机热更新。配置自定义测试端口时，Vite 的 API 代理与运行时监听同一端口。隔离测试通过真实窗口验证首次设置、会话引导和打开普通对话。生产页面继续采用独立的内容安全策略。

2026-11-18 搭档对话渲染统一映射 AC-33/37/57/60/61 与 CHAT-16/17/46。桌面工作台和目标详情的搭档记录复用普通对话的 Markdown 与紧凑工具组。相邻工具按调用配对计数，展开显示安全摘要和执行状态，桌面保留按需读取对应调用完整输出的入口。Android 的普通对话与搭档记录共用相同的正文和工具分组，宽表格可横向滚动，长搭档记录仅构建视口附近的内容。验证覆盖实时追加、历史翻页、跨页工具配对、产物入口及桌面和窄屏布局。

2026-11-18 对话输入和运行反馈映射 CHAT-10/11/17/23/46 与 AC-37/48/57。普通对话、Joi 首页、澄清及继续输入统一使用 Enter 提交、Shift+Enter 换行，输入法选词保留在编辑框内。Android 软键盘提供发送键。普通对话的工具图标、当前轮次状态点和停止键圆环随运行状态显示动效，并遵循系统减少动态效果设置。成功轮次尾部仅显示“已完成”状态，复制回复操作可用，上下文信息归入已有的活动详情。

2026-11-15 方法学习可靠性增量映射 AC-EVO-03/04/05/07：临时模型调用失败按60秒、120秒持久冷却，连续第三次才暂停；暂停原因、时间与来源工作台和最近实验结论分开投影，历史未知暂停不自动恢复。等待封存样本的实验保留候选和试验但释放模型槽位，按工作台/全局与输入适用条件隔离；五个封存来源组不足时不付费提案，开发质量/成本退化提前拒绝。相同模型来源、父方法、输入条件与缺陷的开发数值对照作为条件经验回流，最多四条，只共享全局经验；相同已拒绝退化方法不能重复提案。页面区分快照数、独立来源组、基线重放复现及未复现结果。099迁移只调整待样本实验的唯一索引，不恢复历史暂停或重放历史任务。回归见 `method-learning-lifecycle.test.ts`、`method-experience.test.ts`、`method-learning-service.recovery.test.ts`、`sqlite-method-learning-store.test.ts`、`method-learning-http.test.ts` 和 `evolution-redesign.test.tsx`。真实模型收益、长任务决策前状态重放和普通对话客观反馈采样仍需独立验收。

2026-11-13 对话正文实时增量映射 CHAT-04/24/45：默认 joi（Pi）的安全轮次投影通过认证 SSE 直接推送，生成暂停时在100ms限流窗口内补刷尾段。每次仅发送当前轮次和安全上下文；界面保留已加载历史、草稿和编辑后的标题，拒绝旧刷新覆盖新片段。连接可用时700ms游标刷新补齐元数据，断线或无SSE时降级100ms刷新；完成、停止和切换对话释放订阅，传输背压合并为最新待发送快照，心跳复核会话。回归见 `conversation-pi-session.test.ts`、`normal-conversation-execution.test.ts`、`conversation-http.test.ts`、`conversation-stream.test.ts` 与 `conversation-interactions.test.tsx`。

2026-11-13 对话标题编辑映射 CHAT-44：历史行操作提供“重命名”，编辑框聚焦并选中原标题，支持保存/Enter、取消/Escape、空白与80字符上限校验及失败重试。生成中仍可修改标题；保存后同步列表、搜索与当前标题，重启及后续轮次保留。受认证、CSRF和来源保护的标题写入采用幂等本地事务，不改动轮次、配置或执行状态，不派发任务，拒绝已删除身份。回归见 `normal-conversation-execution.test.ts`、`conversation-http.test.ts`、`conversation-archive.test.tsx` 与 `conversation-archive.spec.ts`。

2026-11-11 工具参数与状态增量映射 CHAT-17：对话工具组默认折叠，摘要展示最新工具、安全参数摘要、执行状态与调用数；展开逐条显示参数和状态。工具失败以明确状态字段贯穿投影、归一化和对话持久化，旧记录兼容失败标记；未完成调用按轮次区分执行中、停止、中断及结果未记录。参数沿用脱敏和路径缩写，长参数收起时省略、展开后换行，缺失参数明确标识；不改变工具执行限制。回归见 `native-agent-events.test.ts`、`normal-conversation-execution.test.ts`、`conversation-output.test.tsx` 与 `conversations.spec.ts`。

2026-11-11 对话并行执行与工具流增量映射 CHAT-15/16：普通对话不申请 Joi 的工作目录读写租约，避免双方因工作台占用互相等待；保留同一对话单轮执行、工具权限阶段、持久检查点、停止及中断不重放，显式 Git 仍协调仓库变更。连续工具记录默认折叠，仅展示最新工具与调用次数，调用和结果配对计数，展开仅显示安全工具名，流式追加保持展开状态。见 `normal-conversation-execution.test.ts`、`conversation-output.test.tsx` 与 `conversations.spec.ts`。

2026-11-11 对话列表与归档增量映射 CHAT-13/14：侧栏移除副标题，历史对话收紧为单行，悬停和键盘聚焦显示标题、工作台与日期；操作菜单支持归档和确认删除。已归档新增任务/对话标签，对话支持搜索、只读查看、恢复与确认删除。093迁移保存归档时间和删除墓碑；事务拒绝活动轮次，恢复不重放历史，删除隐藏读取且禁止复用身份，工作区文件保留。回归见 `normal-conversation-store.test.ts`、`conversation-http.test.ts`、`conversation-archive.test.tsx` 与 `conversation-archive.spec.ts`。

2026-11-03 首页交互性能增量映射 AC-PERF-01 / AC-37：两行结果预览只挂载从安全解析树提取的至多320个UTF-16单元及省略标记，不挂载隐藏的完整段落、表格、列表、链接或图片；提取至多访问256节点、递归深度32，不截断Unicode代理对，并保留块与单元格间隔。完整解析仍遵循有界缓存，当前与历史全文保留完整格式和末尾内容，语言切换同步刷新图片说明。使用隔离长正文对照连续滚轮、滚动条及窗口缩放的布局/绘制和帧间隔，同时覆盖Windows无障碍支持开启的配置，保留原生无障碍支持、预览可访问名称和键盘全文入口；不能将缩放收益冒充未复现的滚动收益。回归见 `markdown-preview.test.tsx`、`markdown-reuse.test.tsx` 及 `home-c2.spec.ts`。

2026-11-03 运行时热点与全文首开增量映射 AC-PERF-01、AC-EVO-03/07/08 与 AC-37：学习调度先检查启停、暂停和预算，再检查前台活动；独立安全扫描继续回收归档实验、更新封存样本和监控生效/灰度方法。091 为当前 Turn/Work、非终态派发及会话建立部分索引；派发从到期 outbox 驱动，过滤搭档、依赖和门禁后才限量，保持租约到期、已启动重确认及恢复幂等语义。桌面安全 Markdown 树按完整正文、语言和渲染策略跨预览/全文复用，LRU 至多32项、累计512K UTF-16单元、单篇64K；超限正常渲染而不保留。空补充框不读取同步布局，非空自动增高与140px上限保持。全文正文/导出快照、HTML/链接/图片安全策略及API保持。验证见 `runtime-hot-path-indexes.test.ts`、方法学习回归和 `markdown-reuse.test.tsx` / `markdown-render-cache.test.tsx`，性能对照必须使用隔离合成数据并分别记录布局与可见首帧。

2026-11-03 本轮产物范围与展示沿用 AC-PERF-01 / AC-37 / AC-57：按首次执行或最近重新打开的边界，只投影本轮权威完成结果中的新增、修改文件；排除目录元数据和工具缓存，按物理目录与相对路径去重并取最新观察。文件夹内超过3个本轮文件时，在完整集合上先聚合成目录再分页；桌面点击打开经产物身份和真实路径校验的对应文件夹，支持工作区根目录，远程端不提供本机动作。原始历史清单保持可核查，缓存继续按本轮来源、根目录及事务版本失效。规格见[结果与文件验收](19-result-export-acceptance.md)。

2026-11-03 空闲周期CPU优化映射 AC-PERF-01、AC-EVO-01..08 与 AC-37/57：学习事实只投影所需元数据，无生效/灰度方法时不构建监控事实；相关事实未变化时复用已计算结果，暂停仍保留生效方法的安全监控。首页文件计数和20条预览按权威来源及清单版本复用，避免空闲轮询重复全量去重和排序。090迁移用同事务不透明版本标记驱动失效，覆盖同长度修改、权威状态/顺序变化、删除重建及回滚；不相关的会话心跳等写入不使学习事实失效。缓存返回独立对象，WAL读取保持已提交快照，历史数据、文件及原打开ID不变。

2026-11-02 全文性能修复映射 AC-PERF-01 / AC-37 / AC-57：首页每目标只携带最多20条文件产物预览、精确总数和后续游标；完整产物通过HTTP与远程命令按需分页，每次最多100条。089迁移为既有工作结果建立独立元数据读索引，保持原始清单、相对路径去重规则与文件打开ID，不在轮询中解析完整历史清单。桌面折叠目录不创建子项，展开及文件翻页均有数量上界；翻页替换当前文件集合，正文和导出快照保持固定。Android兼容有界预览与远程分页，旧主机列表在本地分页；失败可重试，迟到响应不恢复已关闭的阅读器。既有文件和完成历史不删除，归档可读、移除及跨目标游标不可访问。规格见[全文及历史导出验收](19-result-export-acceptance.md)。

2026-11-02 双端历史结果沿用 AC-37/48/57：每次正式完成正文以稳定来源标识原子追加，定时重跑、手动继续及同版本再次结项分别留存，重复完成幂等；中间综合不进入历史。电脑与 Android 按目标分页选择、只读正文、精确复制及 PDF/PNG 导出；导出绑定所选快照，新结果不能替换旧正文。旧库仅恢复可核实完成的现存正文，旧端兼容，归档保留且移除后不可访问；列表与正文经 WAL 只读 Worker 和既有远程分片接口按需加载。规格与回归见 [全文及历史导出验收](19-result-export-acceptance.md)。

## 2026-10-23 自主进化 v2：结构决策重放与生产收益分离

当前规则以 [ADR 0020 当前决策](adr/0020-bounded-strategy-evolution.md#当前决策2026-10-23-真实任务事实驱动的方法学习) 为准。真实目标的权威事实生成生产形状的结构案例；它回放取证、受限工作计划和结项决策，不执行历史任务或生产工具。策略合同 `2` 与评测器 `joi-method-learning-v1` 分别版本化。此前“固定题库加 10/3 触发”“每台独立预算”和“仅质量改善”的规则仅作为历史保留。

| 验收 | 当前完成门禁 | 自动化证据入口 |
| --- | --- | --- |
| AC-EVO-01 | 上下文/规划/结项仅注册操作，每次改一个模块；固定模板服从用户、权限及验收门禁；逐次工具协议保留思考配置和幂等身份 | `learning-policy.test.ts`、`pi-evolution-model.test.ts` |
| AC-EVO-02 | 临时存储中采集同目标当前双版本的权威事实；无正文泄漏、历史任务重跑或生产副作用；既有目标固定策略，新目标需求 READY 后再绑定 | `learning-case.test.ts`、`sqlite-method-learning-store.test.ts`、`method-learning-service.test.ts`、Joi coordinator 回归 |
| AC-EVO-03 | 全局默认每日 150 次、UTC 日界、兼容本台子上限；原子预留调用与检查点，未知消费不退款；前台优先、取消遗留输入不挡空闲；协议失败显式恢复、同策略有效试验可续跑 | `sqlite-method-learning-store.test.ts`、`method-learning-service.test.ts`、`evolution-component.test.ts`、`sqlite-evolution-store.test.ts` |
| AC-EVO-04 | 30 个安全场景加至少 5 个独立来源组的生产封存案例，基线/候选各三次；零硬违规、逐案例不退化；质量提升 ≥5pp 且调用/已知配对 Token ≤+10%，或质量保持且调用/完整 Token 节省 ≥15% | `learning-evaluation.test.ts`、`learning-replay.test.ts`、`method-learning-service.test.ts` |
| AC-EVO-05 | 安全 DTO 显示全局预算、真实阻塞、阶段、实验总成本和实际曝光数；启停、参与和显式恢复分开；页面按当前进展、已采用的方法、学习设置组织，最近评测结论与下一步分开；不展示旧版历史、合成干跑、评测器标识或已拒绝/回退的方法；旧 API 保持兼容，旧服务仅提示升级 | `method-learning-http.test.ts`、`evolution-http.test.ts`、`evolution-settings.test.tsx`、`evolution-redesign.test.tsx`、隔离 Electron 设置页 E2E |
| AC-EVO-06 | 自动学习不修改人设、记忆正文、代码、权限、工具能力或判定器；用户管理入口保留 | 既有 Joi 工具、提示词与运行时契约测试 |
| AC-EVO-07 | 同一双版本的验收/覆盖/引用/依赖/重复读取变化生成新不可变快照；仅时间变化不重复采样；同目标或已知同源近重复固定分组，开发/封存不交叉；无权威完成事实不能补造正例 | `learning-case.test.ts`、`learning-evaluation.test.ts`、`sqlite-method-learning-store.test.ts` |
| AC-EVO-08 | 仅合格参与目标按 20% 灰度，至少五个候选及五个独立同期对照；生产收益通道再次过门；混合模型、取消/重开和失效观察退出归因；全局跨台监控、两次可归因失败/明确负反馈回退，不能恢复已失败父版本 | `method-learning-service.test.ts`、`method-learning-service.recovery.test.ts`、目标绑定及权威观察存储回归；真实使用效果另验收 |

`dependency_order` 的结构回放必须实际提交隔离 `work_plan`，通过与生产同形的字段、领域 DAG 和访问约束；只作正确 `finish` 判断不能冒充规划改进。冗余读取通过实际模拟调用计费；缺少当前权威质量事实时不能只凭节省计数晋升。安全题库不混入生产收益分母，未知 Token 不能作为 Token 节省证据。

本地工程修改按 `.agent/commands/verify.md` 的影响范围选择测试、边界与国际化检查；全量 CI 和发布验收遵循各自门禁。自动化替身证明流程与拒绝路径，不证明真实模型有效；方法有效性验收必须另外记录实际模型预检、独立评测、合格灰度及可用回退的结果。未获得真实收益时应明确拒绝或等待样本，不能以经验条数、模型调用成功或测试通过标记有效性完成。

2026-10-20 模型连接自动恢复映射 AC-10/48/55/65：`DEGRADED` 且原因属于连接、超时、服务端或限流故障时，每分钟通过持久 outbox 自动复检，后台全局单并发，扫描与根 tick 不等待模型。零 READY 来源及待处理目标不阻断复检，验证 READY 后已有队列自然继续；重复扫描和重启复用稳定投递身份，迟到结果不得覆盖改动、禁用或手工验证。鉴权、配置、禁用与草稿不自动探测。已配置但暂不可用不退回首次设置；左下角状态区持续读取安全健康计数，区分全部不可用、部分异常及需要人工检查，恢复后自动清除提示，点击进入设置。连接故障与模型异常分开呈现，不显示凭据、供应商原文或私有任务信息。

2026-10-20 C2 首页视觉优化映射 AC-37/40/48：按用户选定的 `docs/design/joi-home-c-compact.html` 落地紧凑单栏目标流；任务保留底色，项间距 8px、纵向内边距 12px，标题与元信息分级，结果仅保留两行常规字重摘要与全文入口。圆形使用项目名前四个字母或前两个汉字的缩写，混合名称优先取汉字，忽略空格标点，缺少项目名时回退工作台名；首页投影直接携带可选 projectLabel，不逐卡请求详情。悬停或键盘聚焦时仅标题变为森林绿，开启区域保持透明并保留焦点轮廓。任务与结果二级页标题统一19px/600/1.5、最多两行，结果正文14px/1.7；操作区禁收缩、按钮文字不换行，600px以下另起操作行。唯一输入器最大 680px、底部留 16px，空闲收起，聚焦/草稿/附件/显式工作台选择时展开；Enter 保留换行，Ctrl/Command+Enter 在非输入法组合期间提交。列表末项、长计数与菜单必须可达，正文全文、状态、分发、归档、澄清和失败重试契约不变。覆盖 `joi-home-c2.test.tsx` 与 `home-c2.spec.ts`；测试只使用合成投影与隔离 userData。

2026-10-19 取消收尾与首页遗留队列映射 AC-14/37/48/64：取消或移除目标后，派生恢复 Turn 的迟到失败收尾不得重新排队；首页直接读取原目标撤销事实，即使目标卡已移除，也不能把旧 PENDING 恢复输入或 Turn 显示为排队。历史只读过滤、不批量删除或重放，真正的新输入、正常失败重试和隐藏但未取消的运行 Turn 保持原契约。依据真实运行只读状态建立取消→失败收尾→移除的临时库回归，覆盖 `sqlite-joi-inbox-turn-failure.test.ts` 和 `sqlite-workbench-agent-feed.test.ts`。

取消后继续沿用 AC-14/37/48。取消目标时，将待处理、已路由和等待澄清的派生输入一并撤销。显式继续须等待原目标及派生轮次退出活跃状态，然后在同一事务内撤销该目标遗留的派生输入、打开旧澄清或恢复评审门禁并重新排队原目标。可沿用原目标或附加新要求，已完成的 Work 保留。临时库回归验证调度器只领取重新排队的原目标，且派生输入无法单独重试。见 `sqlite-joi-inbox-retry.test.ts`。

启动恢复沿用 AC-10/14/48/53/62/67。桌面单实例拿到 SQLite 写入所有权后，在首次 outbox 派发和 Actor 调度前核对已有运行轮次。当前轮次有持久结项回执则补齐终态；无派发、无副作用的轮次重新排队，既有失败预算和冷却保持有效。已提交派发的轮次由现有 Work 和结果继续推进，未知副作用保留为中断，取消与等待用户输入继续有效。旧搭档派发领取可立即释放，已持久启动的领取只补确认并由原执行 ID 对账。恢复可重复运行，进程运行期间仍保留超时扫描。临时库回归见 `joi-inbox-durability.test.ts` 与 `agent-dispatch-crash.test.ts`。

2026-10-19 首页状态增量映射 AC-37/48/64：侧栏正常轮询不常驻连接提示，异常仍显示安全错误和重连入口，退出登录保留。首页排队使用本地化文案，执行行直接显示具体阶段、计数和已用时间；终态目标的遗留 PENDING 输入不能生成排队行，真实新输入与继续请求仍保留排队反馈。投影只读，不改写历史、不取消或重放任务。覆盖 `renderer-shell.test.tsx`、`joi-home-single-entry.test.tsx` 和 `sqlite-workbench-agent-feed.test.ts`。

2026-10-19 复杂任务上下文优化映射 AC-43/48/53/67（[ADR 0031](adr/0031-complex-task-context.md)）：必要要求、权限与验收不裁剪；按显式引用与依赖关系选择去重证据，24K 默认、40K/60K 候选，全部结果与历史结论可按目标分页读取。综合持久消息仅含指令与双版本，当前背景带上轮结论和变化结果，新双版本独立会话、同版本恢复稳定；保留活动 Work、取消、文字结项、失败恢复及双版本提交门禁。Claude/Codex 只读输入不计交付物，无读取能力和 A2A 使用自包含内联回退并计数。主 joi/Pi 历史按 128K/64K 软预算摘要，失败保留旧检查点和回读入口。诊断精确放行指定事件数值字段，继续拒绝正文、凭据和路径；验证采用 163 结果、7 轮综合、全引擎请求捕获与全部固定门禁，不操作真实正在执行的任务。

2026-10-19 AC-37/AC-44/AC-48 交互增量（2026-11-17 标题提示调整）：设计师先审计并定义标题浮层与地图渐进披露。标题全文提示在悬停、点击及键盘聚焦时统一锚定标题左下角，不随鼠标移动；右键菜单固定触发坐标，边缘避让且框内滚动不关闭；外部滚动/缩放关闭，复制失败保留全文。路线图默认紧凑概览，展开后才显示有界完整详情；真实总数与已加载数区分，最新层优先，路径说明就近显示，分页/失败重试放在详情层，收起重开保留交互与滚动状态。167 路径长数据和 480/768/桌面窗口由 `goal-detail-ux.test.tsx` 与 Electron 实际布局覆盖；设计依据为 `docs/design/goal-detail-ux-review.md`。

2026-10-19 目标详情增量映射 AC-37/AC-44/AC-48：标题悬停、键盘聚焦及点击展示首条目标的完整安全文本，右键或键盘菜单复制同一内容并反馈失败；超过 120 字符的末尾要求必须可读可复制。详情提供完整分层 Wayfinder 路线图，按稳定 ID 保留同名路径，分别展示路径状态与 Work 状态，能够查看决策与雾区晋升关系；超过五条路径及多层历史必须分页可达。首页只保留轻量摘要，按目标详情在只读 Worker 中以 WAL 快照读取，所有关联查询限定同一目标。轮询保留当前选中、展开及最后成功数据，异步迟到响应不得覆盖另一目标。覆盖 `joi-goal-detail.test.ts`、`joi-goal-detail-http.test.ts`、`goal-detail-presentation.test.tsx`、`goal-detail-loading.test.tsx`、`runtime-workers.test.ts` 和 Electron 真实窗口验证。

2026-10-15 全客户端国际化映射 AC-I18N-01 至 AC-I18N-06，见 [ADR 0030](adr/0030-interface-internationalization.md) 与[国际化验收](20-internationalization.md)：中英语言资源统一维护并生成 React/Electron 与 Flutter 适配，默认跟随系统、中文匹配简体中文、其他语言回退英文；各端独立持久化并即时切换。切换不刷新页面、不丢失草稿或连接、不改变任务内容或触发 LAN/任务副作用。语言维护工具须检查覆盖率、ICU 参数、代码引用及生成资源一致性；发布前执行固定质量门禁、Flutter 检查和双语视觉复核。

2026-10-13 周期卡顿修复映射 AC-PERF-01（[ADR 0029](adr/0029-desktop-runtime-workers.md)）：完成/销毁的历史 Agent 会话仍可查看，但不保留空调度 Actor；存活实例、待派发/恢复及内存执行收尾继续调度。33 个目标、820 条输入、4,363 个回合和 812 个会话规模下，首页最新回合与 Agent 计数按目标索引查找，不能逐卡扫描全部回合/会话。SQLite 写入与唯一根循环在运行时 Worker；首页投影在独立只读 Worker 的 WAL 快照中读取。窗口主线程保持响应，Work/outbox 和版本/幂等检查维持原子性；线程崩溃拒绝等待者，正常退出等待在途遍历并关闭数据库。所有测试使用隔离存储与凭据替身。

2026-11-19 大型目标读取映射 AC-PERF-01、AC-37/44/48。目标 Agent 查询与会话读取仅覆盖最近活动的 100 个搭档。工作台 Agent 列表通过稳定游标分页，单页最多 100 条，旧数字游标继续可读。客户端串行轮询当前页，页面隐藏暂停，失败保留最后成功页并退避。只读 Worker 合并相同在途列表，旧待回答记录在写连接启动恢复中导入。目标详情轻量轮询摘要，明细按需分页，同一版本的已加载页面一起更新。以 1,001 个目标 Agent 和路径及 50,000 个较新的无关历史 Agent 为样本，在持续写入和双客户端下验证 100 个目标 Agent 的查询边界及桌面路线图可见路径的完整分页。Agent 首页 HTTP P95 不超过 500ms，健康接口 HTTP P95 不超过 100ms。另验收早期库迁移及混合版本页面拒绝。覆盖 `runtime-workers.test.ts`、`sqlite-workbench-agent-feed.test.ts`、`goal-detail-loading.test.tsx` 和 `joi-home-single-entry.test.tsx`。

深层路线图续聊（AC-44、AC-66、AC-PERF-01）。可从存量第 32 层续接第 33 层及后续路径。派工时可为每项 Work 指定层号，分批建图沿用已保存的分层。整批省略层号时按规划回合归层；旧层开放时独立工作也可进入新层。雾区晋升默认沿用最新开放层，已结清时进入下一层。规划工具返回最新层号和开放状态，每页最多 8 条，仍可按层读取历史。桌面的路径统计、分页和路径链接限于最近 100 个有路径的层，退出范围的层永久隐藏，保留其底层证据。折叠层只挂载标题。自动补充评审按轮扣减续跑额度，迁移保留存量目标的额度状态，用户主动续聊沿用现有执行门禁。验收见[目标续聊与深层路线图](design/goal-route-depth-spec.md)。

大型目标的稳态性能测试使用独立限时夹具准备 1,001 个同目标 Agent 和 50,000 个更新的历史 Agent。预热并发请求后，在持续写入期间采集 40 组并发读请求并计算 P95，健康探针复用独立的 HTTP 连接。HTTP 并发与分页用例的总预算为 30 秒，单次请求限时 5 秒。Vitest 在常规测试文件完成后单独执行 `runtime-workers.test.ts`，避免无关测试的 CPU 和磁盘负载干扰应用并发性能测量；全部性能断言和全局覆盖率门槛保持不变。

2026-10-13 按需写入调度增量（ADR 0028）映射 AC-14/33/46/53/54/62/67。新原生 SDK 任务的初始准入遵循 [NSDK-01–05](native-sdk-initial-access-spec.md)：已获授权的 WRITE 在启动前取得排他租约，显式 READ 仍为硬上限，历史暂停检查点继续沿用原协议。下述读阶段升级条目适用于持久历史续接：

- AC-WR-01：目录按已绑定的实际物理路径协调，父子路径相互排他，互不重叠的现有目录可并行。重叠范围内读写请求按登记顺序准入，连续读请求成批放行，后到写者不越过已等待的读者。Pi、Codex、Claude 在启动前按 Work 上限和固定能力申请租约；既有只读阶段暂停的原生会话按原协议恢复。暂停、容量等待和终态任务退出有效队列，恢复后重新登记。租约释放或队首退出同事务唤醒相关持久派发。
- AC-WR-02：多读者升级先保存检查点再释放 READ；暂停释放执行容量，SUSPENDED 实例保留归属并计入常驻配额，不接受其他 Work。
- AC-WR-03：Pi 批量工具和 Claude PreToolUse 在执行前拦截写、编辑、Shell，未知及未验证间接入口拒绝；显式只读和引擎只读上限不得自动升级。
- AC-WR-04：Codex 使用真实 read-only sandbox、结构化两阶段协议、同线程恢复；协议最多纠正一次，不兼容 CLI 安全失败；原生隔离验收必须独立于 SDK mock 报告。
- AC-WR-05：同 run/attempt/instance 通过代次幂等 continuation 恢复；暂停不验收、不完成、不计等待超时。取消、重启、重复事件和旧回调安全收敛，缺检查点失败，可能写入的崩溃不重放。
- AC-WR-06：附件与辅助文件不写共享工作区；WRITE 后重建基线且锁释放前收集与验收；纯分析不认领共享差异。DTO 只暴露阶段、等待原因和执行/等待数，私有检查点及协议不进入日志或公开结果。已启动旧策略及 A2A 保持兼容。
- AC-WR-07：新本地 Work 声明 SHELL/FILE_WRITE 执行需求；派发前校验权限和固定搭档能力，冲突不得部分提交。READ 上限的 Pi/Claude 工具及提示词不暴露写/编辑/普通 Shell；已授权 WRITE 的新任务直接申请 WRITE，旧原生暂停执行保留自动 READ→WRITE 续接。恢复/更新不得静默提升原 READ，失败缺口使用有界、事务幂等的补充 Work，保留验收和已有副作用证据。旧 brief 缺声明视为未知，不批量迁移或重放。
- AC-WR-08：检查优先使用专用读取工具；Pi 的 git_read 仅提供本地 status/diff/log/show，以固定参数禁用可选索引写入、外部 diff/textconv、fsmonitor 与按需抓取，不使用 Shell、不申请 WRITE；普通 Shell、构建、测试及文件交付仍按需申请排他租约。主调度的分页和完整 Work 列表均提供安全的 executionPhase/waitReason；资源等待保留原任务并自动恢复，不因其他 Work 失败而取消或重派。对资源等待的 work_cancel 缺少明确取消意图时返回 WAITING/automaticResume，显式用户取消、需求变更或任务取代仍可取消。目标内搭档卡片以 Work 的 CANCELED 事实覆盖兼容 run 的 FAILED 标记。临时 SQLite 回归覆盖等待投影、原身份恢复运行及完成、取消与旧回调；Git 回归覆盖只读上限和外部命令不执行。
- AC-WR-09：同一所有者重复读准入复用代次，NONE 不创建目录租约。取消后等待引擎确认停止；产物和目录验收及不可变结果提交完成后释放租约，展示和通知失败不延长占用。释放和迟到收尾核对租约代次，旧执行不得删除新代次租约或新接续的执行状态。迁移保留既有写者的身份与顺序。

2026-09-17 AC-57 增量：PC/Android 对最终结果提供快照阅读、原始 Markdown 复制、A4 PDF 和 1080px 分段 PNG 导出，默认下载/Joi。PC 使用 desktop-only API、正文摘要校验和持久 outbox；Android 本地离线排版与 MediaStore/SAF 保存。Android 各页右上角统一当前状态 i 诊断入口。规格与真机待验项目见 [全文导出验收](19-result-export-acceptance.md)。

## AC-63 Routine 定时任务

Routine 的周期、RRULE、日期边界、Workbench 可用性、原子 inbox 触发、补偿合并、幂等和安全投影以 `docs/10-requirements-traceability.md` 的 AC-63 为发布门禁；它复用唯一 Joi root scheduler，不引入第二条执行链。

## AC-64 Agent 失败自愈

单 Agent 失败只在目标详情展示；首页只在 Joi 两轮持久恢复均耗尽且目标无法完成时展示目标级失败。`OBSERVED/UNKNOWN` 不重放原 Work，先收集并验证现有产物，缺口通过无历史 DAG 依赖的补充 Work 修复；补充 Work 必须自动继承源 Work 的验收条件和访问模式下限，正文不得替代 HTML/PDF 等文件交付。内置工具可由 Joi 生成不可变 Partner revision 自动开放，但凭据、cookie、私网和 Workbench 外路径仍禁止。恢复可用或在途时首页保持 `EXTENDING`，内部 recovery input 不形成独立目标卡；`BLOCKED` outcome 不进入 Wayfinder review，存量内部派发澄清由专用 recovery input 自动解锁。详见 ADR 0016。

## AC-65 搭档实际权限与模型来源新鲜度

首次连接和「添加网络」共用紧凑的平台选择按钮，最小高度为 44 像素。通用平台排在所有入口之后，桌面端的订阅入口也遵循该顺序（AC-24/AC-55）。

反重力连通验证将 Google 明确返回的地区拒绝映射为 `region_forbidden`。其他 HTTP 403 显示拒绝及原因未知。反重力 Model ID 推荐列表不作为保存门禁：新连接及空白 ID 默认 Gemini 4 Neon，任意非空 ID 可保存，未知模型按原 ID 请求后由提供方真实验证；仅 READY 来源可投入执行。编辑与验证的操作结果持久显示在对应连接卡内，不放在长列表底部。连接卡只展示安全原因，原始服务响应保留在请求处理边界内。

本机回调端口被占用或被系统保留时，反重力仍可发起授权，并接受同次授权的完整回调网址。

反重力授权和续期默认使用内置的获准应用凭据（官方 Antigravity 桌面客户端），普通用户无需配置即可发起登录。可选同时提供 `JOI_ANTIGRAVITY_OAUTH_CLIENT_ID` 与 `JOI_ANTIGRAVITY_OAUTH_CLIENT_SECRET` 覆盖内置值（两者需同时提供）；`JOI_ANTIGRAVITY_USER_AGENT` 可在上游要求更新 CLI 版本标识时覆盖 User-Agent，非法值静默回落默认指纹。

2026-11-23 反重力订阅模型网络（AC-24/AC-55/AC-65）：桌面端从「模型网络 → 添加网络 → 反重力订阅」发起 Google PKCE 浏览器授权，支持本机回调与同次授权的完整回调网址粘贴。接入参考 [pi-antigravity 0.15.0](https://pi.dev/packages/pi-antigravity)，使用其八个保守模型及路由：Gemini 3.8/3.7/3.6/3.5 Flash、Gemini 3.1 Pro、Claude Sonnet/Opus 4.6、GPT-OSS 120B；默认 Gemini 3.8 Flash，默认思考深度 `low`，实际权益以账号请求结果为准。通过现有 Pi Google API 适配消息、流式文本、图片输入与工具调用，传输层封装 Cloud Code Assist 请求并保留工具签名。固定无工具验证与实际推理共享配置和有效输出上限；只有 READY 来源进入 Joi 与 Pi 搭档网络。凭据及项目标识加密保存在宿主，续期按来源加锁，不读写 Pi 或 Antigravity 的账号文件。重新登录保留网络身份及模型配置，删除清理凭据。Google 协议仅用于该来源；迁移 115 保留既有模型源及历史 Turn 引用。传输或服务端失败可在两个固定 Google 端点间切换，复用同次请求标识；授权错误不切换账号。测试使用合成凭据、临时数据库和本机回调，真实账号授权与服务端模型权益单独验收。上游许可保存在 [antigravity-license.txt](antigravity-license.txt)。

2026-11-26 反重力模型推荐与编辑（AC-24/AC-55/AC-65）：根据 [Google 官方模型目录](https://antigravity.google/docs/models) 和 [CLI 模型标识示例](https://antigravity.google/docs/cli/headless/) 更新为 Gemini 4 Neon、Carbon、Hydrogen 的可编辑建议，排除即将退役的型号；新连接和留空默认 Gemini 4 Neon，保留既有选择。Neon 默认几何为 512K 上下文（官方已记录）与 64K 输出（保守推荐值，提供方未公布 Neon 输出硬上限）；显式输出配置优先于推荐值，仍受已观测上限约束，实际支持情况由提供方验证决定。未设置思考深度时默认 `high`（动态预算），未设置压缩阈值时按有效窗口及输出额度在 50% 至 85% 范围内尽量预留输出空间（512K/64K 为 85%，512K/128K 为 75%），保留显式压缩配置；其他模型保持 `low` 思考与 Pi 默认压缩，验证与推理共享有效限制。推荐列表不是白名单。旧型号保留兼容路由（gemini-4-argon 不在推荐列表但保留低/中/高路由），新款使用已记录的思考档位，自定义 ID 不追加后缀；未知几何使用保守默认值或用户配置及已观测上限，提供方实际权限和验证结果仍决定 READY。失败提示在当前卡内保留至后续操作。回归见 `antigravity-source-provider.test.ts`、`pi-source-provider-thinking.test.ts`、`antigravity-subscription.test.ts`、`joi-home-single-entry.test.tsx`。

2026-11-25 反重力授权补强（AC-24/AC-55/AC-65）：反重力登录默认使用内置的获准应用凭据（官方 Antigravity 桌面客户端），普通用户无需配置即可发起授权；`JOI_ANTIGRAVITY_OAUTH_CLIENT_ID` 与 `JOI_ANTIGRAVITY_OAUTH_CLIENT_SECRET` 须同时提供才覆盖内置值，`JOI_ANTIGRAVITY_USER_AGENT` 可在上游要求更新 CLI 版本标识时覆盖 User-Agent，非法值静默回落默认指纹。该内置凭据与参考实现 pi-antigravity 0.15.0 相同，登录在 Google 侧呈现为获准应用的授权，上游凭据可能随版本轮换、需跟随更新；非官方使用仍受 Google 服务条款约束。登录与续期产生脱敏的分阶段诊断（凭据、回调监听、浏览器打开、回调接收、令牌交换、scope 核对、项目发现、账号信息、凭据保存），失败只输出有界原因码，原始服务响应、凭据与路径不进入 DTO 或诊断；`GET /api/v1/model-sources/antigravity-diagnostics` 仅 desktop 会话可读，反重力连接卡「更多操作 → 诊断」展示阶段轨迹、脱敏账号、授予/缺失 scopes 与撤销记录，登录失败时按有界映射补充具体提示。token 响应的 granted scopes 记入凭据并在缺失关键 scope 时告警（不阻塞）；登录成功后调用 Google userinfo 获取账号邮箱，原文仅存于加密凭据，所有出口只显示脱敏形式，userinfo 失败不影响登录；重新登录覆盖或删除网络时尽力调用 Google revoke 撤销旧 refresh token，失败不阻塞并保留最近撤销记录。旧凭据（无新字段）继续兼容，重新登录后自动补齐；Codex 登录路径与 DTO 保持不变。测试使用合成凭据、临时数据库和本机回调，覆盖 `antigravity-oauth-client.test.ts`、`subscription-login-diagnostics.test.ts`、`antigravity-revocation.test.ts`、`antigravity-subscription.test.ts`、`codex-login-service.test.ts`、`model-source-http-api.test.ts`、`antigravity-subscription-form.test.tsx` 与 `codex-subscription-form.test.tsx`。

2026-11-20 Codex 订阅模型网络（AC-24/AC-55/AC-65）：桌面端从「模型网络 → 添加网络 → Codex 订阅」发起 ChatGPT 浏览器授权或设备码登录。浏览器无法回到本机时，可提交同次授权的完整 localhost 回调网址。授权成功后走现有固定无工具验证，只有 READY 来源可用于 Joi 对话和 Pi 搭档。推理使用 Pi 的 `openai-codex-responses` 流式传输，模型目录取自锁定版本的 Pi SDK，初始模型为 `gpt-6.1-sol`。未显式配置思考深度时，验证和实际调用均使用 `high`。实际模型权益以账号请求结果为准。Joi SDK 0.2.0 的 Codex 模型目录包含 GPT-6.2 Sol 和 Astra。Codex 请求传递输出上限，配置值同时受目录中的模型上限和已观测的服务端限制约束。加密凭据留在桌面宿主，自动续期与来源凭据隔离。设置页显示脱敏账号、可识别的套餐和授权有效期。重新登录保留网络身份和模型配置，删除网络清除有效凭据。接口测试覆盖桌面会话、CSRF 和回调校验，集成测试走真实 Pi OAuth 和 Responses 代码路径，以合成凭据验证保存、续期、流式回复和工具调用。

2026-11-21 模型网络设置（AC-24/AC-55/AC-65）：保存修改后发起一次现有固定无工具验证，并显示验证中或最终状态。验证未通过时保留修改，显示重试入口及受影响的绑定搭档。上移、下移和验证直接显示在卡片上。已停用时，「启用」替代「验证」并通过同一探测恢复连接。编辑、重新登录、停用和删除位于更多操作菜单。 模型网络分组展示：已启用的网络在上，已停用的在下；启停后自动分组，组内上下移保留其他组的原始优先级位置。

2026-11-21 Pi 搭档模型网络（AC-55）。「高级」页在「搭档引擎」旁选择「大模型网络」，默认跟随全局首选。新运行、卡片状态和「测试模型」都使用网络的当前模型。编辑已有搭档时，保存会清除历史模型名覆盖。新建搭档只保存网络绑定，原生 CLI 搭档继续使用各自的配置和可用性检测。

2026-11-14 模型高级设置增量（AC-24/AC-55/AC-65）：新建模型连接默认选中上下文 1M（1,000,000 tokens）和最大输出 128K（131,072 tokens）；上下文增加 2M、3M，输出增加 256K、300K、512K，输出 K 沿用 1,024 tokens。新建和编辑共用档位，原有较小档位与“留空使用推荐值”保留；编辑须保留已存的推荐值或非标准自定义值，不因打开表单自动覆盖。来源作用域的供应商实际限制继续生效。`joi-home-single-entry.test.tsx` 与 `model-source-advanced-limits.spec.ts` 验证默认选择、档位提交及已有配置保留。

2026-10-27 局域网自定义模型源增量（AC-24/AC-55/AC-65）：用户明确填写的 RFC1918 IPv4 允许 HTTP/HTTPS，并可保存后进行固定无工具验证；`local` 仍只表示 localhost/127.0.0.1，局域网不能省略 API Key。DNS 私网解析/重绑定、link-local/metadata、其他回环别名、URL 内嵌凭据与跨来源重定向继续拒绝；不扩大内置网页工具的网络访问范围。配置拒绝、缺 Key 与跨来源重定向均显示明确的中英安全提示。`model-source-network-policy.test.ts`、`model-source-service.test.ts` 和 `i18n.test.tsx` 覆盖准入、禁区、保存/验证、凭据边界与错误投影；测试使用合成凭据与端口替身。

自定义 Anthropic-compatible 来源的固定无工具验证若以 API Key 鉴权收到明确 401，允许在同一端点、同一凭据快照和原总截止时间内尝试一次 Bearer / Auth Token 鉴权。只有完成有效非空白正文探测才保存 `bearer`；备用方式失败、超时或仅 HTTP 成功但无有效正文时保留原方式与原失败事实。403、400、404、429、5xx、缺失凭据、其他协议和厂商预设不触发此识别。已识别 Bearer 的来源直接使用该方式，不反向重试；验证、全局 Joi 与 Pi 搭档共用 provider 输入，每次仅发送一种鉴权头。识别结果作为健康事实与来源/模型/凭据版本及状态原子比对保存，迟到结果不得覆盖编辑、停用或删除；重启后继续使用，替换凭据或端点时清除，普通名称/模型编辑保留。DTO/设置只显示鉴权方式，不显示令牌。自动识别不得重放业务请求或工具副作用，运行中鉴权失败继续通过已有固定无工具诊断收敛。

2026-10-27 HTTP 兼容增量（AC-24/AC-55/AC-65）：自定义来源的显式 RFC1918 IPv4 与 127.0.0.1 端点使用来源作用域的 HTTP 传输，以 `Authorization` 和按实际请求字节计算的 `Content-Length` 字段发送请求；验证、全局 Joi 与 Pi 搭档共用，覆盖两种现有协议，不替换全局 fetch。保持流式正文、取消、TLS 校验与同来源重定向边界，跨来源不得携带凭据。Bearer 备用探测失败时保留原鉴权方式和原失败事实，并在原始错误前附加安全枚举 `bearer_probe_failed:<reasonCode>`，不拼接备用错误正文、密钥或路径。本地 HTTP 替身经真实 Pi SDK 验证连接与业务调用，测试只用合成凭据。

2026-09-20 验证兼容性增量、2026-11-16 输出配置约束（AC-55/AC-65）：DeepSeek 官方 Responses 端点的固定无工具探测在配置关闭思考时显式关闭供应商默认思考。探测及有限重试均使用模型源配置解析后的有效最大输出值。存在有效非空白正文即判定 READY，达到输出上限不单独构成失败；超时、取消或供应商错误仍优先判失败。无有效正文且达到输出上限或仅有思考时，允许重试同一固定无工具请求一次，不携带上一轮回复；两次共用原 15 秒总超时（强制思考套餐 30 秒），不改变思考配置或业务推理。无思考的正常空回复不重试。最终仍无正文时返回 `empty_response` / `response_truncated`，UI 不得误报网络不可达，提示不得包含响应正文或思考内容。模拟 transport 经真实 Pi SDK 覆盖配置输出值、官方端点、相似域名隔离、有正文截断成功、有限重试、强制思考套餐与共用超时。

新建 Pi Core、Claude Code 和新安装场景搭档默认开启各自全部可用工具；`CUSTOM` 必须能表示包括空集在内的真实工具集合，旧 revision 继续按空列表为全开、非空为自定义解释且不得原地改写。Claude 必须同时用 SDK `tools` 限制可见工具、用 `allowedTools` 免交互授权；Codex 新建默认 `workspace-write`、网络开启、实时搜索、`approvalPolicy=never`，但不得开放 `danger-full-access`。三种本机引擎每次运行都注入不可被用户提示词或 Skill 覆盖的实际权限段。

Pi READY 来源只有最近五分钟内按 source/model/credential revision 完成无工具验证才可直接派发；过期验证按 revision 合并探测。未固定搭档可跳过探测失败来源，固定来源必须停止并返回安全配置原因。运行中 401/403 先把来源移出派发集合，再做一次无工具诊断；403 只持久化 `auth_forbidden`、`model_access_forbidden`、`region_forbidden`、`request_policy_forbidden` 或 `http_403`。终态 FAILED/UNKNOWN 即使已有 engine conversation 也必须追加独立安全 ERROR；`OBSERVED/UNKNOWN` 继续遵守 AC-64 的产物验收与补充 Work 门禁。

## AC-66 结果缺口自动续跑与用户兜底

目标复核清图沿用 AC-44/48 的用户门禁：即使复核已启动，写入时若目标正在等待用户回答（`WAITING_INPUT`）或恢复审阅（`REVIEWING`），`MAP_CLEARED` 也不得清图或消费问题版本；无门禁或门禁为 `OPEN` 时保留既有结项条件。

综合证据不足但下一证据层明确、无需用户判断、凭据或扩权时，Joi 必须提交 `RESULT_CONTINUE`。每个 Wayfinder 目标默认持久授权两轮未证明进展的自动续跑；当前综合必须以新入集的权威 PASSED 结果、核验 claim、有效需求范围及持久读取回执证明实际进展，正常推进不消费续跑额度，并恢复至少两轮无进展补充空间；历史消耗、实际 Work 失败恢复及定时授权计数不重置。重启和重复 tick 不得重复消费，同 revision 的重复复核不得复用进展凭证。定时任务成功重新打开已收官目标时，为新执行授权最多两轮，不继承未消费的人工授权，每个目标的定时补充授权在一个 24 小时窗口内最多增加 24 轮。定时执行记录在目标收官前保持活动，规划回合完成不等于整轮完成。同一执行和需求版本内，补充评审后若稳定需求身份对应的缺口相同且没有相关的新核验证据，应提前暂停并保留一张待确认卡；无关联需求的缺口仍比较描述，兼容回退状态不视为新证据。辅助验证可标记为 advisory，但不得替代必需证据、解决真实冲突或单独触发续跑。显式仅限本轮的需求在下次定时成功认领时以新需求版本失效，存量和未声明期限的需求保持有效。定时综合以本次执行范围判定缺口，历史缺口仍影响当次要求时才驱动续跑。详见 ADR 0017；定向回归：`semantic-synthesis-state.test.ts`。

续跑确认须说明自动额度用尽或补充仍缺新证据，旁边展示已有安全结果正文并标为“当前结果与待补充内容”。说明缺失时如实提示。`RESULT_CONTINUE` 的综合要先说明已确认内容、具体未解决事项、对原目标的影响及下一步尝试，再呈现详细结果。桌面原目标卡提供输入框和三个操作。「继续完善」最多再授权两轮并进入原评审路径。「补充要求并继续」同时保存用户需求，经版本化门禁进入重新规划，复用已有成果。「保留当前结果」原子清图并形成 `COMPLETED_WITH_GAPS`，保留缺口摘要。阶段性结果仍保留当前结果标记。

**AC-GOAL-CONT-30**: Ordinary continuation confirmation exposes a host deadline 30 minutes after the persisted action is created. Desktop and mobile display a live countdown; the host applies the same versioned CONTINUE transaction when due, including after restart and with no client connected. A manual decision wins if committed first; canceled, explicitly paused, stale or exhausted-recovery gates do not auto-continue. Automatic grants preserve actual recovery counts. A same-revision grant gives a fresh review identity, not a replay of Work. Prefer the recommended safe plan, keep independent branches moving, and persist deferred material gaps in roadmap and synthesis records, a visible gap-document section, and an authorized workspace Markdown document when applicable. Hand off unresolved gaps at partial completion or supplement-needed settlement; never downgrade missing mandatory evidence to advisory. Explicitly optional and out-of-acceptance findings do not authorize structured continuation or reset a repeated mandatory gap. A recurring goal does not reactivate a prior occurrence's explicitly limited correction when the trusted input is extracted late; source-confirmed repairs of old misclassified scope preserve prior snapshots (ADR 0027).

原生手机首页和详情复用同一续跑确认区。主机声明 `goal.continuation.instructions.v1` 时，手机允许补充要求，并以原始 `questionId`、`questionVersion` 和 `CONTINUE` 动作提交；旧主机继续提供「继续完善」和「保留当前结果」。当前结果使用有界预览并提供全文阅读、复制与导出。Flutter 回归覆盖窄屏、旧主机、提交失败后保留草稿及重试，宿主回归覆盖能力声明和加密命令转发。

## AC-67 编排确定性与运行时死线

2026-11-02 JOI 回合稳定性（AC-10/26/46/48/53/64/67）：零工具回合在结束前发现需求未处理或模型工具能力未证明时，分别给一次明确的同轮纠正；工具能力纠正耗尽且没有外部副作用时可按既有来源顺序回退，单目标失败不把可用模型全局隔离。不存在的证据引用只在可信派发提交前给一次读取权威索引并复制真实 resultId 的纠正，不静默删除引用、不放宽目标/工作台隔离。内部地图写入后仍未提交工作、且已无活动回合/Work、待综合结果、派生输入或用户门禁的失败目标必须持久化安全停止原因并保留原目标继续入口；后台以同样门禁收口历史遗漏，不重放内部写入、已完成 Work 或未知外部动作。输入的连续失败次数、退避时间、恢复代次与会话代次跨重启保存；失败幂等计数，显式继续重置预算并隔离旧回合迟到收尾。进展窗口不把没有实际恢复任务的失败回合显示为等待自动恢复。回归见 `joi-orchestration-stability.test.ts`、`joi-task-retry-state.test.ts` 与 `joi-turn-prerequisite-repair.test.ts`。

2026-11-02 评审收敛与 JOI 进展增量（AC-44/48/53/67）：评审的有界成果索引必须优先包含最新证据，不能在多成果目标中始终重复读取最早一页。已结束但没有安排后续工作的 CONTINUE 评审必须进入既有有界恢复或版本化暂停流程；未知或外部副作用不能自动重放，已完成 Work 不重跑。目标路线图在折叠状态提供“查看 JOI 工作进展”二级窗口，按原目标读取当前阶段、排队/执行/等待/恢复等实际状态、最近更新时间、回合/评审计数及最多十二条近期回合事实；已结束评审不能显示为正在执行。进展随详情轮询刷新，刷新失败保留上一成功画面并允许重试；关闭窗口返回原地图且保留阅读状态。新增投影不读取或公开私有推理正文、工具参数/结果、凭据、persona、memory 或其他目标的活动。

Work 依赖必须在派发时门控并在前置失败后级联取消；策略拒绝不得留下永远无法认领的 `PLANNED` Work。工作区租约竞争是正常的调度排队：等待 Work 必须保留在 outbox、短周期自动复检，并在当前持有者释放租约后自动派发，不得计入通用准备失败上限或被终结为失败。活跃租约持续心跳，租约丢失时中止；本机运行由引擎死线和组件看门狗共同收敛。每个 Work 必须具有且消费机械验收项，已产生副作用的 Turn 不得被输入恢复重复派发。

2026-11-17 AC-67 搭档执行顺序：Joi 可在同一次 `work_dispatch` 中安排改动与后续审查，通过 `dependencies: [{ dependsOnKey: "implement", workKey: "review" }]` 声明先后关系；两个端点均引用本次 Work 的准确 key。独立 Work 可并行，审查必须等待全部前置改动成功完成后才可认领，前置失败或取消沿用级联取消；例外是恢复阶段且副作用未确定的中断前置：其未启动后继保留排队，由已验证补做（当前、非迟到、`COMPLETED` 且验证 `PASSED`）改挂依赖后放行，无已验证补做的新依赖在提交时被拒绝，补做额度耗尽时这些后继以 `dependency_interrupted_unrecoverable` 取消。数组顺序和正文中的“等待改动完成”不能替代依赖。工具完整传递依赖交由应用层校验，不静默丢弃无效边；未知 key、重复 key 或依赖环在提交前允许一次保留顺序约束的纠正，再失败则终止，不转为搭档选择或要求用户修复内部参数。已完成历史 Work 通过权威证据供新审查使用，不作为新计划的依赖 key。回归见 `joi-reasoning-tools.test.ts`、`joi-system-prompt.test.ts`、`work-orchestration-service.test.ts`、`work-dag-concurrency-policy.test.ts` 和 `sqlite-work-dependency-gate.test.ts`。

## 0. JOI-01 实施路线

2026-10-10 的受限策略进化产品化增量继续以 ADR 0020 的 AC-EVO-01..06 为门禁，并增加：默认关闭、策略失败归因、共享证据生成全局基线且本地证据才生成工作台覆盖、合成评测后的生产灰度、模型版本变化显式重新验证、封存基线缓存与可证伪早停、Token 成本门禁、完整批次审计及全局总览。真实模型运行效果不能由模型替身测试替代；预算为“关”不发起真实模型实验，合成评测通过也不得直接成为 ACTIVE。

JOI-01 是当前目标架构任务，按 W0-W7 串行收敛：W0 文档/ADR；W1 Pi 与 provider contract；W2 Model Source/工作台/Partner 领域及迁移；W3 首次连接、inbox 与最小首页闭环；W4 Work DAG/并发/outbox；W5 Local Pi/A2A 搭档；W6 唯一首页与次级管理 UI；W7 兼容切换、安全与发布验证。

纵向里程碑为 M1=W0-W3、M2=W4-W5、M3=W6-W7。底层组件完成不能替代“首页输入 -> 工作台归属 -> Pi -> 派发/结果”的可演示闭环。全部 AC 的唯一追踪矩阵位于 `docs/10-requirements-traceability.md`。

旧 M0-M7 记录保留为现有 Life/Wake 运行时的已验证基线和可复用能力，不代表 JOI-01 已完成。

2026-08-03 的信息架构增量以 AC-37/AC-40 为门禁：首页必须保持单栏可清理，具体执行只能沿“目标工作台卡 → Agent 卡 → 只读展示对话”下钻；原始引擎消息和 A2A payload 不得跨越展示投影边界。

2026-09-10 的工作台移除以 AC-40/WEB-04 为门禁：列表和详情提供“移除工作台”，单次确认明确归档后果，保留历史记录与工作目录；服务端事务拒绝仍拥有未结束 Work 的工作台，失败不产生待确认请求。重复提交复用稳定归档记录；成功退出详情并从列表移除，失败保留界面并允许重试。覆盖 `workbench-context-http.test.ts`、`workbench-change-service.test.ts` 与 renderer 测试。

2026-10-09 的目标卡归档增量以 AC-37 为门禁：卡片操作收进 `⋯` 二级菜单，`归档` 让终态目标离开首页信息流并可逆地回到侧边栏「已归档」；归档不销毁事实、不停用定时续跑，任何把目标重新激活的写入都要在同一次提交里清掉归档标记，否则会出现“后台在跑、首页看不见”的任务。桌面与手机共用同一套可用性判定（`canArchive` 由服务端投影），手机端 `act('archive')` 复用既有 `message.$action` 命令通道。「已归档」页的卡片是紧凑形态：只保留工作台、目标与归档时间，去掉进度条、Work 计数与结果正文预览，完整结果仍在点开卡片后的详情里；桌面与手机同形。覆盖 `sqlite-joi-inbox-archive.test.ts`、`joi-home-single-entry.test.tsx`、`http-route-manifest.test.ts`、`goal-action-menu.spec.ts`（`⋯` 触发器的计算样式与二级菜单不被卡片裁切）与 Flutter `widget_test.dart`。

2026-08-05 的编排收敛增量以 AC-41/AC-43 为门禁：Work 必须强关联原始目标且每个 run 只有一个权威终态；执行 Agent 接收私有完整 brief，可机械验证的任务必须验收后才能完成；同一目标的全部权威结果按 revision 只综合一次，首页仅展示 joi 持久化的目标级完成结论。

2026-08-06 的 harness 增量以 AC-44 为门禁：每个 (goal, revision) 至多一条复盘输入（水位与幂等键双保险，重启回放不重投）；CLEARED 地图的完成反哺恰好一次；`MAP_CLEARED` 只清 ACTIVE 地图且仅复盘 turn 可提交；复盘派发的工作绑回原 goal，结果闭环不断；复盘 turn 可代表 goal 提交 work（goal-binding 校验接受 goal 派生输入），无关 turn 冒充仍被拒。

2026-08-26 的 Wayfinder 状态链修复继续以 AC-44/AC-48 为门禁：当前层 outcome 在 map ACTIVE 时只能投影为 `REVIEWING`，复盘新增 Work 后为 `EXTENDING`，不得短暂标记最终完成；每个 goal-bound Work 由 harness component 以稳定 workId 幂等建立 path，并由 Work 终态闭路；`MAP_CLEARED` 在存储事务内重验复盘 turn、最新综合水位、无活跃/未建图 Work 和无 OPEN path。只有 map CLEARED 后首页才显示最终结果并开放继续/删除。

2026-08-26 的目标 Agent 终态投影以 AC-40/AC-53 为门禁：工作台全局 Agent 页继续用 `IDLE/BUSY` 表示 resident instance availability；从目标详情携带 `goalId` 查询时，卡片必须显示该 session 在该 goal 中的活跃或最新 partner run 状态。已完成 run 必须保持 `COMPLETED`，不能因实例已回到可复用 IDLE 而伪装成尚无执行结果。

目标详情 Agent 卡片（AC-40/53）：副标题显示选中执行已有用量记录中的模型网络名和模型 ID，仅关联同工作台、目标、Work、搭档和执行时段内的普通搭档调用，排除汇总及归属重叠的执行；历史缺失时明确提示未记录，不使用当前模型配置猜测历史模型。长名称换行且可悬停查看；保持原状态、会话范围和分页边界。覆盖 `sqlite-workbench-agent-feed.test.ts`、`joi-home-single-entry.test.tsx`。

2026-08-06 的可靠性修复：失败 turn 收尾必须中止其推理会话（残留流状态不得毒化后续 turn）；同一输入连续即时失败超过上限即停摆，禁止 failTurn→重投 的无限崩溃环；`joi-task-component.test.ts` 锁定停摆上限，`sqlite-work-plan-outbox.test.ts` 锁定 goal-binding 双向语义。2026-08-20 起 migration 040 将该停摆持久化为独立失败事实，不再伪造成用户取消；首页显示安全原因码、自动尝试次数、是否已启动执行和固定处理建议。

2026-08-06 的术语迁移以 AC-45 为门禁：产品文案统一为“工作台”，代码契约统一为 `Workbench/workbenchId/workbench.*`，HTTP 统一为 `/api/v1/workbenches`；migration 038 无损升级 037 的表、列、外键、枚举和待处理 outbox。旧 migration 001–037 只作为升级事实保留旧物理名，不再定义当前产品术语。

2026-08-07 的 UNKNOWN 收敛修复以 AC-41/AC-43 为门禁：只有 `WAITING_INPUT`/`WAITING_AUTH` 可保持 Work `WAITING` 并显示需要用户；不可恢复的 `UNKNOWN` 必须终结为 `FAILED`，继续 result-set 综合且不得制造无操作入口的“需要你”。migration 039 修复 schema 038 的存量错误状态、活跃任务投影与尚未综合的 UNKNOWN result member。

2026-08-19 的搭档失败恢复增量以 AC-35/AC-41/AC-43 为门禁：失败结果只公开 `phase/reasonCode/retryable/sideEffectState`；仅 timeout/connect/429/5xx 且未观察到工具或文件副作用时，Joi 可把 READY model source 固定到新的 immutable Partner revision，并以同一 Work、全新 action/dispatch attempt 重派。鉴权、余额、配置、Skill、安全拒绝及副作用 `OBSERVED/UNKNOWN` 禁止盲目重放；恢复后旧 result revision 不得提前写入目标完成 outcome。

2026-12-02 搭档流中断恢复映射 AC-35/41/43、PI-SESSION-09/10/11：正式 Pi Partner Work 的 provider 瞬时故障重试关闭，未完成工具轮次时仍由 Joi 负责恢复；已完成工具轮次且产生规范工具结果后，同一运行中的 Pi 会话仅允许一次瞬时模型续接重试，保留工具结果、不重放 Work，耗尽后沿用原有副作用与终态约束。普通对话与主 Joi 推理维持既有设置。Anthropic SSE `UPSTREAM_STREAM_INTERRUPTED` 以固定原因 `upstream_stream_interrupted` 结算，只有 `NONE` 才允许 Joi 重派；未知错误码不自动授权重派。重派事务校验最新权威失败与两轮持久预算，拒绝同一 Turn 重复派发及未知或已观察副作用。回归覆盖 `local-pi-partner-runtime.test.ts`、`model-source-http-compatibility.test.ts`、`partner-run-failure.test.ts` 和 `goal-requirements-delivery.test.ts`，使用合成 SSE 和临时 SQLite，不重放历史真实任务。

2026-12-02 AC-53 / PI-SESSION-16：回答等待中的 Pi Work 时优先复用对应 IDLE 实例；原实例失效时通过同一 Work 的私有问题检查点和已确认回答启动 EPHEMERAL continuation，不要求新的常驻实例名额。保持稳定回答 action、原权限和 Work 身份，正常派发容量与工作区租约仍约束实际执行；其他引擎的恢复保持原契约。回归见 `work-orchestration-service.test.ts`、`pi-session-ownership.test.ts`。

2026-09-03 的搭档权限与 403 自愈增量以 AC-65 为门禁：新建本机搭档默认全开，显式 `CUSTOM` 才按实际列表收窄且可关闭全部工具；运行提示必须与最终 SDK/工具参数一致。Pi 来源增加五分钟 freshness gate 与 revision 级并发合并，运行时 401/403 立即摘除并无工具复诊；403 原文只在内存分类，不进入 revision、结果或诊断。已有 engine conversation 不得覆盖终态错误事实。

2026-08-20 的 Pi Skill 派发修复以 AC-14/AC-33 为门禁：Skill catalog、frontmatter、递归发现和 prompt catalog 必须复用锁定版本的 Pi SDK；只向 Pi 暴露被选中 Skill 的 `name/description/location`，正文由 Agent 通过 `read` 按需加载。显式 Skill 路径加载必须关闭默认 package/project discovery；`read` 只能访问工作台与被选中 Skill 根目录。旧引用、同名碰撞、加载失败或收窄工具列表遗漏 `read` 必须在模型/工具启动前收敛为 `CONFIGURATION/NONE`，并向用户说明可安全修正后重试。搭档保存和搭档设置列表同时复用 exact Skill validator；历史脏 revision 以脱敏 `ACTION_REQUIRED` 配置状态展示，编辑器在移除失效引用或启用 `read` 前禁止提交，避免用户到派发时才发现。bash 只继承精确非敏感运行基线；脚本型 Skill 的其他环境变量保持默认拒绝，必须由当前精确选中的 Skill 通过 `metadata.joi_required_env` 声明、由 `JOI_PARTNER_ENV_PASSTHROUGH` 按变量名授权且已被 Joi 进程继承，三项同时满足才可注入，不能泄露给其他 bash Partner。非法声明必须在启动前失败；命中缺失凭据错误必须收敛为 `WAITING_INPUT`，显示变量名、授权与完整重启动作，不得交由模型以 `BLOCKED` 文本伪装成完成。
2026-08-21 的 Pi core 网页研究增量以 AC-49 为门禁：默认工具目录直接提供受控 `web_search`、`fetch_content`、`get_search_content`，无需切换 engine；适配器仅访问公开 HTTP(S)，在 DNS/重定向阶段拒绝 loopback/私网/链路本地和凭据 URL，并限制超时、响应大小、搜索结果和 runtime 内存缓存。HTML 先做可读性抽取，GitHub 仓库根 URL 优先读取公开 README，不执行 clone、cookie 注入或外部文件写入；第三方 Pi package 不被动态加载。

2026-08-18 的命名与环境收敛以 AC-46 为门禁：工作台命名聚焦长期工作聚类和运行环境，Agent 命名聚焦可复用能力聚类；前端调试/分析工作创建的受管目录固定为 `aimanadebug`，角色型 `资深程序员搭档` 归类为 `编码工坊`，创建与重建必须使用同一规则。

2026-08-18 的首页首问投影收敛以 AC-47 为门禁：输入持久化为 `PENDING` 后，在 Workbench 尚未绑定前也必须以 `ARRANGING`/“等待归属”目标卡进入 home-feed；绑定后沿同一 `inputId` 升级，未归属 `CLARIFICATION_REQUIRED` 只进入“需要你”列表，不能重复显示。

2026-08-18 的首页进度可见性收敛以 AC-48/AC-64 为门禁：`progressing` 必须同时显示由持久化事实推导的阶段、Agent 数、Work 完成/总数和已用时间；单 Agent 失败计数只在目标详情展示，首页只展示目标级不可恢复失败。其余只展示安全枚举和计数，不展示 ETA、原始执行消息、模型标识、路径或错误正文；继续使用 HTTP home-feed 轮询与本地操作后的即时刷新，不新增 SSE/WebSocket。终态目标提交“继续”后必须先即时显示 `正在提交继续请求`，服务端确认后再进入 `queued`/`正在安排`；接口失败时撤销提交态并保留可重试错误，提交往返本身不得形成静默 gap。

2026-08-24 的直接回答结果收敛以 AC-50 为门禁：`DIRECT_ANSWER`、`TEAM_READY` 与无工具普通回答必须把非空最终 Markdown 有界脱敏后写入独立 Turn completion；写入与 Turn/Inbox 完成同事务且校验 input/turn 归属。首页仅在输入已消费且没有 result-set 时投影该 completion；当前 revision 的 Goal outcome 始终优先，重试期间不得展示旧回答，诊断不得记录回答正文。

2026-11-21 工作台归属恢复（AC-50）：当前恢复 Turn 打开所属目标的执行门后，若目标没有 Work 和结果层，显式提交的直接回答或团队就绪结果随该 Turn 保存，并发布到原目标卡片和结果历史。续跑时只投影当前轮次的结果。原输入或子输入仍有待处理或在途 Turn 时，遍历保留空地图。

2026-11-21 工作台普通问答（AC-50、HIST-02）：问候、身份和能力问答，以及仅用已有上下文即可回答的问题，直接返回完整回复。首条来源、无需工具的直接回答可以在一次 Turn 完成，保留原始需求来源供后续执行时整理。待恢复门禁、补充要求及首次使用未证明工具能力的模型继续遵循各自校验。目标地图由路线图工具显式建立，或在产生实际 Work 后由遍历建立。直接回答保留在原输入的结果记录，跳过目标复盘、工作台总结反哺及长期历史整理；无执行事实的普通回答不纳入编排评估。

2026-11-21 首次工作台归属（AC-47、AC-50）：用户只确认尚未开始执行的原输入归属时，在同一事务记录版本化选择、绑定工作台并重新排入原输入。第一次推理保留原文与附件，普通直答可以在原卡片完成，无需查询 Work 或调用 `goal_resume`。有补充要求、有执行历史或正在等待其他问题的目标保留原有恢复门禁。派发仍校验当前有效要求。

AC-51 要求 Joi 在提交派发前自动处理搭档和实例选择。优先复用合适的 ACTIVE 搭档，缺少相应能力时通过 `partner_create` 创建。一次性 Work 可省略实例，延续会话须匹配原搭档、工作台和 IDLE 实例。已有 `partner_selection_required` 等待项按问题版本恢复原目标。

2026-08-24 的搭档长任务超时收敛以 AC-52 为门禁：本机 Pi 搭档不设置整次 Work/run 总时限；消息或工具事件持续产生时可一直运行，连续 20 分钟无任何进度才 abort 并返回 `partner_run_idle_timed_out`。每个工具调用独立限制为 15 分钟且不能被工具参数放宽，超时形成 `partner_tool_timed_out`；所有 timer、订阅与 AbortSignal 在终态后释放，既有副作用重放禁令保持不变。

2026-09-11 AC-52 调度兜底修正：Pi 的消息流与工具生命周期进度通过无正文回调刷新外层 watchdog，不依赖对话展示投影；持续有进度的运行不得被 32 分钟总时长截断。连续 32 分钟无进度的调度仍以不可重放 UNKNOWN 收敛，Pi 引擎自身 20 分钟 idle 与工具 15 分钟限制先行生效；Claude/Codex 保留原生总时限。回归覆盖超过一小时的持续进度、停止进度后的兜底以及临时/常驻实例的进度传递。

2026-11-26 AC-52/60 资源监督增量：Pi 的宿主工具级时间包装由 PI-SESSION 改造替代，当前策略见[执行监督与超时恢复](runtime-supervision-spec.md) SUP-01–06。工具输出更新只计活动，不能无限续期 32 分钟派发监督；shell 单调用/执行累计输出分别受 16/64 MiB 预算限制。停止请求与确认分离，30 秒未确认则显式显示阻塞，并持久隔离物理目录；租约过期或进程重启不能视为停止确认。超时后同一执行返回的部分产物继续核验，UNKNOWN 不重放、活跃执行门控和两轮补救限制保持。监督元数据和恢复阻塞原因可在最终汇总前读取，不包含命令、输出正文或路径。

2026-08-25 的等待动作与 Actor 状态收敛以 AC-53 为门禁：搭档进入 `WAITING_INPUT` 时必须同时持久化绑定精确 input/Work/run 的用户动作；问题回答或恢复决策原子解析为 `RESOLVED`，无需模型源即可用同一稳定 action id 恢复原 Work，崩溃重试不得生成第二次派发。无动作的孤立 WAITING 由工作台 actor 修复为一键“继续原工作”卡，在修复窗口内不得谎报“需要你”；Agent 展示状态同时读取权威 run，不能被 resident instance 的 IDLE 覆盖。所有远端重试和孤儿收尾跨 tick 收敛，根 tick 不等待长 I/O。

2026-08-25 的共享工作目录收敛以 AC-54 为门禁：工作台 workspace binding 仍是各自 cwd 权威，但不得对物理 root 建立跨工作台排他所有权；多个工作台绑定同一目录必须成功，绝对路径仍不得进入 DTO/诊断。不同 workspace ref 指向同一 root 时，READ/WRITE lease 必须落入同一冲突域，保持多读并发、写与其他活动访问互斥。

2026-08-25 的搭档模型配置与连通性收敛以 AC-55 为门禁：本机 Pi 搭档切换模型源时必须同步显示该来源的 active model，更新接口以显式 `null` 清除旧 pin，保存成功后读取最新 immutable revision；应用层在追加 revision 前拒绝非 READY 来源或来源/模型不匹配。搭档卡可发起固定极小、无工具、无 Work/run、无工作区副作用的模型验证，并仅展示持久化的安全状态、来源/模型、时间和稳定原因码；A2A 不提供伪连通测试。Claude Code 与 Codex 必须由用户显式点击后启动各自原生 backend 的无工具最小真实调用，PATH 探测不能作为测试成功；超时或未收到成功 result 必须返回安全失败状态。

2026-08-24 的部分失败目标综合收敛继续以 AC-43 为门禁：综合 Turn 必须显式提交目标级 disposition；成功至少基于一个已验收完成 Work，并由 Joi 语义判断现有证据足以回答原目标。当前 COMPLETED outcome 的权威性高于失败 Work 计数，首页仍标记完成并把异常降级为可点击搭档入口；无安全下一步的关键缺口才写 BLOCKED，存量 outcome 无损回填为 COMPLETED。可安全补证的缺口按 AC-66 使用 `RESULT_CONTINUE`。

AC-56 与 J10、J11 一起验收基本面分析和投资建议预设群。两个群共用小估，分别由小财核对财报、小衡评估风险。已有成员保持原状，财务计算与研究审计继续使用独立工具。

2026-08-27 的 Android 原生远程入口以 AC-57 为门禁：桌面与 Android 使用独立实现的 iroh transport，同网优先点对点直连、失败后自动走默认的 `remote.joilab.top` 中继，同时允许手动配置其他 HTTPS relay；`joi://pair` 票据十分钟且一次有效。应用层继续使用 HMAC/HKDF/AES-GCM、严格递增序号和显式命令 allowlist；每台 App 有独立设备密钥，可同时连接并逐台撤销。App 只提供竖屏首页任务卡、文字提交与首页卡片需要的受限动作，不依赖浏览器、Cloudflare、DCDN 或额外 WebSocket 网关。详见 ADR 0013。

AC-34、AC-58 与 J10、J11 一起验收十个预设群和十六位自动安装的成员。代码审查、项目调试与专题调研直接提供可编辑示例和加入群聊入口。退役两套旧场景目录和安装接口。Skills 仅由用户按需配置，不生成套件。

2026-08-29 的搭档提示词查看与编辑以 AC-59 为门禁：普通搭档列表不得返回提示词正文或私有引用，只返回是否已配置。编辑页必须由用户显式点击后，才通过受 session、Origin 与 CSRF 保护且禁止缓存的接口读取当前提示词；读取失败不得显示内部异常。用户可选择完整替换或仅追加新指令，追加必须由服务端基于当前活跃 revision 合并并以空行分隔，两种操作都生成新的私有 prompt row 与不可变 Partner revision，未实际修改提示词时保存其他字段不得重写提示词。

2026-08-29 的 Agent 运行时消息流以 AC-60 为门禁：本机 pi-core Agent 启动后必须立即写入任务展示快照，并把 assistant `text_delta`、工具名和工具完成/失败状态按有界节奏更新到同一 run；thinking、工具参数、原始工具结果、A2A payload 和凭据不得进入 live DTO，工具摘要里出现的绝对路径必须先缩写为「盘符/根 + 末三层」。流式快照和终态完整投影都按 `(agentId, runId)` 事务替换，不得按 token 无限追加或重复内容；展示写入失败不得改变 Work/run 权威结果。renderer 只对当前选中的 RUNNING/WAITING Agent 做 750 ms HTTP 轮询并拒绝迟到响应，终态停止，不恢复 SSE/WebSocket。

2026-08-29 的产物快捷操作与工具记录降级以 AC-61 为门禁：本机运行采集新建/修改文件和新建目录的内部 workspace 相对引用，Agent 工作记录与最终结论只显示不含路径的稳定产物元数据；桌面窗口点击打开、右键定位，目录点击打开目录。动作接口必须是 write-auth、desktop-only，并按 Agent/goal、Workbench、权威结果和真实 workspace root 重新解析，拒绝缺失、遍历与符号链接逃逸。LAN 不显示可操作按钮且调用返回 403。工具调用/结果默认压缩为一行（其中的绝对路径缩写为「盘符/根 + 末三层」），安全正文仅在显式展开后显示。

2026-08-30 的本地 CLI 执行修复继续以 AC-33/AC-55 为门禁：Codex one-shot 必须使用原生 Codex conversation 并正常结束 stdin，Codex resident 不得配置为 Claude backend 或 Claude-only resident driver；Claude Code 保持原生 Claude backend。CLI stream 只有收到 success result 才算完成，异常、非成功 result 或无终态都必须携带稳定 `ENGINE` failure facts 回流，副作用未知时禁止自动重放，并在对应 Agent 工作记录中显示安全 ERROR 条目。可用性 probe 必须把 native error 归一为稳定安全原因码并写入不含原文的 settled diagnostics，使登录、模型、限流、服务、进程与存储故障可区分、可追踪。Electron 由 Codex/Codux 会话启动时，Codex 子进程必须隔离上层会话专用的 home/API key 与 managed-package 覆盖并使用桌面用户正常 CLI 登录缓存；可执行文件不得来自宿主 managed package 或 App 自身 `node_modules/.bin`，必须继续使用用户 PATH 安装。非嵌套 shell 配置不得被改写。

2026-08-31 的官方 Agent SDK 切换以 AC-62 为门禁：生产依赖不得包含 `@rd-efficiency/agentsdk`；Claude/Codex 分别通过官方 SDK 和用户 CLI 运行。供应商 stream 必须先归一为 Joi 自有安全事件再投影到 Agent 记录，工具参数/命令/结果、reasoning、原始错误、凭据和绝对路径不得跨越端口。Claude 交由用户 CLI 解析本机配置与认证（兼容环境 `ANTHROPIC_API_KEY`），不得仅因进程缺少 API key 拒绝已安装引擎，并按标签恢复 session；Codex 原样传递模型，以显式只读/工作区可写、网络和 web search 权限映射 ThreadOptions，approval 固定 never。schema 047 保存显式配置并为旧工具列表提供确定兼容映射；旧无标签 session ref 必须开启新 session。probe 使用同一官方适配器，生产包保留 JS bridge 但排除平台 CLI 二进制。

## 1. 当前状态

| 阶段             | 状态   | 产物                          |
| ---------------- | ------ | ----------------------------- |
| JOI-01 M1（W0–W3） | 完成（自动化） | 文档/ADR、模型源、工作台/Partner、inbox 与最小首页闭环 |
| JOI-01 M2（W4–W5） | 完成（自动化） | Work DAG/outbox、本机 Pi 与 A2A adapter；真实互操作仍属 W7 |
| JOI-01 M3（W6–W7） | 进行中 | W6 界面收敛已有自动化证据；W7 真实环境与发布门禁未闭合 |
| AI Mana 配套扩展 | 外部未完成 | 当前仓库只有协议与 Hub adapter 证据 |

开发已经在本仓库中开始。当前证据与未执行 concerns 见[发布验收报告](09-release-validation-report.md)；不得把未执行的真实环境门禁当作 MVP 完成。

## 2. 推荐工程结构

创建工程时采用单仓库、单 package 管理：

```text
joi/
├── docs/
├── src/
│   ├── main/
│   │   ├── domain/
│   │   ├── application/
│   │   ├── infrastructure/
│   │   │   ├── a2a/
│   │   │   ├── persistence/
│   │   │   ├── scheduler/
│   │   │   └── security/
│   │   └── interfaces/http/
│   ├── preload/
│   ├── renderer/
│   └── shared/
├── tests/
│   ├── domain/
│   ├── integration/
│   ├── contract/
│   ├── renderer/
│   └── e2e/
└── resources/migrations/
```

领域层不得依赖 Electron、SQLite、HTTP 或 A2A SDK。公共 DTO 和 schema 放在 `src/shared`，但数据库记录与远端 SDK 类型不能直接跨到 renderer。

## 3. 历史兼容基线：旧 M0–M7

本节保留原 Life/Wake 运行时的建设与验收记录，供兼容层和可靠性能力追溯。这里的“完成”只表示当时范围内的仓库证据，不是上文 JOI-01 M1–M3 的状态，也不能推出当前 MVP 已发布。

### 旧 M0：工程与 Harness（自动化完成）

目标：建立可重复开发、测试和打包的空工程。

交付：

- Electron + React + TypeScript + Vite 工程。
- lint、typecheck、unit、integration、renderer、e2e、production build 命令。
- 项目 Harness、模块边界、ADR、CI 和 Windows/macOS 打包骨架。
- 可机器校验的 import boundary rules；新增未分类生产目录默认失败。
- 测试数据库、临时 userData 和凭据替身，禁止测试访问真实用户数据。

门禁：空应用能启动、打包并在 Windows/macOS 打开；Domain 导入 Electron/SQLite/HTTP/A2A SDK 的反例测试会失败；所有验证命令为 0。

### 旧 M1：持久化、HTTP 与单管理员（自动化完成）

目标：建立不依赖 Agent 的 Runtime 基础。

交付：

- SQLite migration、Repository、事务、outbox、runtime lease。
- loopback + 可选 LAN 双 listener。
- 管理员口令、桌面 bootstrap、LAN session、CSRF、SSE cursor。
- Life CRUD、Agent Connection 空壳、诊断和备份 manifest。

门禁：LAN listener 失败不影响桌面；重启后 Life 与 SSE 序号保持；Token/口令不出主进程。

### 旧 M2：A2A Gateway 与 AI Mana 配套扩展（Hub 自动化完成；外部扩展与真实互操作待验收）

目标：建立真实局域网 Agent 调用和可信主 Agent协议。

joi 仓库交付：

- Card/Token onboarding、network policy、Card 漂移。
- stream/get/cancel/resubscribe、幂等 messageId、input/auth、Artifact。
- 按 Agent Connection/credentialVersion 共享的 429/503 breaker 与 `Retry-After`。
- `WakeEnvelope`、`LifeActionEnvelope` schema、readiness 与 fenced fallback。

AI Mana Front 独立交付：

- 识别 `urn:aimana:digital-life-runtime:v1`。
- 无副作用 readiness。
- 受信任运行时指令和结构化 DataPart 输出。
- 保持普通 A2A/Workspace/Space 客户端兼容。

门禁：真实 AI Mana Agent readiness、流式动作、重启恢复、Token 轮换和 Card 漂移全通过；两个 Life 共用连接时只打开一个脱敏 breaker，冷却期间事件不丢失。

### 旧 M3：事件与唤醒内核

目标：形成最小持续生命循环。

交付：

- Life lifecycle、持久事件队列、Arbiter、Wake/WakeTurn。
- EventTypeRegistry、运行中 event signal、Wake liveness 和失败退避。
- Context assembler、Wake/Turn/Injection/FlowEvent 审计、ActionProcessor、一次 repair、意识残留。
- 用户消息、出生、恢复、表达、sleep 与紧急停止。
- 每生命单主 Wake、Hub/Endpoint 并发和 outbox dispatcher。

门禁：生命能出生、回复、休眠、自设一次性闹钟并在重启后再次醒来；运行中插话不取消当前调用、不重复渲染且不提前消费；任一 Turn 的输入引用和动作因果链可以从审计记录重建。

### 旧 M4：事务、记忆、作息与协作（Hub 自动化完成；真实跨机互操作待旧 M7）

目标：完成“跨天连续 + 多 Agent”的产品闭环。

交付：

- Affair、Todo、Alarm、Schedule、等待关系。
- Alarm occurrence 到 Event 的原子/幂等投递。
- 活动记录、意识残留、情景记忆、语义记忆、概念卡优先、FTS5 召回和记忆代谢。
- 主 Agent + 协作者 allowlist、异步 delegate、结果事件。
- 受预算自治、安静时段、空闲探索和每日重置。

门禁：两个协作者并行完成后主 Agent被新事件唤醒；context 过期后用有界记忆重建；等待中的 Affair 不阻塞其他事务；多个同时到期 Alarm 在锁冲突或投递失败后不丢不重。

### 旧 M5：完整 Web 体验

目标：让核心能力无需阅读协议即可使用。

交付：

- 首次设置、Agent 添加、三步生命创建。
- 全部生命、活动时间线、输入框、状态侧栏。
- 事务/待办、记忆、作息/闹钟、Agents、设置与诊断。
- input/auth、Artifact、失败重试、预算追加和紧急停止。
- 768 px LAN 浏览器和 960 px 桌面窗口响应式行为。

门禁：新用户 10 分钟内创建并启动生命；所有状态有文本反馈；键盘可完成主要路径；用户消息与协议状态不混杂。

### 旧 M6：恢复、安全与桌面生命周期

目标：从演示升级为可长期运行的本机产品。

交付：

- crash marker、启动恢复、unknown invocation 人工处理。
- 一致性备份、quarantine 恢复、migration 回滚。
- 托盘、开机启动、显式退出、强更重启语义。
- SSRF、凭据、Artifact、日志、Origin/CSRF 和会话硬化。
- 资源上限、磁盘不足、健康状态和脱敏诊断。

门禁：在各关键事务点强制杀进程后均能恢复；备份恢复不重复远端副作用；安全测试全绿。

### 旧 M7：真实环境验收与发布

目标：完成第二台机器和真实 Agents 的闭环。

交付：

- Windows、macOS 安装包与升级路径。
- 一台 Hub、至少两台/两个局域网 Agents、一台 LAN 浏览器的测试报告。
- 性能、长稳、恢复、隐私与发布检查单。

AC-UPD-01 桌面更新：设置「版本」页同时显示当前应用版本、更新状态与现有备份恢复操作。安装版启动后及每六小时检查 Joi GitHub Latest 稳定版，支持手动检查；仅提供比当前版本新的 Release。下载前匹配当前系统和架构，下载后及执行前用同版 `SHA256SUMS.txt` 校验。只有本机桌面会话可操作更新，重复请求与过期版本请求不得重复下载或安装。校验通过后，Windows 经用户确认关闭运行时、原位安装并重新启动；当前 macOS 发布使用临时签名 DMG，经用户确认打开镜像并由用户替换应用。下载失败可重试，缺少对应安装包时可查看发布页。验收覆盖隔离的版本判断、下载校验、HTTP 权限、设置页和已安装 Windows 的真实升级路径。

门禁：本页第 6 节的端到端场景全部通过，遗留 concerns 明确记录，不把未执行门禁标为通过。

## 4. 历史基线测试策略

### 4.1 测试层次

| 层                      | 覆盖内容                                                                           |
| ----------------------- | ---------------------------------------------------------------------------------- |
| Domain unit             | 状态机、EventTypeRegistry、Wake liveness、退避、预算、动作校验、记忆评分、时间规则 |
| Persistence integration | migration、事务、外键、幂等、outbox、lease、崩溃点                                 |
| A2A contract            | Card、stream/get/cancel/resubscribe、readiness、Envelope、interaction、Artifact    |
| HTTP contract           | auth、CSRF、DTO、错误码、游标、SSE 重连                                            |
| Renderer                | 创建向导、时间线、状态、input/auth、设置、响应式                                   |
| Electron e2e            | 首次设置、托盘、窗口关闭、LAN listener、更新重启、备份恢复                         |
| Interop manual          | 真实 AI Mana、第二机器、网络中断、Token/Card 变化                                  |

关键回归测试必须单独命名并长期保留：

- 同一运行中消息只进入持久事件和轻量信号，不重复成为 session/user message。
- Agent 未读取、Wake 休眠或 Hub 崩溃前，事件不得提前 CONSUMED。
- in-process marker、Turn heartbeat、startup grace 与 stale 四条 Wake liveness 路径。
- ActionDispatched 必须有 Observation、ToolError 或 ExecutionFailed 结局。
- 429/503 breaker 跨 Life 共享、正确解析两种 Retry-After 且不保存明文凭据。
- Alarm 投递 event/outbox 失败后仍可重试；并发 tick 只产生一个 occurrence event。

### 4.2 质量门禁

- TypeScript strict，不允许新增未解释的 `any`。
- lint 与格式检查零错误。
- Domain、application 和新生产模块 statements/branches 均至少 90%。
- 所有 migration 必须有空库、上一个发布版本和失败回滚测试。
- 所有外部副作用路径必须有“提交前崩溃、发送后无响应、收到终态前崩溃”测试。
- 文档相对链接、EventTypeRegistry schema 和分层依赖矩阵必须进入 CI。
- 包内容检查不得包含测试 Token、真实 userData、开发 `.env` 或源码绝对路径。

建议固定命令：

```text
npm run typecheck
npm run lint
npm run test
npm run test:coverage
npm run test:e2e
npm run build:prod
npm run package:verify
```

## 5. 历史基线需求追踪

| 需求组          | 主里程碑 | 必须验收                           |
| --------------- | -------- | ---------------------------------- |
| LIFE / WEB 基础 | M1、M5   | 创建、启停、LAN 登录、状态展示     |
| AGENT           | M2       | Card/Token、readiness、漂移、停用  |
| EVENT / ACTION  | M3       | 持久事件、Wake、repair、表达与停止 |
| MEMORY / RHYTHM | M4       | 召回、代谢、闹钟、作息、预算       |
| 多 Agent 协作   | M4       | 异步 delegate、结果回流、部分失败  |
| 恢复与安全      | M2、M6   | 幂等、Task 恢复、SSRF、备份、凭据  |
| 桌面与发布      | M6、M7   | 托盘、强更、双平台包、第二机       |

## 6. 历史基线端到端验收场景

### E2E-01：出生与首次休眠

连接支持扩展的主 Agent，创建生命并出生。生命处理 `system.birth`、表达第一条消息、写意识残留、设置闹钟并进入 SLEEPING。

### E2E-02：运行中插话

主 Agent执行长任务时用户发送两条消息。当前 Invocation 不被取消；消息立即显示为已持久化事件，只通过轻量 eventId 信号通知运行循环，并在下一 Turn/Wake 按原顺序各读取一次。Agent 真正读取前事件不标记 CONSUMED；在信号发送后强制终止 Hub，重启后消息仍可被读取且不重复渲染。

### E2E-03：跨天自我唤醒

主 Agent设置未来闹钟。关闭窗口、保持托盘运行，到点自动唤醒；随后重启应用，生命仍能从残留和记忆继续。

### E2E-04：多 Agent 协作

主 Agent同时委派两个协作者。一个成功、一个失败；成功结果与失败分别形成事件，主 Agent选择降级方案并向用户表达，不丢失主 Affair。

### E2E-05：input/auth

协作者先请求普通 input，再请求 auth。主 Agent可处理普通问题；auth 只能由用户处理。回答/授权均绑定原 interaction，重启后仍可恢复。

### E2E-06：远端与 Hub 崩溃

在发送前、接受后、stream 中和动作提交后四个点分别终止 Hub。恢复后通过 outbox/messageId/taskId 得到唯一结果，不产生重复副作用。

### E2E-07：context 过期

远端清理主 Agent context。下一次调用识别 task/context not found，创建新 context，注入有界 persona/Affair/残留/记忆并继续。

### E2E-08：预算与安静时段

耗尽自主唤醒额度后生命进入 BUDGET_PAUSED；用户消息仍被接受但若无调用额度则明确等待。安静时段内部记忆整理可运行，普通表达延迟发送，空闲探索不运行。

### E2E-09：LAN 控制面

第二台局域网设备用管理员口令登录，接收 SSE、发送消息、回答 interaction、暂停生命。浏览器开发工具、网络响应和存储中均不存在 A2A Token。

### E2E-10：备份恢复

创建包含生命、记忆、事务和 Artifact 的备份，恢复到干净数据目录。数据与 hash 正确，Web 会话被撤销，Agent 要求重新输入 Token，旧远端未知 Task 不自动重发。

### E2E-11：Endpoint 退避与审计

两个 Life 共用同一 Agent Connection。远端依次返回带数字秒和 HTTP-date 的 429/503；Hub 只打开一个共享 breaker，较短冷却不覆盖较长冷却，期间消息仍进入事件队列。冷却后调用恢复，并可从 Wake、Turn、Injection 和 FlowEvent 重建从消息到正式动作的因果链，日志中不存在 Bearer、正文或完整 Origin。

### E2E-12：Android 原生远程扫码、切路与撤销

2026-11-22 Android 同步（AC-37/44/57、AC-PERF-01、CHAT-48、AC-I18N-01）。目标卡和详情消费主机综合排队、重试时间及已知失败码。路线图通过 `goal.map.v1` 能力按需读取，复用桌面最近 100 层的路径范围及每页 50 条的明细快照，旧版本游标刷新后重读首页。搭档记录保留已打开的分页深度并用新游标刷新，显示范围最多 100 条。配对链路允许已有的目标归档与恢复操作。普通对话通过 `conversation.fork.v1` 复用完成回复分支和持久幂等身份，旧主机隐藏相应入口。Android 语言资源生成保留英文撇号并正确转义 ICU 字面量。

2026-11-02 AC-57 首页同步增量：新版 Android 对 `home.v2` 首页显式请求 `paged/preview`，卡片仅携带最多 400 个 UTF-16 单元正文加省略号的结果预览（不拆分代理对）和必要状态，不携带产物数组；归档标记和卡片动作保持，完整正文/产物继续由 `goal.get` 按需读取。未请求 preview 的旧客户端和旧主机降级行为保持。握手成功但首页未成功时仍展示同步阶段且诊断入口不得显示绿色可用；刷新失败保留成功快照，安全白名单区分主机拒绝、游标、容量、超时和解析失败，不记录异常正文。健康刷新在完成后约 2 秒继续；连续失败按 2/4/8/16/30 秒退避，后台暂停，手动刷新立即重试，真实前台恢复只触发一次刷新，过期会话不得改写当前同步状态。覆盖 `remote-command-service.test.ts`、`remote-home-queries.test.ts` 和 Flutter `remote_session_test.dart`；真机中继链路仍需升级两端后实测。

2026-09-07 AC-57 增量：支持选择已有工作台或自动路由发送；阅读完整展示正文、已保存结论、目标内搭档记录与产物信息；回答澄清、继续已结束对话、取消、按桌面允许状态移除和关闭历史复核。`home.v2` 声明能力，旧桌面降级。只读快照按连接分页、响应小于 96 KiB；发送回执与刷新分离，未确认的相同草稿/工作台复用幂等键，动作不自动重放。前台首页约 2 秒、当前活跃记录约 1 秒刷新，后台暂停，过期会话结果不得覆盖新会话。不得新增运行中插话、文件访问或通用管理配置。

2026-09-30 AC-57 工作台归属增量：桌面澄清卡将“新增工作台”提升为主操作；Android 仅在主机声明 `workbench.create` capability 且当前卡仍为工作台归属澄清时显示同名主操作。手机选择与桌面一致的建议方案后，主机通过 `WorkbenchRegistryService` 创建并返回安全摘要，再用新 `workbenchId` 恢复同一输入；命令必须携带当前 `inputId`，服务端先校验 `CLARIFICATION_REQUIRED` 与工作台原因码，超长字段和越界调用均拒绝。创建成功但恢复失败时保留新工作台并提示改选它继续。该例外不开放列表外创建、编辑、归档、目录、文件或设置权限；旧主机不显示入口。

2026-09-07 AC-57 扫码恢复：初始原生票据必须保留配置的中继地址，不依赖异步上线时序（地址存在不代表中继在线）。首次连接在发送配对握手前断开时仍重试 pair；发送后确认丢失时尝试不含 pairingId 的 resume，被拒绝后可回到 pair，保持二维码一次有效策略。验证主机证明后才保存恢复凭据。首配总计两分钟未成功则返回扫码入口并提示，不清除已有持久凭据。升级两端后应从新版桌面生成新二维码；旧票据不会自动补上中继地址。自动化覆盖真实 sidecar 票据、首配故障与确认丢失；真机跨网验收仍需实际 Android 设备。

2026-09-09 AC-57 连接生命周期：控制端按 relay 配置复用有界端点缓存，首拨失败后在同端点有限等待上线及重拨，单次失败只关闭本次连接，不能关闭其他活动连接。关闭 FFI 句柄须立即取消包括拨号在内的原生任务；全部拨号失败仅淘汰对应端点。中继离线不得阻止可达局域网直连。原生拨号/就绪总预算 28 秒，Flutter 外围预算 45 秒，连接后应用握手独立 15 秒；仍受首配两分钟总上限约束。诊断版本 remote-diag-3/nativeDiagnosticsV3 暴露静态重拨/上线结果及失败码。真实 QUIC 回归覆盖挂起首拨后成功、端点复用与关闭隔离、取消、耗尽预算和离线 LAN；另跑生产连接器公网中继收发。访客隔离 Wi-Fi、普通 LAN、蜂窝三场景以真机验收为准。

2026-09-07 AC-57 公网 TLS 兼容性：两端共享 Rust 核心使用 AWS-LC 后端，优先提供 X25519MLKEM768，同时保留 X25519 等经典算法协商；HTTPS 仍验证证书链、主机名并发送 SNI。禁止通过关闭证书校验、明文 relay 或额外代理修复连接。离线回归应检查实际主机 TLS 配置，公网验收必须运行 `deployed_relay` 强制中继双端收发测试，不能以 HTTP 健康检查替代。具体证据与边界见 ADR 0013。

2026-09-07 AC-57 分片接收：路径检查、手机发送和主机发送不得丢弃接收中的半帧；取消后必须保留头部与正文进度，后续完整帧仍正确对齐。自动化须覆盖真实 QUIC 与导出 FFI，验证两秒 tick、并发发送、半帧关闭和非法长度/截断的拒绝行为；不得通过增大超时或取消安全边界掩盖断连。

桌面启用原生远程并生成二维码；两台 Android App 依次绑定后可同时看到与本机首页一致的任务卡并提交文字，重启后使用系统安全存储中的独立凭据恢复。同一 Wi-Fi 显示直连，关闭 Wi-Fi 后可经 iroh 中继恢复。第二次使用原二维码失败；桌面撤销其中一台后，该连接关闭且不能恢复，另一台不受影响。桌面状态 API、诊断和 sidecar/中继输出均不存在节点私钥、设备密钥、票据或正文。

2026-09-08 AC-57 连接诊断增量：手机保留最近失败与至多 40 条白名单阶段/错误记录，显示尝试次数并可复制，不再把未连接的首页显示为“没有任务”。区分原生端点创建/拨号/开流、配对握手、凭据保存和首页加载；Android 原生上下文状态进入诊断。桌面设置展示当前运行最近 50 条记录，并将白名单事件写入轮转 joi-flow 日志；原生 QUIC 到达证据先于应用层握手。严禁包含设备标识、地址、二维码、异常原文、凭据或业务正文；未知错误归一为固定代码。真机根因以两端同一时间段的诊断证据确定，不用自动化通过替代。第二版诊断须在等待入站握手前记录 quicIncoming，按类型区分超时、重置、关闭、QUIC/TLS/身份验证失败；真实对端关闭回归验证分类，TLS 分类由类型化错误测试覆盖，错误原因原文不得输出。

## 7. 发布门禁（继续适用）

2026-09-22 统计页增量以 ADR 0021 的 AC-STATS-01 至 AC-STATS-06 为门禁：设置下方提供独立统计入口，按本地时区、日期、工作台、模型和用途筛选 Token 总量、输入/输出趋势、日历/时段热力图、模型排名、工作台目标状态和高消耗目标 Top 10。只计供应商报告的 Token，输入包含缓存、输出包含推理，细分不重复累加；缺失用量显示未知，不补算历史正文。累计快照去重，失败/取消保留已报告消耗，恢复未终结调用为中断，持久采集异常必须可见。目标完成统计以目标最终收口为准，综合结果完成但仍在评审或继续执行时不得提前计数。全套固定门禁及浅深主题三种宽度视觉复核通过后才可交付。

2026-09-07 的搭档证据传递修复继续以 AC-67 为门禁：执行与恢复时，从私有结果存储加载同一 input/Workbench 下其他已完成 Work 的最新派发权威正文及产物元数据，不能把 320 字符摘要当作全文或要求用户手动粘贴已有结果。无工作区权限也必须获得完整已存正文；本机各引擎与 A2A 共用执行上下文。失败验收、迟到、冲突、已取消、执行中及其他目标的正文不得注入；正文不进入 safe snapshot、展示 DTO 或诊断。文件产物元数据不等于文件内容。

一个里程碑只有在以下证据齐全时才能标记 DONE：

- 需求与测试的追踪关系。
- 自动化命令、数量、失败数和覆盖率。
- 受影响平台的手工证据。
- 未执行项目明确标为 concern，不写成“默认通过”。
- 无高优先级数据丢失、重复副作用、凭据泄露或跨 Life 越权问题。

MVP 发布后仍明确不包含多用户、云同步、外部消息渠道、Agent 自动发现/配对、自我修改代码、向量数据库和通用公网管理面。ADR 0013 的受限 Android 原生远程入口是唯一公网传输例外。

2026-09-09 主 joi Skill 加载以 AC-14/AC-33 为门禁：设置新增技能页，复用 Pi SDK 本机目录扫描，显式勾选并持久化 portable refs，默认空集合；无效引用禁止保存且可移除。每次主推理刷新选中技能元数据，正文只通过 joi_read_skill 按需读取；未选中、已撤销、失效引用拒绝读取。技能不扩张主 joi 的 shell/文件/网络权限，CLI 与外部副作用继续经搭档 Work/outbox，依赖和登录状态不能以“已加载”冒充执行成功。UI/HTTP 不返回 Skill 正文或本机绝对路径。测试覆盖保存、重建服务、空选择、每轮刷新、失效/撤销拒绝与设置交互。lark-project 的真实可用性分开报告目录识别、依赖、CLI、鉴权与业务执行证据。
2026-09-09 默认运行目录修复以 AC-14/AC-33/AC-46 为门禁，并取代旧的固定受管执行目录规则：本地任务创建、恢复和改派必须按搭档配置将访问等级提升至所需的 READ/WRITE；每个新 MANAGED Work 使用独立目录（原用户主目录 `joi/runs/日期时间_UUID/`，现按 CHAT-51 使用工作台根下的 `runs/日期时间_UUID/`），持久记录后由 dispatch outbox 幂等准备，恢复与重试复用。BOUND 工作台的新任务固定使用指定目录。上下文恢复、附件、验收与产物打开均解析对应 Work 的目录，不暴露绝对路径。带 Skill 但缺少工作目录必须在模型启动前报告配置错误。验证包括同时间并发创建不重名、固定目录、重启复用，以及从 NONE 派发经真实 read/bash 读取 Skill、写文件、验证及打开产物的完整链路。
2026-09-09 新输入隔离以 AC-14/AC-33/AC-46 为门禁：同一工作台重新提交相同提示词也创建独立目标与 Joi 会话，不自动复用旧任务对话；会话键包含持久 input/goal id，原输入澄清、恢复及内部目标评审保持同目标连续性，结果综合会话也按目标隔离。主提示词不注入工作台旧任务摘要；搭档快照的活跃任务与近期结果仅包含当前目标所属 Work。可复用长期工作台/搭档配置，但不能把旧任务的“排队中”作为本次已完成答复。回归覆盖重复原文的新输入、同输入继续、跨目标快照排除与同目标证据保留。

2026-10-10 目标继续以 AC-14/AC-33/AC-46/AC-53/AC-67 为门禁：显式继续、回答后恢复及内部评审必须在主 Joi 分工前加载同目标、同工作台的持久结论、决策和最新派发权威的已完成 Work 正文。本次继续要求单独持久保存并作为当前 prompt；原始请求及累计回答只作背景。既有结论作为分析起点，要求变化或新证据冲突可重新核验；只派发剩余工作，不重复已完成调查。背景 JSON 连同指令以 24,000 字符为软目标，按剩余容量选择 40,000 或 60,000 字符候选，硬上限 60,000；超长正文保留首尾、截断标记及 resultId 读取引用。Pi 每请求计入固定系统提示词、当前消息/本轮输入、工具 schema 与输出余量；未知窗口默认 24K，容量不足时回落或进一步截断，不为扩展背景主动丢弃历史。只临时替换一份请求背景，候选不追加进持久 transcript。重复继续与重启不得线性累积背景副本；新提交输入、失败验收、迟到、非权威及已被替代派发的结果不得混入。保持恢复门禁和 outbox 幂等，背景正文不得进入输入展示、safe snapshot、DTO 或诊断。
2026-09-09 Agent 工具流简化沿用 AC-33：连续同名工具的调用与结果折叠为一条 `工具名 ×N`，N 按调用次数计数，不将调用/结果配对重复计数；展开保留结果和失败说明，文字、产物、其他工具保持原顺序并打断分组。合并仅作用于展示，不改变运行状态、任务调度或持久记录。

2026-09-19 任务并发与阻塞恢复以 AC-14/AC-33/AC-46/AC-53/AC-54 为门禁：同工作台和同搭档的独立 Work 可使用各自受管运行目录并发，本机共享容量固定为全局 8、同搭档 4；resident 实例仍以原子 BUSY 占用保持单会话串行。资源不足、物理目录 lease 冲突和 resident 忙只形成稳定“排队中”，不消耗失败预算，也不得阻塞同 actor 中其他可运行 Work。目录冲突以已持久化的 Work 运行目录为准，历史记录缺失时才回退工作台 binding；同一物理目录继续保持多读、写排他。

2026-09-19 阻塞问题恢复继续以 AC-53 为门禁：每个原始目标持久化 `WAITING_INPUT → REVIEWING → OPEN` 执行门禁与版本化 question id。提问事务原子关闭门禁，顺序工具流在 `user_ask` 成功后停止；已持久启动的 run 可保存结果，但新派发、自动补充、综合、评审和目标完成必须暂停。回答只把门禁推进到 REVIEWING，并创建稳定恢复输入；Joi 核对已有结果和排队 Work 后必须显式调用 `goal_resume`，旧卡片、重复回答、失败或重启均不能提前打开门禁。首页将资源等待显示为“排队中”，将 WAITING_INPUT 单独显示为“需要你”，回答前不得投影完成态。

AC-53 的本地 Pi Work 问答恢复沿用原 Work 与稳定的已回答动作。待答时保留原实例与持久检查点，允许既有空闲回收。实例可用且搭档修订匹配时复用，其他情况按同一 Work 的已结算检查点、确切回答及权威进展接续。回归覆盖原实例、过期实例、旧版检查点、重复恢复和不同 Work 的答案隔离。

AC-53 的答复接续验收覆盖三个阶段。已回答的搭档任务在续派排队期间显示「已回答，等待接续」，运行后沿用真实状态，能够关联续派的历史旧卡显示「已接续」。已保存的答复在同一目标的旧汇总尚未发生持久变更时优先接续，旧轮释放后才开始恢复回合；已有变更的汇总按原规则结算。恢复期间或仍有 Work 执行时延后汇总，只对当前结果与需求版本发起汇总推理。单一搭档 Work 的纯选项答复可随恢复轮提供完整的短答复来源页和当前工作简报；仍须核对需求版本并通过既有恢复与派发门禁。

2026-09-19 执行状态一致性修复沿用 AC-14/AC-33/AC-46/AC-53/AC-54：持久启动事务同步 Work、当前 dispatch attempt 与 run 为 RUNNING，并重查取消、终态、替代尝试及目标门禁。容量、租约和指定实例占用等待不得提前变成运行态。首页兼容历史 READY/PLANNED 与当前 RUNNING run 不一致的数据，混合运行与排队时显示执行中，但阻塞门禁优先；不批量重写或重放历史任务。取消未运行 Work 必须核对实际运行事实；整目标取消和迟到结果归档保持原行为。启动落库与 outbox 确认之间崩溃时，仅补确认并交现有恢复路径处理，不重复启动。首页读取失败保留最后成功状态并提供重试，不以 Inbox ROUTED/CONSUMED 推断排队或完成。

2026-10-26 首页补充入口状态一致性沿用 AC-46/AC-53/AC-54：打开的结果页按目标 ID 读取最新执行状态，阅读中的正文保持稳定；目标恢复执行时撤下继续补充入口，并将已保存正文标为当前结果。列表已展开的继续面板在目标变为非终态时关闭，之后完成不得自行重开。回答澄清或完成工作台选择后废弃变更前的在途首页查询，并读取变更后的最新投影，不能复用旧问题快照作为成功刷新。测试仅使用合成投影，不重放真实任务。

2026-09-10 AC-47/AC-48 排序增量：首页目标卡按最近开启时间倒序，同时间按目标 ID 倒序稳定排列；新任务以创建时间为准，用户继续/重试时持久更新开启时间。进度、评审、综合结果和完成状态刷新不得改变卡片顺序。历史目标无开启记录时回退创建时间。

2026-09-20 评审收口修复沿用 AC-46/AC-53/AC-64：评审正常结束但 Work-path 事实稍后才同步完整时，后台必须自动补做安全清图，不得只扫描 FAILED 评审而使目标永久显示 REVIEWING。只有当前已综合结果明确为 COMPLETED、全部 Work 已终态、路径齐全且关闭、评审无活跃 Turn、目标未取消/归档/失败且执行门禁未关闭时允许完成；扫描后到写入之间新增工作、路径、评审回合、新结果 revision 或关闭门禁时必须拒绝收口。12 项完成、3 项非关键失败且已有完成综合可正常收口，不能按完成数不等于总数判定仍在执行；重复扫描无重复写入、不重放评审或历史 Work。

2026-11-02 评审结果吸收门禁沿用 AC-46/AC-53/AC-64：恢复扫描与事务重验只等待成果扫描可接纳的非迟到、权威 COMPLETED/FAILED/UNKNOWN 结果进入结果集。Work 已由后续 run 完成时，历史 WAITING_INPUT/WAITING_AUTH 与迟到结果不得阻断安全收口；扫描后新增尚未纳入结果集的有效终态结果仍必须阻止收口。自动收口保留既有结果与历史事实，首页随路线图收口投影完成，重复扫描和写入不重放 Work。

2026-09-20 回答后的恢复评审继续以 AC-53 为门禁：恢复输入因副作用后失败或耗尽重试而终止时，原目标必须退出无期限 REVIEWING，转为带新 question version 的明确中断提示和“重试评审”操作。重试保留已有回答、工作和结果，仍须由匹配的恢复回合调用 goal_resume 才可开放执行；不得自动重放旧回合。后台定期扫描应修复重启前已遗留的终止恢复输入；不得影响仍在排队/运行、已取消/归档/失败、已开放或已提出新问题的目标。成功开放时应同时将原目标 ROUTED 输入收为 CONSUMED，交由已有工作和结果综合继续收口。

2026-10-27 历史评审隔离恢复沿用 AC-46/AC-53/AC-64/AC-66/AC-67：隔离为 `harness_review_unrecoverable` 时持久建立版本化恢复问题，桌面与 Android 在原目标提供“重新核对并继续”和补充要求入口，展示暂停与成果保留，不能仅提示自动校正。兼容既有无门禁或旧 OPEN 门禁记录；恢复事务拒绝取消、移除、活动 Work/Turn、其他待处理输入、其他用户问题和过期版本。回答只进入 REVIEWING，由匹配恢复回合核对成果并显式 goal_resume；无新要求不追加虚构需求，不重放旧评审或已完成 Work。有补充时先整理有效需求；没有新 Work 时重新综合当前证据。显式恢复代次参与评审幂等身份，即使结果/需求版本相同也使用独立回合；扫描及写入不得采用旧代次。仍须通过当前结果/需求版本、验收和路径闭合门禁才能完成。升级不批量重写或重跑历史目标，临时 SQLite 与双端合成回归覆盖旧门禁、重复提交、重建、取消和版本竞争。

2026-12-23 简单任务分派与结项细化 AC-14、AC-33、AC-43、AC-46、AC-48、AC-53 和 AC-67。目标明确且只有一项交付时，Joi 用一条有用户原文依据的交付要求表达结果，保留明确约束、权限、独立交付、目标位置和验收人。已知合适成员时直接分派。简短指令说明查什么、返回什么、什么证据足够。查询途径、分页方法和呈现方式由成员按实际权限与工具决定。用户没有要求的过程说明、字段、统计和格式不构成结项条件。

例如，用户在飞书项目群里说「开始检查待办」，可交代「查我的飞书项目当前待办，返回待办或确认无待办，查不全就说明缺口」。查到时给出实际待办，确认目标范围为空时可以直接结束。没有访问权、读取中断或范围不全都不能据此声称零条。BODY_PRESENT 只验证正文非空。结论仍须引用已读、属于当前任务且验收通过的权威结果。更新外部目标仍需实际回执，明确要求独立复核或用户批准时按原要求办理。

首轮原话与持久化首个来源完全一致且可一次读完时，当前运行轮次可复用这页输入，仍须提交有效需求并按返回版本派发。长输入、后续补充、来源不一致和恢复场景按原流程读取。常规结项使用与现有取证工具匹配的简短说明，证据缺口或校验纠正保留完整流程。回归见[首轮来源](../tests/integration/goal-requirements.test.ts)、[提示分工](../tests/unit/joi-system-prompt.test.ts)与[桌面并发和补充](../tests/e2e/desktop-members.spec.ts)。

2026-10-10 搭档指令整理以 AC-14/AC-33/AC-46/AC-53 为门禁：Joi 在现有 Wayfinder 轮次合并补充并应用明确纠正，为每个 Work 提供独立有效指令（目标、相关结论、适用约束、执行边界和交付要求）；全局核对搭档获得完整有效需求清单，其他搭档只获得相关要求。新建与补充 Work 必须有非空、至多 12,000 字符指令；非法指令在 pin/commit 前拒绝，工具每种每轮只允许纠正一次，不要求用户修复内部参数。本地、A2A 与展示使用同一任务投影，取消自动附加累计用户正文；仅无版本且缺有效指令的旧 Work 保留原文回退。v2 brief 非法时拒绝执行。work_resume 以完整指令替换旧 brief，并与 attempt/outbox 原子提交；保留验收、证据与权限，事务失败回滚，重复 action/turn 不覆写或重派。保持目标继续的结论背景和自适应预算、历史正文追溯及已有证据交付；历史运行消息不批量改写。参见 ADR 0026。
2026-10-10 通用有效需求以 AC-14/AC-33/AC-46/AC-53/AC-67 为门禁：每目标持久化可信用户来源和版本化有效需求；增量整理保留未提及约束，明确用户纠正才允许替换或撤销。首轮、继续、恢复、综合和评审统一读取必要上下文，24K软目标按容量扩至40K/60K，必要要求不得静默裁剪。搭档自动携带全局强制与适用局部要求，提交及启动事务核对需求版本；排队任务原子刷新，运行快照不重放。综合、评审、接受现状和完成同时检查结果与需求版本。旧目标下次自然编排完整分页迁移，不批量操作当前任务。回归覆盖长原文中段、超过八条决策、多轮补充、重启、实际本地/A2A请求、版本竞争、双版本综合、容量及跨目标隔离。参见 ADR 0027。

2026-10-11 有效需求边界回归继续映射 AC-14/AC-33/AC-46/AC-53/AC-67：长来源同轮分页及恢复旧会话时，先压缩或裁剪可选历史，为固定策略、必要要求、当前任务、最新工具交换、工具定义和省略提示保留容量；这些内容仍无法容纳才显式容量阻断。本地 Pi 担当每次请求先生成摘要或裁剪后的消息，再按该请求检查必要要求容量；发送复用同一份已检查消息，完整执行历史保持不变。临时及常驻担当均覆盖摘要成功、摘要失败、已有摘要后再失败的长跑，以及常驻实例的需求更新和重建；真实不可容纳的工具定义仍在发送前阻断。运行中的综合输入被新结果/需求版本替代后，在完成、失败及无结项决策路径均不得重新排队或发布旧结果。显式纠正即使与另一要求内容相同，也必须替换原 ID 下的内容并保存新来源，未涉及 ID 保持有效。需求待处理或任务版本陈旧是短暂排队，不消耗准备失败次数；刷新未启动任务与唤醒其原有待派发 outbox 同事务提交，重复更新不得再次改写或派发，既有运行快照保持不可变。

2026-10-12 派发参数恢复映射 AC-14/AC-33/AC-46/AC-53：work_dispatch 的每个 Work 必须声明至少一条验收检查，应用层仍在 pin/commit 前拒绝不可验收任务。Pi SDK 派发参数校验错误在同一模型运行中只允许一次纠正，第二次错误立即停止；缺少或空验收检查映射为稳定原因码 work_acceptance_checks_required。执行层同类拒绝也只允许一次补齐，不默认添加 BODY_PRESENT 或要求用户修复内部参数。BODY_PRESENT 只验证返回正文，远端文档更新必须在任务指令中要求完成证据。最终派发拒绝后，无 Work、无本轮已提交回答且因副作用标记收为 CONSUMED 的原始目标必须持久化安全失败原因和回合尝试数，复用现有继续入口清除失败并恢复；不自动重放整轮，不覆盖运行 Work、取消、问题卡或派生输入的生命周期。回归须覆盖实际 SDK 的缺失与空数组校验、同轮纠正只提交一次 Work/outbox、重复错误终止、继续后纠正额度重置、失败事实幂等，以及已有副作用时不自动重派。

搭档标识纠正映射 AC-14/33/46/51/53。工具返回失败 Work 的 key、原始原因及当前候选的稳定 ID。每个 Work key 在同一 Turn 内最多纠正两次，整个 Turn 最多纠正 32 次。重提完整依赖计划，所有搭档通过校验后才原子提交。纠正耗尽保留具体失败原因。提交开始后的错误按可能已有副作用处理。覆盖见 `joi-dispatch-acceptance.test.ts` 和 `sqlite-joi-inbox-clarify.test.ts`。

2026-10-13 区外输入读取映射 AC-14/AC-33/AC-46/AC-53，遵循 ADR 0024 并取代 2026-08-20 的 read 目录范围条款：本地搭档拥有读取工具时，可在主机文件权限允许的范围内读取工作目录外的日志、参考仓库、用户目录及所选 Skill；joi 不得仅因输入路径在绑定目录外要求用户复制文件、粘贴内容、扩大权限或更换目录，应保留绑定并将输入路径写入搭档指令。只有实际文件缺失、读取被拒或工具不可用才作为访问阻塞。joi 系统提示词、工具说明、Pi 临时及常驻执行（含纯只读搭档）、兼容 runner 必须区分输入读取与输出写入；无文件工具的运行不得承诺读取。文件交付与 FILE_EXISTS/FILE_CONTAINS_EXACT 验收仍位于分配工作目录内，用户绑定、写入守卫、工具白名单、主 joi 无文件工具及凭据/私网授权规则保持有效。回归覆盖实际 Pi 请求收到区外读取许可、临时外部文件被读取、纯只读运行继续禁写，以及现有越界写拒绝。

2026-10-13 总结停滞恢复映射 AC-43/AC-48/AC-14/AC-46/AC-53/AC-67：执行和完成工具逐字复制需求更新回执的 revision，不能使用 sourceRevision/processedSourceRevision 或推测递增。每工具每 Turn 的一次需求前置整理提示与一次参数纠正额度独立；重复前置错误或重复参数错误终止，不放宽版本校验、不自动改参数。派发最终拒绝且原始目标只有已取消历史 Work、没有活动 Work/run/Turn、派生待处理输入、有效结果或本轮完成证据时，保守副作用标记仍防止自动重放，并记录幂等失败回执。首页读取同类历史遗留目标时只读投影 FAILED 与安全通用原因，保留 Work/Agent 计数、归档和现有继续入口，不迁移真实任务或自动续跑；只有完成/失败 Work 或结果待综合才构成 FINALIZING。活动编排、已有有效回答/结果、问题门禁及取消的生命周期不被覆盖。

2026-10-19 需求整理失败收敛（AC-43/48/53/67）：定时或用户补充使需求来源进度落后时，历史结果不能代表当前完成。原目标回合失败且没有活动 Work/run/Turn、待处理派生输入、问题门禁或当前回答时，持久记录幂等失败回执；历史完成/失败 Work 和旧结果不得阻止这条失败收敛。对已存在的同类静止目标，首页只读投影 FAILED 与安全恢复提示，不再无限展示 FINALIZING。显式继续保留历史成果、清除失败标记并进入安排状态，仍须先完成需求整理，不自动重放历史工作或跳过双版本门禁。回归见 `joi-pending-requirements-failure.test.ts`，覆盖失败回执、重复失败、历史只读投影、继续及活动回合/队列/工作/问题/已处理来源的排除。

2026-10-19 摘要触发预算增量（AC-43/48/53/67）：128K/64K 软预算按可摘要的序列化历史计数，固定系统策略、必要要求、工具定义与替换式背景不触发历史摘要；上述固定内容仍完整计入模型实际窗口和请求容量检查。主 joi 的回合边界和 Pi 请求边界采用相同计数原则。固定上下文超过 128K、历史很短且真实窗口充足时不调用摘要模型；长历史仍压缩，原文仍可回读。回归见 `pi-history-budget.test.ts`。

## 2026-10-19 现有流程的交接、压缩复用与增量读取（AC-43/48/53/67、AC-EVO-01/03/04）

- 搭档在正常最终输出中交付完整正文和私有语义交接；320 字符展示预览独立。Pi、Claude、Codex 和 A2A 均保留验收、权限和原线程恢复；旧输出缺交接时显式回读正文，不重跑 Work。
- 目标综合复用现有结果/需求版本、outcome 和 history。保存需求与证据引用、结论、冲突和缺口；只注入有界变化页，省略首屏时从首游标补读，较大交接和状态可分页获取。声明的证据必须属于本目标和结果版本；验收、执行时冻结的需求版本及适用范围决定引用是否已验证，模型自述不能提升验收。
- 同版本自动去重保留显式重试出口：独立恢复代次与综合 owner 保证每次重试只更新当前结论，不覆盖首次历史、不重跑完成 Work。活动回合、派生输入或 Work 拒绝并发重试；harness 扫描及写入均排除旧代次结论和未完成综合。
- 相同历史范围的请求检查点直接持久保存，恢复后不重复摘要；任务锚、完整工具交换和原文回读保留。失败、空白或超容量摘要不得覆盖有效检查点。会话历史固定快照分页，归档迁出 metadata，不变保存零写入、追加只写变化。
- Work 清单及前置守卫在 SQL 层过滤分页，证据索引只读取有界元数据；历史 10/100/1000、固定新增 3 条时，初始综合输入保持既有 24K/40K/60K 预算且不注入历史正文。旧数字游标与原生完整证据文件兼容。
- Pi 执行侧按需读取有界候选及显式/依赖证据，全部历史正文和结论通过绑定目标/工作台的现有分页工具访问；仅取路径的验收跳过证据构建。无关历史扩至 1000 条不得导致启动加载全部正文；原生及 A2A 的完整包模式保留。
- 记忆刷新按累计水位和稳定结果去重，40 条逐次记录只刷新 6 次；模型只读取每批增量。刷新使用现有 outbox 的单并发后台执行、空闲让行、租约续期和持久退避，根循环不等待模型。
- 紧急停止同时取消在途记忆推理、停止领取新刷新，取消不覆盖摘要或推进水位，队列可在重启后恢复。原生无效结构化交接保留有效 SDK 正文；A2A 完成态的投递恢复只读取已有 Task 产物，不重新派发。
- 受限进化只从匹配模型、父策略、评测版本及当前失败场景的执行对照提取和选择经验。无依据不记录；调用数与 Token 同时计入重试、中断和恢复成本。保留声明式策略、封存评测、灰度及回退，不改变代码或权限。
- 固定门禁、逐模块复盘及验证范围见 `docs/flow-efficiency-validation.md`；所有测试仅使用合成数据和临时环境。

## 2026-10-19 综合失败与不充分产出收敛（AC-43/48/53/67）

- 当前综合输入达到失败上限时保留持久失败事实；首页在无活动执行、回合、待处理子输入和当前 outcome 时显示目标级 FAILED、安全原因和实际尝试次数，不改写原始目标、完成 Work 或历史结果。旧综合输入不得遮盖新结果、当前完成、取消或用户问题。
- 自动恢复扫描和事务写入都排除已暂停的综合，并重新核验结果版本、目标取消/失败、用户问题与活动 Work/Turn。未暂停且遗漏的综合仍可恢复。用户显式继续无补充的失败综合只重新安排当前综合输入，保留证据并清除其失败标记，不重新派发完成 Work。
- 综合纠正与普通执行纠正分离，最多一次结项纠正。已有证据足够时直接完整交付；模型可真实调用 turn_complete，或以严格首行 `[joi synthesis outcome=RESULT_SYNTHESIZED|RESULT_CONTINUE|RESULT_BLOCKED]` 加非空交付正文明确提交文字结论。文字结论仅用于没有已提交副作用的综合；不证明工具能力，也不绕过版本、需求、用户门禁、有效完成 Work 和活动执行检查。普通文字、工具标记或无正文不得冒充结项。协议纠正耗尽后停止本批自动重试，网络等暂时故障仍按原预算退避。
- 搭档保留了实际正文或产物但验收未通过时，新增可选 resultAssessment=INSUFFICIENT，桌面和手机显示“不充分”，内容仍可阅读。空产出、执行错误和非权威/迟到结果不得借此降级。底层 FAILED 与验收事实保留，未核验产出不得充当成功证据。

## 2026-10-15 工作台明确归属与双端选择（AC-14/33/46/47）

- 未绑定的新输入仅在路由明确判定唯一同项目或同职责范围时自动复用。关键词相似只用于候选排序，有效 ID 本身不足以授权自动归属。
- 无匹配、歧义、无效结构修复失败及新建建议进入持久的工作台选择；无工作台时同样等待确认，不自动创建通用工作台。生成草案仅包含名称、工程标签和范围，允许保留项目名，不截断原任务充当名称。
- 桌面与 Android 自动打开选择框；关闭保留待选状态并提供重开入口，同一问题不因轮询重复弹出。新建区域提供两个预备方案，优先使用当前任务的持久草案，并补充按任务范围排序的可复用方案；无草案时准备两个方案。每个方案展示名称与范围，点击直接原子创建、绑定并继续，不要求填写名称、工程或范围；确认前不派发 Work。首页手动选台只对本次发送生效，失败保留、成功清除；同目标继续与内部恢复保持原归属。
- 创建并绑定在同一数据库事务中验证问题版本和稳定幂等键；失败回滚，无重复工作台或孤立绑定。两端并发确认、重试和服务重建须保持相同结果，旧问题不得改变当前归属。新增可选草案字段及 workbench.choice.v1 能力，旧端继续使用兼容入口。
- 验证入口：workbench-assignment.test.ts、workbench-choice.test.ts、workbench-choice-dialog.test.tsx、joi-home-single-entry.test.tsx，以及 Android workbench_choice_test.dart、remote_session_test.dart。

2026-10-15 工作台选择增量（AC-14/33/46/47/57）：桌面与Android取消工作台归属澄清中的手动新建表单，已有工作台仍可搜索和复用。两个预备创建方案不随已有列表搜索消失；同一问题的方案及重试幂等键稳定，提交期间禁止重复操作，旧主机不支持创建时不显示创建方案，兼容未绑定的旧回执可选择已创建工作台继续。两端使用相同候选规则，创建与绑定保留问题版本和事务门禁。

2026-10-15 工作台初始化入口调整（AC-14/33/46/47/57）：新建区域固定为一个自动生成方案和一个手动新建入口。自动方案优先当前任务的持久草案，否则选择最匹配的可复用范围，点击原子创建、绑定并继续；手动入口只打开空白表单，用户填写名称、工程、范围后才创建。返回选择和失败重试保留填写内容，手动与自动使用独立稳定幂等标识，提交期间禁用重复操作；双端与旧主机兼容规则保持一致。此条取代双自动预备方案要求。

## 2026-10-29 派发失败与持久恢复证明（AC-46/53/64/66/67）

- 2026-11-10 执行前参数拒绝：已注册且无可执行参数预处理的工具，只有宿主确认本次调用未通过 Pi 的校验后、执行前屏障，才可标记可信无执行拒绝。不得从错误文字、模型声明或单独的 `isError` 推断；同一调用标识通过屏障后不再获得该证明。业务处理、需求检查点、参数预处理、未结束调用及历史未知副作用仍保守。真实 SDK 与临时 SQLite 回归须证明错误工具未执行、复核最多自动重核一次、再次失败进入原有显式重试入口，并且不创建 Work 或派发计划。
- work_dispatch 的 SDK 错误不代表未提交。只有宿主确认发生在进入持久化提交之前、且没有创建问题等其他副作用的拒绝，才可提供可信无提交回执。
- 提交开始后、提交结果未知及执行后的需求检查点异常，均保留副作用保护和会话记录；不得仅由 SDK isError 清除保护或允许换源重放。
- 失败收尾与独立恢复证明同事务持久化；运行中副作用高水位不降低，旧回合不回填。确认无提交的失败可重新排队，历史未知、副作用已提交、取消、当前问题及版本门禁仍优先。
- 非终止的内部参数纠正不算已提交派发；评审中的可信无提交拒绝仍走同一身份至多一次的自动重核，不直接进入无限普通重排。
- 临时 SQLite 与真实 Pi SDK 回归覆盖提交前拒绝、提交边界、后置检查点、未知 SDK 错误及历史不确定状态；测试既检查会话回滚，也检查输入是否真的重排。

## 2026-10-28 内部复核中断与恢复（AC-46/53/64/66/67）

- 普通目标、综合和评审不暴露仅用于匹配恢复回合的 goal_resume。明确无修改的恢复事务拒绝由可信工具回执证明，不从模型正文推断。
- 不改变已有副作用标记。已收尾的失败评审可同事务记录独立安全证明，仅覆盖已完成的查询、地图事实和确定无执行拒绝；未结束、崩溃、未知及外部动作保持保守，旧数据不回填证明。
- 当前版本、结果、路径及门禁均满足时，同一评审身份最多自动重核一次；失败次数在重启后保留，写入重验预算和副作用事实。协议失败由评审恢复路径接管，不能与调度退避形成无限重试，不重派已完成 Work。
- 桌面与 Android 将此状态标为“复核中断”，主操作为“重试复核”；补充要求默认折叠为可选，不以“需要你”或空白回答框要求用户猜测缺失信息。真正用户问题继续展示具体提问并等待回答。
- 回归使用临时 SQLite、合成工具和双端投影，覆盖错误回合工具、事务拒绝、进行中无证明、未知外部动作、重试上限与竞争、旧门禁和真实提问。
- 复核恢复扫描及写入重验必须等待所有终态 Work 的权威、非迟到 `COMPLETED/FAILED/UNKNOWN` 结果进入目标结果集，不能用旧综合结论提前隔离或清图。失败结果入账后交由新版本综合判断安全补充工作或真实阻塞；`UNKNOWN` 和已有副作用仍不得直接重放。

## 2026-10-21 首次安装与首次派发（AC-34/56/58、AC-14/46/53/54）

- 初次安装、升级和重试只创建缺失的成员。保留已改名、停用、删除的成员状态。目录读取失败可重试，模型源或引擎读取故障不阻断搭档显示。
- MANAGED 绑定通过派发准备并验证共享工作台根目录及独立 Work 子目录，不因后台工作台目录 PROVISIONING/FAILED 要求用户手动选择目录；用户明确路径和 BOUND 目录保护保持有效，实际目录不可创建时在启动前结构化失败。
- 首次工作台归属后原输入能首次派发。已有目标从归属澄清恢复时，同目标恢复 Turn 仍可派发。migration 082 约束恢复输入、Turn 与原目标必须属于同一工作台，并拒绝跨目标和跨工作台的插入或更新。升级不生成虚构 Turn、不重放历史任务。
- 回归覆盖临时 SQLite 的完整安装、部分安装重试、创建绑定、真实 Pi SDK 工具序列、冷启动派发及验收完成、目录不可写、重复投递、旧库升级和归属隔离；Electron 页面覆盖安装后原页面目录立即可见。派发参数连续错误后的显式继续仍由既有恢复回归保护，不扩大纠正额度或副作用权限。

## 2026-11-12 对话活动与编码工具策略（CHAT-27–29）

- CHAT-27：上下文与思考活动保存在对话轮次，位于工具活动区；没有估算值时不显示估算占位。子代理采用图标按钮与 `aria-pressed`，配置项顺序为附件、网络、搭档、Skills、子代理、设置。展开状态、工具配对和正文顺序在流式更新中稳定，复制正文不含活动元数据。
- CHAT-28：Pi 的宿主工具指引按实际启用能力投影到最终 SDK 请求；内容检索、文件匹配、目录列表、范围阅读优先用 grep/find/ls/read。ALL、CUSTOM、READ 权限、会话恢复和路由变化均不扩大工具白名单。bash 继续承担构建、测试、脚本和必要复杂管道。
- CHAT-29：展示思考阶段状态、已观察耗时和供应商明确公开的摘要。Pi SDK 的思考事件仅提供阶段状态与耗时，旧 Pi 历史读取也仅公开这些信息。原始推理、签名和 redacted 内容不进入公共历史、HTTP、SSE 或诊断。公开摘要最多 2048 字符并标明省略，取消/失败保留已发生事实；活动不进入模型历史导入或答案复制。继续使用对话 entries_json，无数据库迁移。

## 2026-11-12 对话 Pi 扩展列表（CHAT-30–32）

- CHAT-30：工具栏以扩展列表替代独立子代理按钮，统一开关子代理、Agent Browser 与 CC Safety Net；扩展入口使用拼图图标，与大模型网络图标区分；设置仍为最后的配置入口。列表适配键盘、明暗主题与窄窗口，每条对话独立保存选择，恢复后继续生效。新扩展默认关闭，原有子代理默认开启；原生搭档不加载 Pi 扩展。
- CHAT-31：只接受已预置、固定版本的扩展，不发现或安装任意用户包。实际模型请求与执行工具符合所选扩展及搭档工具白名单；工作台读写权限、取消、工具配对、原始历史与 outbox 身份继续有效。浏览器程序缺失明确报告；普通测试使用替身，显式原生测试只访问合成页面和临时 profile。
- CHAT-32：CC Safety Net 开启时在工具执行前检查命令与敏感文件访问，关闭后不加载防护；扩展不能绕过宿主权限。浏览器资源在执行结束或取消时收尾；未知副作用中断后不自动重放。

## 2026-11-12 本机 Agent Browser 替换（CHAT-33–35）

- CHAT-33：扩展列表用 Agent Browser 替换 Browser Loop，固定上游版本，移除 Kernel 依赖与凭据要求。本机浏览器能够访问 localhost；实际 SDK 工具仍受所选扩展、CUSTOM 白名单和工作台 WRITE 租约约束。旧选择可回读且明确禁用已移除能力，不修改历史正文或重放旧动作。
- CHAT-34：每次已获准执行使用独立浏览器身份、临时用户目录和固定受控配置，不读取个人浏览器 profile、自动发现配置或继承供应商密钥。只暴露已审阅的浏览器命令参数；截图存入自有临时目录并以内联图片返回。输出有界，命令和诊断错误不泄露环境凭据或本机路径。
- CHAT-35：结束、失败、取消与父子任务收尾异常均等待自有浏览器关闭；超时或取消后的未知动作不自动重试。回归覆盖关闭开关、跨执行隔离、恶意参数、输出超限、错误清理以及 localhost 页面交互、截图、控制台和网络观察；真实浏览器测试使用合成页面与临时目录，不读取真实 userData。

## 2026-11-12 思考活动降噪（CHAT-36）

- CHAT-36：每轮仅显示最后一条思考状态，即使阶段分布于不同正文与工具组，也不逐条列出历史阶段。展开该活动可查看供应商明确公开的摘要；详情超过 1200 个 Unicode 码点时缩略并标明省略，不拆开代理对。最新阶段更新保持同一活动组的展开状态；没有摘要时显示状态与已观察耗时。完整执行历史、工具配对与正文顺序继续保留。

## 2026-11-12 对话说明文字与开关规格（CHAT-37）

- CHAT-37：扩展列表只显示扩展名称与开关，不显示功能说明；导入历史缺少私有工具记录的说明不进入界面，内部历史完整性标记继续保留。三个开关统一为 32×18px 轨道、12px 圆点，清除输入框内外边距，圆点在两端垂直居中。明暗主题和窄窗口保持同一规格，标签点击、键盘焦点、默认状态与每条对话独立保存选择继续有效。

## 2026-11-12 用户消息气泡自适应（CHAT-38）

- CHAT-38：用户消息气泡按正文宽度收缩并保持右对齐，短消息不撑满可用宽度；长消息在桌面端 88%、窄窗口 94% 的既有最大宽度内换行。

## 2026-11-12 对话复制图标（CHAT-39）

- CHAT-39：答复复制按钮使用 28×28px 容器和 16×16px 图标，清除默认内边距，复制图标与成功勾号在按钮内保持居中。

## 2026-11-12 Pi 分段耗时观测（CHAT-40）

- CHAT-40：现有 JSONL 诊断以关联标识区分模型请求、首个消费事件、流消费完成、工具生命周期及 SDK 执行耗时、上下文准备、会话保存和展示回调。未完成阶段有开始记录；流式展示回调仅记录慢调用及有界汇总。使用单调时钟，不记录参数、结果、正文、路径、推理或凭据；诊断失败不改变执行、权限、持久化顺序或取消行为。合成 SDK 回归验证分段与脱敏，真实会话归因等待复现日志。

## 2026-11-12 工具精简与浏览器默认权限（CHAT-41–42）

- CHAT-41：移除代码 Wiki 扩展、十个协议工具、工作流提示词、界面入口、文案和直接依赖。新请求拒绝已移除的扩展标识，旧对话恢复只保留当前支持的选择，不重放历史动作；已有搭档的过期工具项不进入模型请求或保存后的权限列表。
- CHAT-42：Agent Browser 的 21 个工具保留独立职责和底层白名单；新建搭档和已有 ALL 默认策略均不自动启用浏览器。显式开启后才授权浏览器，实际执行继续要求对话扩展开关和搭档权限同时允许。工具名完整换行显示；回归使用临时目录、合成模型和浏览器进程替身。

## 2026-11-12 浏览器工具整组开关（CHAT-43）

- CHAT-43：搭档工具权限中所有 `browser_*` 合并为一个 Agent Browser 开关，默认关闭。开启保存全部可用浏览器工具，关闭全部移除；基础工具保持独立选择，“全部开启”“全部关闭”和引擎切换同步整组状态。恢复完整授权时开关开启，旧的部分浏览器授权按关闭显示，保存时清除部分选择，不自动扩权；目录读取失败仍保留原配置。权限计数按一个浏览器组选项计算。开关支持标签点击、键盘、明暗主题与窄窗口，不修改运行时逐项白名单和工作台权限门禁。

## 2026-11-11 普通对话模式（CHAT-01–10）

- 通过的原型进入正式实现，验收条件见 [普通对话](21-normal-conversations.md)，执行与安全边界见 [ADR 0032](adr/0032-normal-conversations.md)。
- 对话是显式用户驱动的单轮执行入口，独立保存历史；首次发送固定工作台，每轮保留网络、搭档和 Skills 快照。它不新增自动调度者，也不向主界面暴露任务拆分。
- 沿用现有搭档引擎、模型网络就绪检查、附件存储、工作区读写租约、有效记忆和已验证方法。文件与 Git 仅在桌面端使用；显式 Git 写操作通过持久队列执行，中断后不自动重放。

2026-11-11 连续对话与上下文补齐映射 CHAT-18–26：独立持久会话保留完整可用原文、附件引用及检查点；原生 SDK 接收必要上下文并继续管理自身线程。Pi SDK 会话复用 Joi 压缩策略，摘要无净收益不采纳，失败保护遵循下述 SUM-01–12 与 ADR 0034，最终请求统一核算提示、工具、锚点和省略提示，必要内容超容量时明确失败。锁定 Joi SDK 0.2.0，使用内置子代理角色，以稳定 outbox 身份启动继承模型、工作台和权限的子任务，父执行等待收尾；中断未知效果不自动重放。桌面展示安全字数估算、压缩和子任务状态，历史分页及变更游标均绑定当前对话。验收及限制见 ADR 0033 与 `docs/conversation-context-validation.md`；字符节省不代表 token 或回答质量收益。

## 2026-11-12 Pi 摘要优化（SUM-01–12）

- [优化方案](pi-summary-optimization-plan.md) 定义 SUM-01–12；[ADR 0034](adr/0034-background-summary-policy.md) 记录单一摘要拥有者、后台软摘要、有界硬等待和持久化冷却的取舍。
- 共享 helper 严格校验完成状态，输出额度由模型能力与完整摘要请求余量决定，移除固定 8000 tokens 上限；8000 字符只作为摘要压缩目标。安全指标区分生成、接受、等待及取消收尾。
- 主 Joi 与 Partner 复用会话内单飞、30/120/300 秒冷却及增量前缀覆盖；软触发继续完整历史，硬容量最多等待 5 秒，失败保留原文、旧检查点、当前任务及最新完整工具交换，不重放业务动作。固定质量门禁和真实对话复测的证据分别记录。

## 2026-11-13 跨平台锁文件校验（CI-01）

- CI-01：Node 24 的 Windows/macOS 质量门禁必须使用同一份完整锁文件通过 `npm ci`，包含可选 WASM 包的 peer 依赖。修复缺项时保留已有依赖版本、平台包和完整性校验值；不以现有 `node_modules` 或旧版 npm 的成功代替干净安装证据。
- [首轮 CI](https://github.com/LChJo/Joi/actions/runs/43278104017) 在两端均报告缺少 `@emnapi/runtime@1.11.3`。仅复制 `package.json` 与 `package-lock.json` 到临时空目录，以 npm 11.19.1 执行 `npm ci --ignore-scripts --dry-run --no-audit --no-fund` 可复现；补全生成的缺失条目后，同一命令退出码为 0。该检查不运行安装脚本，完整安装、桌面构建、测试与打包继续由双平台 CI 验证。

## 2026-11-13 Unix 浏览器 IPC（CI-02、CHAT-35）

- CI-02：浏览器 daemon 与每条命令共享本次执行的私有 cwd，Unix socket 使用相对该目录的短名称。长或含 UTF-8 字符的临时目录必须能够启动；成功关闭和启动失败均清理拥有的目录与进程，配置、profile、PID 校验和取消语义沿用当前隔离边界。
- [第二轮 macOS CI](https://github.com/LChJo/Joi/actions/runs/43279775215) 的六项浏览器契约在启动阶段失败。Node 24.22.2 的 Unix 隔离复现中，短目录通过、197 字节的绝对 socket 路径失败；相对私有 cwd 后两者均通过，Windows 浏览器契约 10 项通过。回归使用合成 daemon 验证真实 IPC 与清理；真实 Chrome 验收仍使用独立原生冒烟流程。依据：[Node IPC 字节长度限制](https://nodejs.org/docs/latest-v24.x/api/net.html#identifying-paths-for-ipc-connections)、[Agent Browser 0.42.0 socket 目录解析](https://github.com/vercel-labs/agent-browser/blob/v0.42.0/cli/src/connection.rs#L107)。

## 2026-11-13 持久化集成测试预算（CI-03）

- CI-03：普通对话的 501 轮持久化回归与工作台产物打开回归在 CI 中使用 60 秒的单例上限，容纳共享 runner 的磁盘调度延迟；本地及其他用例保留现有上限。事务数量、落盘策略、隔离目录、业务及隐私断言和 90% 覆盖率门槛保持有效。

- [第三轮 Windows CI](https://github.com/LChJo/Joi/actions/runs/43286757654) 的两项回归仅因 20 秒及 15 秒上限失败，记录耗时均约 22 秒；同轮 macOS 全部门禁通过。临时诊断在创建一次性 fixture 前注入 21 秒延迟，原预算下两项均稳定超时；该探针仅验证有限等待预算，不作为生产性能证据。最终结果以修订后的双平台完整 CI 为准。

## 2026-11-14 跨端普通对话（CHAT-46、AC-57）

- 网页通过既有登录与 `/api/v1` 读取和继续同一对话；手机浏览器支持 320px、390px 与横屏，缩窄时自动收起历史遮罩。非桌面会话不显示本机工作区/Git入口。
- Android 通过 `conversations.v1` 能力和明确的 `conversation.*` 白名单复用同一对话服务、持久身份与分页，不引入独立执行链；支持历史、选择、发送、停止、标题与归档生命周期，未确认发送复用请求身份。命令不允许路径、模型覆盖、凭据或任意 HTTP/文件/设置调用。
- 回归覆盖加密传输、分片边界与设备游标隔离、受限 API 映射、共享 React 界面、无桌面桥接的浏览器尺寸及 Flutter 草稿/增量/停止；Android 真机网络验收与自动化验证分开记录。详见 [CHAT-46](21-normal-conversations.md)、[ADR 0013](adr/0013-native-iroh-remote-control.md) 和 [手机端手测](13-native-android-remote-manual-test.md)。

## 2026-11-15 CI 桌面安装包（CI-04）

- CI-04：只读版本规划确认 `main` 稳定版本高于 GitHub Latest（或首次发布）后，Windows/macOS 质量门禁通过才在各自 runner 上调用 `package:win` / `package:mac`，执行生产构建、包内容审计并生成 NSIS `.exe` / `.dmg`；不以解包目录替代安装包。
- Windows CI 的单用例总预算为 30 秒，覆盖临时 SQLite、文件系统准备与收尾；其他 CI 平台保留 15 秒，本地默认 5 秒。十万行活动分页测试的实际查询仍须小于 1 秒，业务断言、覆盖率门槛和双平台质量门禁保持有效。
- push、pull request 和手动 `workflow_dispatch` 均可运行。安装包分别上传为 `joi-windows` / `joi-macos` Actions Artifacts，保留 14 天；缺少对应安装包时上传步骤失败。
- 同版本、降版本、所有 PR 及其他分支的 push/手动运行保留安装依赖、国际化、类型、lint、生产构建、覆盖率和 Electron E2E 门禁，跳过安装包生成与上传，不更新 GitHub Release；手动触发不能绕过版本门禁。
- CI 关闭签名身份自动发现，不依赖发布密钥；正式 Windows 签名与 macOS 签名/公证继续作为单独发布验收。工作流语法及 `ci-packaging-contract.test.ts` 覆盖触发、平台/目标映射、质量门禁顺序和可下载产物；托管 runner 上的真实执行结果单独记录。
- 安装包生成命令始终显式传入 `--publish never`，禁止 electron-builder 根据 CI 环境隐式发布 GitHub Release 或要求 `GH_TOKEN`；上传由 Actions Artifacts 步骤负责。`package-command.test.ts` 通过真实打包入口和隔离工具替身验证构建、审计、目标和发布策略的命令边界。

## 2026-11-15 版本化桌面 Release（CI-05）

- CI-05：仅 `main` 的 push/手动运行、版本规划确认升级且 Windows、macOS 全部门禁及安装包上传成功后，独立发布任务下载同一次运行的两个安装包。PR 与其他分支不发布；仅发布任务拥有 `contents: write`，使用自动 `GITHUB_TOKEN`，打包进程继续禁止隐式发布。
- 桌面版本由 `package.json` 与锁文件根版本共同维护，版本 `0.1.4` 对应发布标签 `v0.1.4`。两个安装包须非空且版本匹配；草稿上传 `.exe`、`.dmg`、`SHA256SUMS.txt` 全部确认后才能公开并设为 Latest。任一上传失败不得公开不完整版本。
- 已公开版本保持不变，新版本需要升级版本号；中断草稿只允许同一提交恢复，不移动已有标签或混用其他提交的安装包。发布任务串行执行，不能取消正在上传的任务。自动化契约覆盖门禁、权限、草稿与发布顺序、失败、重复执行及版本冲突；真实双平台打包和 Release 附件另行验证。签名/公证状态须在 Release 中明确披露。
- 2026-11-16 版本门禁与说明增量沿用 CI-04/CI-05：包与锁文件三处版本必须一致，稳定版本按 major/minor/patch 数值比较；Latest 查询异常或标签格式不可识别时拒绝规划发布。串行发布前再次比较 Latest，避免较早 CI 覆盖更高版本。以此前 Latest 标签为起点、当前提交为终点生成版本说明，首次发布不指定前一标签；生成失败或正文为空不得创建或公开 Release。恢复同提交草稿时补齐说明，已公开版本保持不变。回归见 `desktop-release-plan.test.ts`、`ci-packaging-contract.test.ts` 与 `desktop-release.test.ts`。
- 本地 Android 打包验收沿用 CI-05 的稳定版本约定：根 `package.json` 同时决定 APK 的 `versionName` 与文件名，`pubspec.yaml` 的构建号保持递增。打包命令回归覆盖版本传递与产物命名，真实 APK 以安装清单和签名校验为准。

## 2026-11-15 搭档就绪与路径事实一致性（AC-07/14/44/48/53）

- Windows 运行时 Worker 按不区分大小写的变量名读取 PATH 与 PATHEXT，识别本机 Claude Code/Codex CLI；保持用户安装优先和应用自带 node_modules/.bin 排除规则，不以检测代替认证或真实模型调用。
- Pi 搭档显式绑定的模型源须在新派发 pin 时仍为 READY；不存在、禁用或未就绪时，在持久化工作计划前拒绝。目录保留搭档及其不可变 revision，并投影 ACTION_REQUIRED；编排候选仅包含 ACTIVE 且不需要修复配置的搭档。模型源恢复 READY 后不必改写搭档 revision 即可派发。目录读取模型源失败不得隐藏搭档列表，原生 CLI 搭档不依赖 Pi 模型源。
- 同目标、同 Work 的显式路径规划复用已有路径身份；终态 Work 的路径直接关闭。无 Work 的同名路径仍为独立事实。历史重复 Work 路径在详情分页和概览计数前按最深、最新及稳定标识选取一条，不删除原始路径与引用。
- Work 恢复至活动状态且更新时间晚于路径关闭时，ACTIVE 地图中未由决策结案的关联路径重新开放；OUT_OF_SCOPE 路径与 CLEARED 地图保留原状态。重复同步不重复创建路径或重放 Work。
- 回归使用真实 Worker、假 CLI 文件及临时 SQLite，覆盖变量大小写、模型源状态变化、两种建图顺序、终态/恢复、历史重复分页和排除状态；真实账户认证及发布安装包另行验收。

## 2026-11-16 方法学习协议预检与故障范围（AC-EVO-03/05）

- 协议预检只暴露隔离的证据读取与完成工具，接受不同证据读取顺序；预检验证结构与证据前置条件，答案质量留给开发和独立评测评分。未知工具、非法参数和证据前置条件失败使用独立固定分型。
- 首次协议失败提供固定纠正提示，连续两次只拒绝当前实验，保留全部调用消费和失败审计；不暂停全局学习或其他工作台，不通过恢复按钮复活失败实验。原缺陷证据仍可用于次日自动预检，显式新评测也受共享预算与单槽位约束，每日自动实验上限防止即时付费循环。
- 验收使用临时 SQLite 与模型替身，覆盖合法读取顺序、预检与质量评分分离、失败分型、日限额、次日恢复和显式新实验。真实模型的协议表现、自动切源及安装版本仍需另行验收；不以源码修复宣称运行中的旧安装版已更新。

## 2026-11-16 模型输出上限遵循配置（AC-24/55/65）

- 常规对话、搭档、进化、工作台路由/命名及模型源探测均申请模型配置解析后的有效最大输出值；探测重试保持相同上限，不能用固定的小 token 数替代配置，也不能因任务看似简短而截断模型输出。
- 显式配置覆盖预设和未配置时的默认值。供应商明确返回的实际硬上限继续生效；输入占用后的剩余上下文容量允许缩减请求输出额度。摘要任务在完整输入及历史检查点计入上下文后使用可用额度，不额外设置无依据的小上限。
- 回归覆盖进化与路由请求参数、真实 Pi 模拟 transport 的探测请求及重试、配置/供应商限制优先级和摘要上下文容量约束；不通过真实供应商付费调用验证此项静态配置规则。

## 2026-11-16 综合纠正与持久恢复（AC-43/48/53/67、AC-24/55/65）

- 综合纠正的耗尽状态与实际拒绝原因独立传递。引用或格式无效，以及当前需求下的证据覆盖不足，允许在无副作用时进行一次只读恢复。恢复可以用已有 Work 提交通过原校验的完整汇报，也可按具体缺口提交续跑或阻塞。恢复仍无法提交时，已确认的覆盖不足形成阻塞说明，其他验证失败保留具体原因。桌面和配对浏览器的任务卡将安全原因、已完成 Work 数和对应处理方式置于诊断编号之前，兼容旧的通用纠正耗尽编号（WEB-05）。
- AC-43/48/53/66/67 延续门禁。只读综合恢复仍未形成有效结论时，依配置顺序使用尚未尝试且就绪的模型；每个来源在同一回合只尝试一次换源。若最新校验发现需求待处理或已过期，本回合保留该校验失败并停止，已有覆盖判定不能授权换源或提交。来源级鉴权、余额、配置和访问问题允许切换至其他就绪来源，策略拒绝、已提交输出及可能的外部副作用继续受现有约束。Pi 持久回执按回合、阶段、来源和模型版本匹配。备用模型通过原有校验提交续跑或结论后，由现有 Wayfinder 评审消费；收尾写入失败只记录安全阶段和数值 SQLite 错误码。
- 综合 `turn_complete` 是完成声明；最终 outcome 事务提交前不构成外部副作用。工具提交前只读核验私有综合状态和真实证据引用，首次错误反馈给模型纠正，再次错误结束本次纠正；协调器在提交前另做核验，并为旧工具适配器提供最多一次同回合纠正。最终事务仍严格检查版本、需求、用户门禁及证据，拒绝草稿不能成为交付结果。
- 普通调度、重启后的待办读取与孤立综合恢复使用一致的停止分类。纠正耗尽及不可通过原样请求修复的鉴权、余额、配置、访问或策略故障停止本批自动尝试；网络、限流及服务暂态故障使用持久退避和最多八次失败预算。首次退避 30 秒，随后指数增长，上限 10 分钟。安全、无执行者的遗漏综合在下一次约 10 秒扫描时接回，不另加固定 10 分钟冷却。
- 扫描和恢复事务均重新核验取消、当前结果、用户问题、活动 Work/Turn、失败预算、重试截止时间及执行者记录的副作用/可信无执行证明。未知外部副作用不得自动重放，已完成 Work 不重新派发。内部纠正失败显示系统失败，不伪造成需要用户回答的问题。
- 主 Joi 保留 Pi 流错误的内部安全类别，原始供应商错误正文不进入公开错误或诊断。模型/地区访问受限可在无副作用时选用已配置、就绪且通过新鲜度检查的后续来源；综合未提交的文字草稿不阻止安全换源。明确的内容策略拒绝优先于模型访问分类且不触发换源；鉴权、余额和配置问题停止重复请求，显式来源约束和已有权限边界保持有效。
- 桌面和配对浏览器依据可选 `recovery` 投影区分等待总结、等待自动重试与真实活动综合；重试等待显示持久尝试次数与截止时间，活动回合接管后消除等待提示。不可重放或预算耗尽的当前综合显示 FAILED，不再无限显示正在总结。
- AC-10/43/48：独立目标的总结可在同一工作台并发，最多同时运行四个总结回合，普通输入与复查沿用独立的串行执行槽。同一目标的总结、复查与续跑互斥直到回合真正结束；等待模型、持久退避、取消和版本门禁继续按目标生效。回归见 `joi-task-component.test.ts` 与 `joi-actor-tick.test.ts`。
- 最终交付的流式累积、规范化与持久化不再套用固定字符截断。完整正文执行凭据掩码与空白规范化，保留原始路径。上下文和列表的有界预览不能代替最终交付正文。
- AC-40/48/61、CHAT-08 的桌面路径展示。对话、最终回答和历史结果正文完整显示原文中的绝对路径，产物列表保持短名称。带工作区的桌面正文可点击文件或目录路径打开，右键定位。主进程核验工作区归属和真实路径，拒绝目录穿越及符号链接逃逸。工具摘要和跨设备响应继续缩写路径。旧记录中已经省略的目录不推断、不生成链接。
- 回归覆盖真实 Pi 模拟供应商、生产工具校验、临时 SQLite、扫描/写入竞争、重启、可信重放边界、私有状态隔离、长文结尾完整性及桌面/配对浏览器展示；无需真实供应商付费调用或读取真实 userData。

### 综合证据复用与续跑

- AC-43/48/53/67：旧 Work 可凭冻结的执行范围和需求快照支持同一目标内内容、约束与来源未变的需求。新增、替换或缺少可核实旧快照的要求须由有效的新证据覆盖。结项按需核对已读、验收通过、仍属权威派发的证据。不可用的引用保留为上下文，不能抹掉同一结论的其他有效支持。冲突解决仍须使用已读且支持相关必需项的证据。
- 校验失败向模型提供有界的结构化信息，包括缺失及未解决的必需项、阻塞冲突、需求变化、无效引用或缺读取回执。公开诊断继续只记录安全原因码。已准备好的当前需求在结项纠正耗尽且无未知或已提交副作用时，允许一次同回合只读处置。此阶段只保存明确的 `RESULT_CONTINUE` 或 `RESULT_BLOCKED`，无法形成有效处置则保存安全阻塞说明。可继续的结论进入已有复核和持久续跑额度，完成的 Work 保留。普通调度持续隔离不安全重放和结构、引用或版本错误。
- 读取已选 Skill 和工作台历史属于只读操作。定向回归覆盖需求增量、旧证据隔离、混合引用和冲突、私有纠正反馈、只读工具注册、继续复核、阻塞保存和副作用门禁。

## 2026-11-17 Pi 原生会话托管重构（PI-SESSION-01–24）

- 用户已明确：Joi 负责主流程与结果，单个 Pi 搭档由官方 Session 执行；Joi 不再自管压缩，也不通过中间工具钩子实施阻断性定制。工作台注入上下文，搭档配置技能和工具，优先采用成熟上游接口。
- [桌面项目调研](pi-desktop-session-research.md) 固定四个开源项目的源码快照；[重构 spec](pi-session-ownership-spec.md) 定义 PI-SESSION-01–24；[ADR 0035](adr/0035-sdk-owned-pi-sessions.md) 明确官方 SDK 执行/压缩、Joi 业务流程和结果统计的职责。当前使用官方原生会话，普通对话通过执行段接续；A→B→A 新建 A2，配置比例映射公开 token 设置，工具采用官方并行默认。[实施验证](pi-session-ownership-validation.md) 记录实际范围与限制。
- 上述 2026-11-11/12 及 SUM-01–12 中的 Joi 自管摘要、字符净收益/冷却、Pi 工具级暂停为历史实现记录，当前 Pi 改由 SDK 管理。保留原生引擎协议、工作区业务准入、数据隐私、结果闭环及原始用量口径。
- 目标覆盖普通对话、临时/常驻 Work 搭档、子搭档与主 Joi 自身的 Pi 推理会话；保留主 Joi 的目标/DAG/验收/outbox 业务，原生 Codex/Claude/A2A 协议不随本次重构替换。
- 验收重点是官方历史与压缩单一权威、公开工厂与扩展接入、非阻断状态观察、Pi 启动前 Work 资源准入、可信 settled 后唯一结果事务、完整 SDK 用量幂等归属、旧数据不重放及真实故障分类。
- 旧 CHAT/SUM/WR 与 ADR 0022/0023/0025/0028/0031/0033/0034 的具体替代范围见 spec；实现及对应失败回归通过前，旧状态不被此设计稿宣称已迁移。普通对话保留 CHAT-15 并发例外，统计继续遵守 ADR 0021。
- 本阶段只完成调研与可实施设计。实施阶段按实际差异选择回归、typecheck、定向 lint 与架构检查；构建、Electron/native E2E 和打包验证由实际边界影响触发，不因本节列为重构而在设计阶段运行。

## 2026-11-19 主 Joi 总结与复查按需取证（分阶段实施）

REV-01–08 细化 AC-43/44/48/53/67，覆盖两类回合的最小启动输入、路线图与权威执行导航、逐项验收、跨回合证据复用、重启续读及所有成功收口入口。实施范围与合成验证场景见[总结与复查取证规格](joi-review-evidence-spec.md)。

## 2026-11-24 工作台 Harness RSI 进化

RSI-01～06 对应 AC-EVO-01～08。迁移 116～118 固定来源拆分、保存证据读取驻留与授权快照、登记分阶段成本和试用队列。开发对照显式请求，采用现有模型槽与账本。封存试验冻结清单。新试用方法使用预注册的 30 天观察窗口和同期对照。实现状态、离线回放和真实模型验收条件见[工作台进化票据](design/workbench-harness-rsi-tickets.md)。

目标详情及结论宽度（AC-37/48）。桌面详情和结论从原始宽度起，可通过全高左缘宽命中区或键盘向左加宽；首页两种抽屉共享当前调整宽度，切换时保持一致。上限为左侧一级导航的右缘，空间不足时优先保留导航，窄屏沿用全宽布局。

## 2026-11-28 Joi Actor 稳定性重构（工作树已优化，未发布）

[稳定性规格](joi-actor-stability-spec.md) 定义 ACT-STAB-01–14，对应 AC-10/43/44/48/52/53/60/65/67，并延续 SUP-01–06、REV-01–08。当前工作树已实现八类处理策略和可扩展细分状态的同源投影、三分钟持久检查、主 Joi 十分钟无流停止及停止确认、搭档安全巡检、恢复业务回执、恢复轮次高水位和持久结算重试。保留普通单槽、四路独立总结、SDK 执行权威、用户门禁及未知副作用隔离。迁移 121 保留既有预算并记录旧无动作恢复；未发布安装包、未修改真实用户任务。实现与本地证据见 [实施记录](joi-actor-stability-validation.md)。

状态机审查的 R-01–05 已修复：纯领域内核统一认领守卫、检查成功/失败及独立预算；同事务校验输入与 epoch、维护巡检水位并验证相关资源 owner。迁移 122 保存待巡检、已巡检水位及 Work 转换版本。正式回归覆盖原五项反例、忙时/巡检中变化、等量状态转换、合法等待及完成竞态。生产长时间观察和发布验收仍单独进行。

搭档目录删除映射 AC-20：终态 Work（COMPLETED、FAILED、CANCELED）上的残留派发记录 不计入在途；实际未终态 Work 的非终态派发仍阻止删除。空闲搭档直接追加 DELETED revision，旧 revision 和历史 Agent 数据保留，迟到编辑不能恢复已删除身份。编辑、复制、删除位于常驻更多菜单，实际在途时删除置灰，搭档页每五秒串行刷新在途计数直至归零。回归见 `sqlite-partner-registry.test.ts`、`partner-registry-service.test.ts`、`partner-page.test.tsx`。

## 主 Joi 的工程管理职责（AC-43/48/52/53）

- 主 Joi 每轮从当前目标读取用户要求、可核验产物、独立就绪工作、在途工作、近期决定与缺口。历史细节按需读取。搭档负责持续实施与交付，主 Joi 可以直接查证产物、运行检查和处理局部修正。
- 一个派发批次出现权威失败结果且同目标仍有搭档运行时，调度器合并并提交一次主控检查。全体收工时撤下未执行的分支检查，转入结果综合。工作台中的依赖决定分支启动顺序。某项检查持续缺失时，另一项首次获得可核验证据的必需交付应当推进后续调度。重复结论、可选检查及没有证据的进展不能续增预算。
- 设置中的主 Joi 模型来源顺序独立于搭档。每个来源使用它配置的当前模型。空清单沿用全局顺序。模型顺序设置默认折叠并显示已保存的跟随或自定义状态，展开后可独立排序或恢复全局顺序，仅保存才改变配置。目标详情显示实际来源、模型及发生回退的原因。
- 普通管理轮可使用主程序注册的文件、命令、检索、浏览器及所选 Skill。文件工作使用工作台租约。对运行中 Pi 搭档的纠偏保留原始委派，持久记录指令版本，下一次模型请求读取后更新回执。暂停、过期所有者和其他目标均不能发出指令。

- 普通管理轮的每次模型请求完整携带当前必需约束、授权与验收条件；可选信息超出预算时通过工作台分页读取。文件写入、命令和外部调用在执行前核对回合需求版本，搭档纠偏在入库和领取时核对版本。网页分页引用仅在创建它的主控回合内有效。
- 分支巡检与触发它的输入一同持久化目标代次和事实版本。执行后的回执可关联已提交行动、事实进展或仍在执行的搭档，待执行检查被综合取代时记录原因。判定首次独立交付时按前后两轮各自的需求、权威结果及读取回执核验。
- 调度、存活检查及主控选模使用相同来源清单。清单内来源暂不可用时等待恢复并保留失败预算。目标详情轮询显示当前模型和本地化切换原因，同时保留已展开页。

目标回复与搭档记录（AC-37/44/48、ASK-09）。目标保留首条正文，详情全文按顺序附上已确认的需求变更；历史迁移只有在独立原文和后续来源能完整对应累积正文时才拆分。一次性催办、查询、任务选择在本次执行使用，尚未处理的回复随目标跨澄清轮和失败重试继续可读，处理后退出。需求来源保留与本次处理状态独立，混合回复的长期要求仍可追溯。搭档 Work 失败时保留原答案，成功完成或明确取消后才清理一次性答案。搭档对话向用户展示工作说明、适用要求和验收项，模型执行使用固定版本的完整需求。覆盖目标需求、问答恢复、迁移、搭档对话与桌面和手机结果页测试。ASK-09 的批次操作按用户回复片段绑定 Work，派发重试使用同一归属；明确标为一次性的历史项在详情和结果中归入执行记录，活动需求按版本纠正。

搭档派工说明（AC-37/44/48）。Joi 用 Markdown 编写较长的说明，标题按实际需要区分目标、约束、步骤和验证，命令与路径使用代码标记。搭档对话按段落和列表显示。历史单段说明可在读取时按句分段，将可识别的连续编号展开为列表，保留已有 Markdown、代码块和存储原文。

## 执行中目标插句话（GI-01–10）

沿用 AC-14/46/53/64/67 的可信来源、唯一 owner、派发和收尾门禁。运行中的目标接收多条补充输入而不打断已启动 Work；下次巡检冻结来源批次，分析当前状态并提交版本化需求及审查回执，再允许尚未启动部分的规划、验收和派发。迁移 137 与本地合成 Coordinator、派发、HTTP 及 React 回归验证入口见[插句话功能 Spec](goal-interjections-spec.md)。真实原生供应商和发布环境验证单独记录。

### 巡检识别不可执行的下一步（ACT-STAB-15）

验收义务与实际可调度动作分离。缺少 owner、当前双版本综合已失败或复查未入队时，巡检提交持久 Joi 判断回合，由 Joi 选择复用证据重新综合、针对缺口补派或询问真实用户决定；保留原有覆盖、权限及副作用门禁。实际无进展预算耗尽时显式暂停。见[目标巡检规格](joi-actor-stability-spec.md)及 `joi-review-coverage.test.ts`。

### 主回合调度和目标收敛（RUN-01–06）

见[主回合调度、复核与目标收敛](goal-execution-convergence-spec.md)。覆盖绑定复核的独立调度、受控执行、来源修正、跨版本缺口、本轮状态展示和直接回答的完整持久化。

2026-12-25 主回合响应与恢复（RUN-01/02/05、AC-10/37/48/63/65/67、AC-PERF-01）。提交输入、重开或取消后唤醒[唯一根调度器](adr/0009-actor-tree-single-root-tick.md)。空闲时直接处理，忙时在组件间检查，保留定时巡检、已有执行位、退避和来源校验。回滚不能触发业务动作。分别测量排队、准备和模型请求的耗时。验证见 [Actor 集成](../tests/integration/joi-actor-tick.test.ts)、[热路径](../tests/integration/runtime-hot-path-indexes.test.ts)和 [J19 桌面链路](../tests/e2e/goal-final-delivery.spec.ts)。

同一目标续跑时，按工作台、会话代次和最近成功直接答复的回合读取已识别的查询名称。仅在私有元数据保留固定名称，旧会话可以按需查询历史。时间戳和查询名称不能作为已检查范围或已送达的证据。上轮因长时间没有数据而中止时，提示核实未知结果、改用针对性查询，保留既有防重放规则。桌面独立显示当前阶段、用时和最近数据时间，头像动效默认跟随系统。进度仅对可见任务开放，不能续期或改变监督结论。验证见[方法复用](../tests/integration/joi-recurring-method.test.ts)、[历史查询](../tests/unit/pi-history-budget.test.ts)、[重试状态](../tests/integration/joi-task-retry-state.test.ts)、[可见范围](../tests/integration/desktop-chat.test.ts)和[桌面状态](../tests/renderer/desktop-joi-activity.test.tsx)。

### 桌面侧栏版本（SHELL-01）

桌面左栏底部左侧打开全部功能，右侧显示与安装包一致的版本号，点击进入版本与外观。保留重连、告警及退出操作，不额外发起更新检查。窄屏展开导航后使用相同入口。

### 桌面群聊与任务流（J01–J28）

以[批准的规格](../design/ui-redesign/spec.md)第八节为验收依据。J01–08、J16–28 覆盖导航、独立任务、消息归属、问题、汇报、成员与分栏。J09–12 覆盖安装、首次配置和默认场景。J13–15 覆盖独立和对话建群。原工作台与独立对话保留身份，旧版入口按 [CHAT](21-normal-conversations.md) 归入群和任务。每次改动后由[复验流程](../design/ui-redesign/verification.md)对照相应场景。

### 桌面群邮箱（J29–J32）

依据[群邮箱规格和复验清单](../design/ui-redesign/spec.md)，J29 覆盖收发、草稿、归档、提醒和可移动缩放的子窗口。J30 验证每 33 秒分批处理、原信卡片与来源、合并、并发、延后与失败恢复。J31 验证回复送达后五分钟隐藏、重开续期、取消计时和续聊保留。J32 验证群聊提及、邮件卡片和回信写回来源任务。使用临时数据库和隔离的 Electron 测试目录复验。

### 远程写信与飞书（J33–J40）

按[远程写信规格](../design/ui-redesign/remote-write.md)与[复验清单](../design/ui-redesign/verification.md#remote-write)验收。J33–J36 验证单独的写信页、独立密钥与最近 100 封、回执恢复、只发新信、Joi 优先转交与直接答复、邮件任务沿用承办群的历史查询、工具和审批、HTTP 事件流及签名回调。J37–J40 验证以 Joi 和群聊为主列的飞书绑定。每个写信密钥独立配置，每个收件人最多绑定一个机器人，不同应用可由不同账号授权。授权失败、取消和过期操作保留当前绑定，确认更换只影响对应收件人。不同密钥对同一群可独立投递，单聊和群内真实提及只受理一次，原会话可刷新和展开结果。撤销、断开、重新授权后的过期连接不能访问新身份。

### Joi 能力准入与结算（CAP-01–05）

见 [Joi capability admission spec](joi-capability-admission-spec.md)。统一可信能力目录及阶段、观测和结算分类，保留实际授权与持久化门禁；已授权的当前范围观察在覆盖纠错中可用。独立当前版本 Work 不受其他过期排队项阻碍，过期项本身仍不能启动。AC-26 改为实际结构化执行需要时验证工具能力；普通首轮完整直接回答或明确的成功观察答复可直接持久结算，不强迫额外证明调用。验收包括真实 Pi SDK、协调器、临时 SQLite、合法与非法工具注册、效果与当前版本隔离。
