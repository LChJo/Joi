# Joi Actor 稳定性实施与验证

更新日期：2026-11-28。目标工作树：`I:\AI\Joi\.codux\worktrees\test`。源码已落地；没有提交、发布安装包或改变真实用户任务。本文记录本地可复查证据，不代表生产长时间运行验收。

## 状态机审查及优化

审查参照 `HEAD 395421137cef8526eabafa9ffa6496473bd6ecbb` 及其上的稳定性工作树实现，按规格和代码标准分别检查。下面保留修复前通过临时 SQLite 和公开仓储/组件接口复现的反例；五项现已修复并转为正式回归。

| 编号 | 严重性 | 触发与实际结果 | 违反的不变量 |
|---|---|---|---|
| R-01 | P1 | 旧意图已被调度器读出；用户取消并继续目标后，`createTurn` 仍接受这个已消费/取消的旧 epoch 输入，并把新 supervision 绑定到当前 epoch；`assertTurnActive` 也通过 | 取消和新代次必须在认领事务内重新校验，不能把旧意图升级成当前 owner |
| R-02 | P1 | 主回合运行期间出现新的搭档失败；检查保存当前 `business_signature` 却不登记待复核水位。主回合结束后，下次检查不再产生 `INSPECT` | 主回合占用时合并的新事实，须在结束后重新核查，观测不等于已处理 |
| R-03 | P1 | 本目标写队列被另一个目标停止未确认的 writer 隔离阻塞；第三个无关目标持续更新心跳，本目标五轮检查仍为 `WAITING_PARTNERS`，没有自身队列进展证明 | 资源等待的健康证明必须绑定相关队列/owner，不能用全局最大心跳无限豁免 |
| R-04 | P2 | 两次检查失败后，第一次正常检查因 `max(no_progress_count,check_failure_count)` 直接达到三次无进展而暂停 | 检查错误与业务无进展是独立预算，展示聚合值不能反馈到控制 |
| R-05 | P2 | 已有合法直接回答的结束目标，在模型来源读取连续报错后变成 `PAUSED` | 终态不受无关来源探测失败影响；显式用户继续才开启新业务代次 |

原审查时，已有六组相关测试共 **84 项通过**，新增五个对抗场景 **5 项均失败**。这些是历史审查结果；当前实现的验证范围另列如下。

原复现脚本已迁入 [正式转换集成回归](../tests/integration/joi-state-machine-transitions.test.ts)，由正常测试发现机制执行，不再保留手工复制步骤。

保留 Actor/SQLite/outbox 与展示投影，增加 [纯转换内核](../src/main/domain/work/goal-control-transition.ts)。`CHECK_DUE`、`CHECK_FAILED` 使用同一快照和独立预算；返回的 `QUIESCENT / SCHEDULE / PAUSE` 是互斥联合类型，暂停不能同时登记新意图或下一检查。组件只读取来源、调用领域转换；仓储负责事务、CAS 和执行声明的持久命令。认领另用纯守卫，在写 owner 的同一事务读取输入、scope、原意图 epoch、准备时捕获的 epoch 和未结算 owner。

| 缺陷 | 当前实现及回归 |
|---|---|
| R-01 | 旧输入和代次不符均拒绝；缺失 supervision 也拒绝。完成模式只允许可证明的当前 owner 或当前代次的持久结算。旧代次的迟到完成被拒绝，当前代次的合法重复完成仍幂等。 |
| R-02 | 迁移 122 分开保存观测、待巡检、已巡检水位；忙时合并，owner 结束后立即检查欠账。巡检只确认其起始水位，期间新事实留给下一回合；Work 转换版本覆盖总数不变的状态互换。 |
| R-03 | [资源证明查询](../src/main/infrastructure/persistence/sqlite-goal-resource-witness.ts) 关联同一物理根的有效、不受隔离影响的锁持有者，或真实容量控制器确认饱和的对应全局/单搭档资源。排队执行自己的旧心跳不算进展。三类合法等待及其 `WAIT_CONFIRMED` 回执均验证；资源证明失效后恢复有限无进展预算。 |
| R-04 | 领域转换读取两个原始持久计数，展示聚合值不参与控制；正常检查只清除检查失败计数，无进展预算按自身规则变化。 |
| R-05 | 静止类别先于来源探测判定；错误提交在事务内重读业务状态，结束后的迟到错误不能计数或暂停。恢复子输入上的合法完成参与同源投影；空白地图不遮盖首次直接回答，含实际路线内容的地图仍需收口。 |

