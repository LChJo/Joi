# 主回合调度、复核与目标收敛

本规范扩展 [AC-14、AC-46、AC-53、AC-64、AC-66、AC-67](07-roadmap-and-acceptance.md)、[调度](joi-actor-stability-spec.md)和[派发权限](goal-obligation-dispatch-governance-spec.md)。测试仅使用合成标识、虚拟时钟和临时 SQLite，不回放用户输入、命令或外部操作。

## 场景和验收

| 编号 | 脱敏现场事实 | 验收标准 |
|---|---|---|
| RUN-01 | 复核持续约 885 秒，其中单次命令约 555 秒。普通输入等了 638 秒，另一目标核查等了 607 秒 | JoiTask 单独扫描并持有最多一个绑定复核。不同目标的普通输入可在下一个 tick 启动。同目标的综合、复核、恢复和用户回答互斥，取消至驱动退出前继续占位。保留普通串行和四个综合位。缺少绑定时沿用普通调度。 |
| RUN-02 | 规划已经建立需求，随后两次引用无效，未产生计划 | 区分已读来源片段、旧规则替换和未处理来源。返回当前契约版本和针对性修正。已满足的需求可复用。一次纠错耗尽后仍须明确提示未提交，不能伪造结果或重放操作。 |
| RUN-03 | 两项工作通过，综合要求继续。复核直接执行命令、写入和编辑，结束后触发未知副作用隔离 | 复核保留只读观察、派发、真实用户问题和合法闭合。命令、文件改动和外部交付交给具备权限的 Work，通过原有 outbox 和回执核实。历史未知影响不自动重放。 |
| RUN-04 | 四次综合仍缺同一条局部强制约束。最后追加工作未选中它 | 复核、继续规划和恢复取得当前版本上未解决的强制需求 ID，区分多版重复、最新结果执行范围未包含、已有覆盖待核实。忽略建议性缺口、已解决冲突、旧契约和新定时周期。仅作决策提示，不新增准入条件，不自动扩大 Work 权限。 |
| RUN-05 | 五次无动作回执，首页展示跨期累计计数 | 让恢复回合看到本轮无进展次数和已有检查结果，优先核对待解决事项。保留用户选择、独立验收、幂等和已有恢复预算。首页区分累计量与本轮活动，区分排队、等待巡检和实际核查。 |
| RUN-06 | 显式直接回答持久化报 SQLite 275，工具允许 64,000 字符，旧表限 4,100 | 新目标和保留缺口后重开的目标都能完整保存 64,000 字符，历史只发布一次。升级保留原行、非空检查、外键、唯一性和触发器。 |
| RUN-07 | 定时重开后派发因来源引用无效被拒，29 次工具调用未生成计划，最终空结算 | Pi 保留派发纠错状态和原因。协调器只接受与当前回合数据库计划匹配的派发回执。无计划的明确拒绝可使用本回合已有的一次结果纠错，耗尽后保留派发原因。纠正成功只创建一份计划和对应的发件箱记录。 |

### RUN-02 长任务续聊