[领域事件序列回归](../tests/unit/goal-control-transition.test.ts) 覆盖六类静止事实在两种事件下不产生唤醒副作用，以及两套预算交错；集成回归覆盖取消/继续、忙时变化、巡检中变化、等量 Work 转换、资源等待及完成/检查竞态。升级回归从 121 经生产 opener 升到 122 并重复启动，保留 epoch、检查失败及无进展计数。

设计原则参考 [W3C SCXML 的合法状态配置和 run-to-completion](https://www.w3.org/TR/scxml/) 以及 [Statecharts 正交状态](https://stately.ai/docs/xstate/v5/parallel-states)。当前实现采用纯函数转换与事务提交；没有引入新的执行框架。[XState 持久恢复](https://stately.ai/docs/xstate/v5/persistence) 会重启 invocation，不能直接视为物理执行已安全停止的证明。

## 实现及责任边界

1. [纯领域归约器](../src/main/domain/work/goal-lifecycle.ts) 将执行事实归入八类策略，保留具体状态、详情阶段和兼容首页状态。取消、主动暂停、等待用户优先；未知状态进入有期限的核查。当前规划覆盖旧结果阶段，资源排队不显示为模型正在执行。
2. [GoalLivenessComponent](../src/main/application/actors/components/goal-liveness-component.ts) 复用根 tick，按到期时间和稳定 ID 每批检查 25 个目标。只做短事务和入队；不调用模型。每个检查通过 epoch、检查版本和事实签名 CAS 提交。健康执行和有限退避继续等待，异常连续三次后显式暂停；检查失败有独立持久计数，不阻塞其他目标。
3. [持久状态与检查端口](../src/main/infrastructure/persistence/sqlite-goal-liveness-store.ts) 将推进意图、输入和下一检查期限同事务保存。原 Harness 恢复选择器对已接管目标退出写入，新旧恢复不同时派发。检查义务与模型退避分开；任意远期 `retryAt` 不能冒充合法退避。时钟回拨时对账异常远期检查，休眠后合并过期周期。
4. [MainTurnSupervisor](../src/main/application/actors/main-turn-supervisor.ts) 使用单调时钟监督 600 秒无流和 30 秒停止确认。[SDK 活动分类](../src/main/infrastructure/pi/joi-reasoning-activity.ts) 仅接收当前执行的非空增量、工具进度和真实生命周期事件，排除缓存重放和 UI 心跳。JoiTask 保留目标预约直到驱动 settled；停止未确认不授予重跑权限，旧 epoch 会及时停止并被写入门禁拒绝。
5. [Inbox 完成入口](../src/main/infrastructure/persistence/sqlite-joi-inbox-repository.ts) 保存私有 `joi_turn_finalizations`。模型完成后临时 SQLite 错误保留结算；启动及根 tick 只重试原结算，不重复推理。未结算 owner 阻止同目标第二回合；拒绝的、取消的及旧 epoch 结算保留 fencing 处置。普通问答的合法首次直接回答不会被未初始化的需求账本重新打开。
6. [恢复链规则](../src/main/infrastructure/persistence/sqlite-work-recovery-state.ts) 使用持久序号最大值和已分配输入高水位。当前回合可消费自己的预留轮次；已存在轮次 2 不会再分配一次。补充链须有权威完成结果和 `PASSED` 验收，`NOT_REQUIRED` 不视为解决失败。当前新需求仍服从原需求和覆盖门禁。
7. [恢复完成校验](../src/main/infrastructure/persistence/sqlite-joi-intent-completion.ts) 验证真实派发、已提交简报更新、证据覆盖推进、健康搭档等待、用户门禁、持久暂停或当前有效结算。纯 `DIRECT_ANSWER` 和裸完成不能消费没有回执的恢复意图；重复读取相同证据区间不算推进，停止未确认不能生成等待成功回执。旧无动作恢复迁移为 `NO_ACTION`。
8. [正式巡检工具](../src/main/infrastructure/pi/joi-goal-inspection-tools.ts) `work_inspect_goal` 固定目标和工作台授权，分页返回 Work、当前尝试和 Run、执行阶段、依赖、结构化失败、验收、补充链、隔离和真实容量。缺失监督明确不可用；依赖详情单独分页。正文继续通过原取证工具按需读取，不批量放进模型首轮。容量来自派发使用的同一个控制器。
9. [共享 DTO](../src/shared/joi.ts) 的 lifecycle v1 同时供首页、详情、Joi 工具和远程端使用。桌面和移动端展示观测时间、过期信息、下次检查、预算及暂停原因，保留旧响应兼容；远程协商增加 `goal.lifecycle.v1`。具体状态可以扩展，不限制为八个显示标签。

应用服务责任落在现有 JoiTask、Coordinator 和 GoalLiveness 端口中；SQLite 的检查、完成回执和投影适配器共同使用领域归约器。没有增加第二棵 Actor 树或新的模型执行循环。根 tick 起止、检查失败与结算等待只有安全元数据诊断。实际业务与 SDK 输出仍分别保留原有权威。

## 验收证据索引

| 规格 | 主要证据 |
|---|---|
| ACT-STAB-01 | `joi-goal-lifecycle.test.ts`、`sqlite-joi-harness-repository.test.ts`、`joi-goal-progress.test.ts`、renderer 的 `joi-goal-progress.test.tsx` |
| ACT-STAB-02/09 | `joi-goal-liveness.test.ts` 的 179/180 秒、队列饥饿、1,000 目标分页和单目标失败隔离；`goal-liveness-component.test.ts`、`actor-tree.test.ts`、`joi-actor-tick.test.ts` |
| ACT-STAB-03/04 | `joi-task-component.test.ts`、`main-turn-supervisor.test.ts`、`pi-runtime-contract.test.ts` 的实时事件及重放区别；持久停止与重建 reader 回归 |
| ACT-STAB-05/06 | `sqlite-joi-harness-repository.test.ts` 的稀疏轮次 2、纯回答拒绝、有效补充链、新覆盖与重复读取；`joi-goal-liveness.test.ts` 的 typed intent 和当前有效结算 |
| ACT-STAB-07 | `joi-finalizing-recovery.test.ts` 经真实 Pi SDK、正式巡检工具和 Coordinator 核查健康搭档及新增失败，提交 `WAIT_CONFIRMED` 后派发数不增加；`sqlite-partner-dispatch-instances.test.ts` 检查隔离、失败及真实容量 |
| ACT-STAB-08 | `joi-goal-liveness.test.ts` 的单 owner、旧 WAITING 排除和持久 FINALIZE 重启重试；真实 SDK 链路的临时锁定回归；`sqlite-work-plan-outbox.test.ts` 的预留轮次与暂停后认领拒绝 |
| ACT-STAB-10/11 | 持久三次检查暂停、有限退避、取消和旧 epoch 停止；`sqlite-joi-inbox-retry/cancel/clarify/turn-failure` 相关集成测试；静止类别不新建业务意图 |
| ACT-STAB-12 | `joi-orchestration-migration.test.ts` 使用生产 opener 从 120 升级，重复启动保留终态和预算；时钟回拨、休眠合并与单调执行时钟回归 |
| ACT-STAB-13 | 有界批次和分页、首轮不读取私有批量报告的 SQLite authorizer 回归、巡检跨工作台拒绝、诊断隐私测试 |
| ACT-STAB-14 | `agent-dispatch-component.test.ts`、`local-pi-partner-runtime.test.ts`、`pi-coding-tool-factory.test.ts`、`sqlite-partner-dispatch-instances.test.ts`、`sqlite-workspace-lease.test.ts`；保持输出预算、32 分钟监督、迟到产物、需求及验收门禁 |

所有数据库用例使用临时 SQLite 或测试专用内存夹具。SDK 契约使用真实官方 SDK 和本机合成提供方；这些证据验证宿主事件及协议，不等同于所有外部提供方都能及时停止。

## 本地验证范围

验证覆盖领域和组件、Joi 协调器、SQLite inbox/outbox/恢复与升级、SDK 适配器、容量、远程协议、桌面组件及移动端 DTO 消费。相关定向 Vitest、TypeScript typecheck、改动代码 ESLint、架构边界、i18n 生成一致性及 Flutter 定向测试/analyze 均记录在本次终端执行中。

2026-11-28 优化后的本轮验证：

- 依据认领及完成守卫的调用方扩大范围：46 个相关文件 **757 项通过**，覆盖需求/总结/继续目标、inbox/outbox、迁移、正式 SDK 契约、容量和直接消费投影。新增领域和转换回归共 20 项包含在其中。
- `joi-goal-liveness.test.ts` 独立运行 **12 项通过**，包含 10/100/1,000 目标公平检查和两套持久预算。合计 **47 个文件、769 项通过**，未放宽用例超时。独立运行用于隔离本机并发磁盘准备的干扰；不以该结果代替生产时延观察。
- `npm run typecheck`、33 个本轮审阅文件中 TypeScript 的定向 ESLint、`npm run check:boundaries`、`git diff --check` 通过。规格、升级说明和本地相对链接已复核。
- 模型结构验证通过；模型责任与回归证据同步到纯转换内核、原子认领、水位及资源证明。模型中其他范围的既有证据漂移独立保留，不能据此声称全项目语义同步完成。

平台的分范围同步声明两次返回 `SYNC_RACE / observation-changed`。重新捕获后，源码树、模型版本及 33 个审阅文件的哈希均与声明时相同；再次提交仍遇到文件通知竞态，因此平台同步保持待确认。模型文件及证据引用已更新、结构校验通过；此记录不将平台同步声明视为成功，也不清除其他范围的既有待办。

本轮没有更改客户端 DTO、语言资源或移动端实现，沿用前阶段对应证据，没有重跑 i18n/Flutter、完整 E2E、生产构建或打包。部分历史测试夹具此前使用已消费输入、新回合重叠或不存在的完成回合；现改为合法待处理输入及 owner 生命周期。旧代次迟到完成改为断言拒绝，仍验证当前结果不受覆盖。

没有执行生产长时间 soak、真实供应商请求、完整 Electron E2E、生产构建、打包或外部发布验收。规格中的三分钟期限以根运行时和存储可用为前提；未知执行的停止确认与物理目录隔离仍须真实 owner 结算，不因时间到期解除。不会自动修复安装版中正在运行的真实任务。

## 升级与回退

迁移 121 建立检查义务但不重置原预算；初始旧投影继续可读，第一次到期对账在事务内接管目标。原有活动、用户门禁、终态、需求版本及隔离事实仍控制是否能入队，接管后原恢复扫描不再对该目标发起恢复输入。新结算记录只在模型已完成后写入，启动重试不运行模型。

迁移 122 增加待巡检/已巡检水位和 Work 转换版本，对已有活动 Work 与失败并存的目标保留一次巡检义务，未重置预算或业务代次。

回退必须使用理解 120/121/122 安全事实的兼容运行时。不能降级到会忽略停止未确认、最终结算 owner、待巡检水位或物理目录隔离的旧版本。当前没有改动安装版、真实任务数据库或部署设置。

## 2026-11-28 安装版首页回归修复

用户安装重构后的版本后报告大量匿名“排队中”条目，以及首页读取超时。截图确认请求失败并保留了旧投影，但未取得实际数据库的队列、SQL 时间或执行日志，不能直接断定每个现场队列的归因。合成回归确认以下缺陷：

- ACT-STAB-01 / AC-37：liveness 创建新意图时未按既有契约解除原目标归档；当前代次以外的意图仍参与排队投影。新意图与解除归档同事务提交，迁移 123 只修复归档之后创建且仍有效的既有队列，保留其 epoch、预算、结果和原有执行记录。已采用 lifecycle 的目标只显示有名称的目标卡；旧端的瞬时行仍兼容。
- ACT-STAB-08：旧版本的 `WAITING` 回合缺少 supervision 时，认领与观察使用不同 owner 条件。复现 `joi_goal_owner_busy` 后收拢到同一 SQL 事实判断，保留真实运行、停止未确认及待结算 owner。
- ACT-STAB-13 / AC-PERF-01：首页、详情只需要生命周期事实，不计算控制器的证据覆盖区间和容量证明；非 BLOCKED 目标不遍历恢复链。共享事实读取仍使用同一领域投影，通过目标索引定位 Turn/输入。正式读取 Worker 合并在途首页请求，避免重复超时积压；GET 的 10 秒期限不扩大。

定向测试使用临时 SQLite、合成业务和正式 Worker/HTTP 接口。回归覆盖 33 个目标、4,363 个历史 Turn、847 个 Work 的已接管投影（禁止读证据账本并保留 1 秒读取预算）；正式 HTTP 使用 1,001 个目标 Work 和 50,000 个历史 Work，在并发写入期间读取两个首页响应，保留 5 秒请求期限。真实安装版业务数据与长时间观察仍需用户验证。

## 2026-11-28 再次启动超时：现场证据与流式写入修复

安装版含上一轮首页修复及迁移 123，但用户仍报告启动后长时间读取超时。本轮只读现场诊断确认：数据库约 2.24 GB，4,026 条 inbox、8,730 个历史 Turn、3,090 个 Work、188 个目标（其中 54 个采用 liveness）。直接只读执行相同首页投影约 547 ms；诊断仅输出计数和耗时，不输出用户正文、凭据。13:07 启动后，Actor 扫描日志通常低于 1 秒，但相邻 tick 出现 10–21 秒间隔；对正式本地 `/health` 的 45 秒采样也出现一次 10 秒超时（45 次成功，最慢成功 6,529 ms）。因此不能将整体阻塞归因于首页 SQL。日志与持久监督聚合表明，启动后监督事件序号累计超过 75,000，在当前实现中每个非空模型增量都会打开同步 SQLite 写事务。已有输出/副作用标记也随每条事件重复更新，进一步放大写入。这是已复现的直接热点，实际升级后还需再次观察现场是否存在其他独立阻塞。

ACT-STAB-03/04/13、AC-PERF-01：协调器使用 [主回合活动报告器](../src/main/application/joi/joi-turn-activity-reporter.ts) 仅合并监督观察。首条数据立即登记，后续持续数据按单调时间最多每秒一次，保留真实观察时间、最新序号与语义进展时间；最后一条在结算前冲刷，停止后不接受迟到回调。没有数据不产生心跳，不延长 10 分钟静默期限。正式输出与副作用标记只在事实从假到真时立即写入，不由心跳限频延迟。SDK 回合、业务工具、outbox、停止与结算门禁仍保持原权威。

补充安全诊断：根定时器迟滞 `joi.runtime.timer_delayed`、完整周期耗时 `joi.runtime.cycle_slow`、回合观察及实际写入计数 `joi.turn.activity_summary`，仅记录有限元数据。回归先验证 10,000 个流式增量原实现触发 10,000 次观察写入，再验证合并后的尾部序号与立即安全边沿。正式 SQLite/HTTP fixture 同时驱动五个回合、共 50,000 个观察事件，检查写入次数、每回合最终序号及原 5 秒期限内的健康/首页响应。真实任务仍在用户安装版运行，未为诊断重启或修改其数据库。

## 2026-11-28 首页活动与真实任务不一致

用户确认真实目标均已停止或等待答复，但首页仍有无名称的排队、拆分工作行。现场只读投影复核发现，一条匿名评审活动来自历史独立 `joi_result_input` 根记录，其子输入确实拥有运行中的评审 Turn；共有 6 条此类内部根记录已被 liveness 接管，其中 3 条检查到期。这是调度范围错误，不只是前端残留状态。另一个可独立复现的缺陷是无监督所有者的历史 `WAITING` Turn 被永久投影为进行中。

ACT-STAB-01/02/08 与 AC-37：原始用户目标身份与内部一次性通知分开。巡检枚举、事务内复核、认领准入、Harness 自动评审/恢复和首页使用共享用户根范围。迁移 124 只撤销内部根的递归巡检、评审、恢复输入，并清除其检查义务；保留原始通知、实际 Work、结果、既有 Turn 与未结算所有者，由正常启动恢复结算。合法一次性系统输入以及真实用户目标的派生输入保留执行资格。首页瞬时队列复用实际待处理准入条件，历史活动依据共享监督所有者事实判定，终态和等待答复不再出现重复活动。真实运行但卡片隐藏的用户任务仍可见。回归覆盖迁移 123 到 124、再次启动、旧内部评审地图、真实调度准入和首页查询。

## 2026-11-28 无新增结果与中断后同版本结算

ACT-STAB-01/02/08：用户要求仅在出现新增内容时处理。经验证覆盖本次检查范围且为零新增时，以 `RESULT_SYNTHESIZED` 成功结束，条件性交付物无需非空；失败、认证中断、覆盖不完整或 `UNKNOWN` 不构成零新增证明。仍要求现有真实证据和必选需求覆盖，不以摘要关键词替代结构化结算。

现场只读聚合：目标共 387 个 Work，其中 350 个完成并通过校验。12:45:37.686 日志发现 LOCAL_PI 孤儿执行，12:45:38.516 同一派发记录 `pi_execution_interrupted / UNKNOWN`；13:55 手动重开之后没有新的 Work 或结果。当前总结包含无新增/无需处理语义，但结构化提交为 `CONTINUE`，仍标记三项关联必选需求的非建议性缺口，并保留旧的评审代次。结果版本和已评审版本均为 382，待执行 Work 和开放路径均为零，故同版本总结后没有新的评审资格，最终进入无进展暂停。该快照不能证明本次完整检查成功。

同版本显式重评与覆盖刷新一样，将独立评审代次和新总结原子登记；原结果版本、历史结果、安全所有者、续层预算不变。回归验证已有评审输入不会阻挡新代次，成功分支由实际评审回合关闭地图并进入 FINISHED/COMPLETED，CONTINUE 分支重新具备正常评审资格；既有中断安全契约不放宽。已暂停的真实任务不经迁移无条件恢复，须由用户继续或提供明确的完成事实。

AC-61 / CHAT-17：同一中断回合的私有轨迹实际有 20 条、20 条非空结果、零工具错误，主时间线则有 20 个调用和 19 个结果事件。工具完成状态按同 Agent、同 Run、同调用 ID 的持久化轨迹元数据补全；结果正文仍只由既有授权详情接口按需读取。即使主时间线末尾缺失结果事件，也能显示正确完成状态及结果入口。不同 Run 的同名调用不构成证据。工具成功不改变整个 Work 的 UNKNOWN 结算或副作用隔离。

## 手机版配套验收（ACT-STAB-01/08/13、AC-37、AC-61、CHAT-17）

- 手机消费主机同一 lifecycle v1 权威投影，不实现独立调度。按 WAITING_USER、活跃、PAUSED、FINISHED 分组；已暂停可继续，已完成不显示正在拆分或排队，无新增成功进度为 100%，已结算失败与已解决失败分别展示。旧主机缺少 lifecycle 时兼容原状态，仅采纳 queued/progressing 的真实目标 thinking，不据匿名项创建卡片。
- 搭档详情优先展示 STOPPING / STOP_UNCONFIRMED 监督事实及可用的活动、进展、输出和工具时间元数据，停止未确认的 UNKNOWN 回合仍刷新，监督结算后停止活动轮询。工具终态来自安全投影的 toolState；时间线缺失结果事件仍正确显示持久化完成状态，远程端不读取私有工具正文。
- 保留手机首页单次在途、失败保留最后有效投影及退避策略；无须变化远程协议或扩大权限。回归覆盖主机 feed 请求、旧/新生命周期、无新增成功、历史提示、轨迹独立结算、搭档停止监督和用户操作。Android 版本 0.1.13，构建号 12。

本轮手机版定向 Flutter 82 项通过，完整 `flutter analyze` 无问题、全量 Flutter 173 项通过；原生 arm64 传输库已交叉编译。上述验证使用合成数据和测试连接，不修改实际主机或手机数据。