- 存储完整需求、版本和可信输入。临时的未处理提示、工具说明和显示长度都不能阻止确认输入。规划用的需求区达到 8,000 个 Unicode 码点时，将相同的种类、范围、必选性、期限和验收权限提取为字典。每行保留独立 ID、原文、交付目标和已有的来源引用。只采用较短的表示。压完仍长时，给规划的必选要求保持完整，不循环压缩。可选项和复核证据沿用分页读取。
- 8,000 沿用[复核需求区预算](joi-review-evidence-spec.md)。[OpenAI](https://developers.openai.com/api/docs/guides/compaction) 和 [Claude](https://platform.claude.com/docs/en/build-with-claude/compaction) 的上下文压缩依据 token 用量触发。[DeepSeek 的估算](https://api-docs.deepseek.com/zh-cn/quick_start/token_usage/)中，8,000 个纯英文字符约为 2,400 token，纯中文字符约为 4,800 token。该数值仅用于估算需求区开销。不同模型的实际窗口和会话压缩由 [Pi SDK](pi-session-ownership-spec.md) 管理。需求区压缩不额外调用模型，也不改写会话。
- 每轮复用未变化的需求展示，伙伴名单和项目事实继续刷新。诊断事件 `joi.requirements.compaction` 只记轮次标识、条数和分页前的压缩输入、输出字符数。
- 已绑定群聊跳过全群路由。历史已完成且只有一条完整、未处理、未指定伙伴的桌面续聊时，优先给出已有结论、伙伴与可回读的结果引用。Joi 判断是否属于同一目标、权限和交付约束下的一次复做。只有模型明确选择 `work_dispatch.repeatOwnerKey` 时，宿主才用当前整条输入登记一次性操作并绑定唯一负责的工作。历史操作与一次性授权不自动复用。
- 变更要求、长输入、定时执行、插话、附件、指定伙伴或尚有在途工作走原有流程。新输入抵达或需求已改变时，旧回执失效。分发失败后检查已登记的操作和实际归属，未分配的操作可以修正后再提交。已执行或撤回的操作不可重复派发。具体失败原因保留在 Joi 对话卡，用户可以重试或说明变更。

## 状态责任

JoiTask 持有目标，驱动完成或确认停止后释放。复核涉及执行时由 Work 编排检查范围、权限和租约，结果归入同一目标。存在真实权限或用户判断缺口时由原有问题卡处理。证据完整时沿原验收路径完成。无法证明历史操作安全时保留隔离并核对现状，恢复按钮不代表外部授权。

比较相同契约的相邻结果版本，优先列出重复的强制缺口，最多展示 24 个 ID。用户保留缺口并明确重开时，允许参考同周期的既有缺口。下一次定时执行按入队时间分界。比较结果不改变用户授权、自动续跑额度或验收。发生未处理输入、契约变化或缺少结构化证据时，继续使用现有需求读取和路线图。不得从历史结果数量或工具成功推断当前外部目标已交付。

## 验证边界

派发是否提交、是否需要纠正参数、是否允许重放分别判断。派发事务负责原子写入计划、工作和发件箱。协调器在结算前核对当前回合及计划 ID。缺少回执、找不到匹配计划、拒绝与已提交计划冲突时，保留现场并报告 `joi_dispatch_commit_unverified`，由恢复流程核实已有工作，禁止自动重派。拒绝不撤销较早的命令、写入或交付。合法的直接答复、用户问题和资源排队仍按原规则处理。

覆盖并发、取消、旧记录、无效来源、正确派发、覆盖缺失、用户接管和未知副作用。SQLite 275 表示 CHECK 失败。合成长答复可以复现长度冲突，现场未采集正文或具体约束名，不能据此确定当次失败语句。保留持久化异常和不重放保护，不能将提交失败当成成功。

| 场景 | 回归入口 |
|---|---|
| RUN-01 | [执行位和取消](../tests/unit/joi-task-component.test.ts) · [真实复核入队](../tests/integration/sqlite-joi-harness-repository.test.ts) |
| RUN-02 | [引用和契约](../tests/integration/goal-requirements.test.ts) · [同回合纠错与回滚](../tests/unit/joi-coordinator-rollback.test.ts) · [压缩边界](../tests/unit/joi-review-requirements-budget.test.ts) · [续聊与重试](../tests/integration/joi-pending-requirements-failure.test.ts) · [历史读取](../tests/integration/joi-continuation-context.test.ts) |
| RUN-03 | [复核职责](../tests/unit/joi-harness-review-body.test.ts) · [SDK 拒绝和有界恢复](../tests/integration/joi-review-schema-recovery.test.ts) |
| RUN-04 | [证据范围、历史重开和新周期](../tests/integration/semantic-synthesis-state.test.ts) |
| RUN-05 | [复核上下文和重放](../tests/unit/joi-review-replay.test.ts) · [首页](../tests/renderer/joi-home-single-entry.test.tsx) · [进度详情](../tests/renderer/joi-goal-progress.test.tsx) |
| RUN-06 | [完整提交](../tests/integration/sqlite-joi-turn-completion.test.ts) · [历史升级](../tests/integration/joi-orchestration-migration.test.ts) |
| RUN-07 | [Pi 回执](../tests/contract/pi-runtime-contract.test.ts) · [派发事务和纠错](../tests/integration/joi-dispatch-acceptance.test.ts) · [计划核实](../tests/unit/joi-coordinator-rollback.test.ts) · [重放保护](../tests/integration/joi-dispatch-replay-proof.test.ts) |

实际运行效果按定时周期统计。分别观察普通输入等待时间、复核直接调用写工具次数、未提交结果的规划回合占比、同一必选缺口的连续出现次数、无动作核查次数和用户确认后的重复派发次数。复核直接执行写命令及未经授权的重复派发均应为零。其余指标须在相同任务和模型条件下比较，合成测试不提供真实耗时承诺。
