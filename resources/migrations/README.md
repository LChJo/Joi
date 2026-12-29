# SQLite migrations

Migration 160 distinguishes home reply requests from goals in the export queue. Existing jobs retain their goal and optional historical result identifiers. See [AC-57](../../docs/19-result-export-acceptance.md).

Migration 159 preserves the chat text of continuations and interjections when the execution source is cleared. The transcript supports display and duplicate request checks. It does not restore discarded text or change answer retention. See [J05 and J16](../../design/ui-redesign/spec.md).

Migration 158 keeps pending Feishu forwards and their companion replies across restarts. Both message IDs resolve to one delivery. Existing delivery IDs remain unchanged. See [J38](../../design/ui-redesign/remote-write.md#feishu).

Migration 157 links managed text attachments to a group in display order. Existing group descriptions remain in the workbench scope. See [J27](../../design/ui-redesign/spec.md).

Migration 156 retains Feishu thread, quote and source ordering metadata for scoped follow-ups. Existing messages keep their arrival order. Older threaded messages lack a thread identifier and are excluded from inferred history. See [J38a](../../design/ui-redesign/remote-write.md).

Migration 155 records the authorizing account per Feishu bot and makes each recipient unique within its writing key. The latest binding wins for existing duplicates. Other bots retain their grants, and earlier mail and source message identifiers remain intact. See [J37](../../design/ui-redesign/remote-write.md#feishu).

Migration 152 adds a nullable encrypted copy of each writing key for the desktop clipboard. A successful authentication can populate a missing copy without changing the mailbox identity. See [J35](../../design/ui-redesign/remote-write.md).

Migration 151 clears outstanding desktop approval requests and stores a pseudonymous identity for web grants. Existing profiles, recipients and binding IDs remain intact. See [J37](../../design/ui-redesign/remote-write.md#feishu).

Migration 150 records owner-approved Feishu profiles, versioned bot bindings, inbound message identities and card delivery attempts. Source IDs survive unbinding for deduplication. Revoking a key clears its account and bots. See [J37–J40](../../design/ui-redesign/remote-write.md#feishu).

Migration 149 associates external receipts with local letters, adds direct replies and terminal failures, and stores per-issuance read state, verifiers and webhook delivery metadata. Existing internal letters and jobs retain their identities. See [J33–J36](../../design/ui-redesign/remote-write.md).

Migration 148 marks a schedule that will bind to the first task it creates. Existing schedules keep their targets and enabled state. The first enqueue clears the marker and records the continuation goal in the same transaction. See [AC-63](../../docs/10-requirements-traceability.md#ac-63-routine).

Migration 147 stores local group mail, per-identity filing, dispatch and reply outbox records, and temporary task visibility. Existing goals remain ordinary tasks. See [J29–J32](../../design/ui-redesign/spec.md).

Migration 146 lets a single desktop receipt refer to multiple same-group goals. The file projection shares only initial attachments within that receipt. Supplements, answers, lifecycle and published work remain goal-specific. See [J02 and J04](../../design/ui-redesign/spec.md).

Migration 145 binds each generated group label to its original name and creation receipt. Task and group naming resumes only for a pending desktop receipt, without redispatching work or relabeling a manual edit. See [J24](../../design/ui-redesign/spec.md).

Migration 144 links a file to the exact supplementary input that introduced it. Existing attachments remain on the original request. A deferred note cannot wake a paused goal. See J04, J05, J08 and J16.

Migration 143 keeps a pending mandatory approval or independent review out of published results until the existing review is settled. It preserves the immutable result journal and all prior rounds. See J18, J28 and CLOSE-01–12.

Migration 142 adds the desktop group and task presentation, plus an idempotent chat receipt journal. It preserves all existing workbench, goal, conversation and execution identities. No model, dispatch or directory access is triggered by migration.

Migration 131 retains child artifact references alongside the canonical private result body. Existing child identities, outcomes, and outbox entries are unchanged; no historical results are inferred or replayed.

Migration 130 permits one RUNNING turn and a bounded FIFO of QUEUED turns per conversation. A nullable parent reference reserves live steering delivery and records its receipt; existing turns and outbox identities are preserved, with no new execution or historical replay during upgrade.

Migration 129 stores a display-only `name：prompt` title on each automation-created goal. Existing roots are backfilled from the creating run's matching idempotency key, including soft-deleted Routines; the original execution prompt is preferred when frozen, otherwise the current Routine prompt is used. Ordinary continuation targets and original execution bodies remain unchanged.

Migration 128 adds an opaque `statistics_facts` read-projection revision. Triggers invalidate it when any statistics snapshot fact changes, including replacement of an existing token observation, goal requirement currency and workbench labels. Existing numeric ledger rows are unchanged.

Migration 127 adds private goal requirement source-read receipts scoped to one Turn and immutable occurrence-scope repair audit references. A repair requires complete coverage of its original source span in the running Turn. Upgrade does not infer historical reads or change any existing requirement snapshot.

Migration 120 保存每个派发执行的安全监督事实：活动与进度时间、工具生命周期、输出字节、停止请求和停止未确认状态。仅补充运行投影，不修改 Work 状态、重放权限或写租约。执行进入终态时清除活动监督行；升级不扫描历史私有输出。

Migration 114 indexes original goal inputs by Workbench for browsing published conclusions. It uses the existing immutable result journal and preserves stored results and their identifiers. See [Workbench history](../../docs/historical-context-policy-spec.md#23-工作台近期依据索引与按需查询).

Migration 113 preserves the retired layer boundary for the desktop goal map, carries forward the consumed continuation allowance, and binds Work to the originating planning turn. Existing paths and their references are retained. See [goal route depth](../../docs/design/goal-route-depth-spec.md).

Migration 110 numbers admitted Routine runs and associates their initiating Joi Turns. Migration 111 stores bounded historical-memory inputs with their settlement source. See [incremental knowledge and retention](../../docs/joi-incremental-knowledge-retention-spec.md).

Migration 109 adds the local instance dispatch lookup index and a goal map detail revision for path and linked Work status changes. The renderer uses that revision to refresh loaded map pages after a committed change.

Migration 107 adds durable user questions. Migration 108 limits the active-question slot and due index to pending deliveries and links persisted conversation recoveries to their original turns. The migration loader reassigns draft Ask ledger entries by their exact filenames so the historical migrations at 104 and 105 can run while preserving existing questions and receipts.

Migration 099 releases the unique execution slot for `PAUSED` method experiments whose checkpoint reason is `insufficient_samples`. Their candidate, trials, costs and private cases remain unchanged. RUNNING and all other PAUSED experiments still share one unique slot. The migration does not resume learning or replay work.

Migrations 094–096 add conversation-owned private session metadata and incrementally stored messages, durable child intents/checkpoints, safe context projections and payload-free update cursors. Conversation/turn ownership gates every write. Interrupted executions are recorded without replay; source text remains private and pageable. These migrations implement CHAT-18–26 / ADR 0033 and do not migrate or schedule historical work.

Migration 069 为进化证据增加失败归因。只有上下文整理或完成判断可归因的验收失败进入策略触发门禁；执行、环境和未知原因仍保留在审计证据中，但不会推动策略改写。存量失败标记为 unknown，避免升级后把历史噪声误当作策略缺陷。

Migration 060 增加本地 Token 数值账本：调用身份、各模型累计快照、采集起点与持久缺失提示。按调用内稳定标识替换快照，不扫描历史私有会话，不触发模型请求。

M1 起所有迁移使用单调版本号并在 Runtime 调度前执行。本目录只存生产 migration，不存真实数据库、凭据或测试 userData。

Migration 042 起，普通直接回答写入独立 `joi_turn_completions` 展示投影；Goal synthesis 继续使用带 revision 的 `joi_goal_outcomes`。

Migration 141 在事务内重建直接回答投影以支持完整输出，保留非空检查、唯一性、外键及发布和统计触发器。复制历史行不触发再次发布。

Migration 044 起，搭档提问和历史 WAITING 恢复使用 `joi_user_action_requests` 持久关联具体 Work/Run；首页不得再从 `waiting_count` 猜测“需要你”。

Migration 045 起，多个工作台可以绑定同一物理工作目录；工作台上下文仍隔离，文件执行冲突由同目录跨 workspace ref 的 READ/WRITE lease 协调。

Migration 046 起，场景预设包以 `(pack_id, role_id)` 持久绑定全局搭档；重复或部分失败安装复用稳定绑定，用户修改和停用状态不被预设静默覆盖。

Migration 047 起，搭档 revision 可在 `engine_config_json` 保存引擎专属非敏感配置；首个消费者是 Codex 的 sandbox、network、web search 与固定 never approval 权限。旧 NULL 行由 repository 按历史工具列表确定性映射。

Migration 048 修复旧开发库已占用 migration 047 但缺少 `engine_config_json` 的版本冲突；已有该列的数据库只记录修复版本，不重复执行 `ALTER TABLE`。

Migration 049 建立全局 Routine 配置与紧凑运行事实，并为普通 Joi inbox 增加可空 `automation_routine_id`；调度 claim、运行记录和 inbox 输入在同一事务中提交，提示词正文不进入投影。

Migration 050 持久化每个失败 Work 最多两轮的恢复尝试及其权威结果证据引用；补充 Work、dispatch outbox、恢复身份和证据引用在同一事务中提交。

Migration 051 区分可自动补证的 `CONTINUE` 与硬阻断，并为每个目标地图持久化默认两轮续跑额度；额度耗尽后以目标级用户动作提供“继续补齐/接受现状”，接受时保留 `ACCEPTED_WITH_GAPS` 终态。

Migration 052 让声明的 Work 依赖在派发时真正生效：依赖反查索引支撑认领门控（前置未全部完成不可认领），`work_items.cancel_reason` 记录依赖失败/取消触发的确定性级联取消原因。
Migration 054 持久记录每个 Work 的执行目录及准备状态；默认目录使用日期时间与 UUID，绑定目录记录实际目标，恢复、重试和产物解析复用同一记录。绝对路径仅限基础设施内部使用。

Migration 055 为目标保存可空 last_opened_at，仅用户的显式动作（继续/重试、补充回复与回答、续跑决策）更新；首页排序回退 created_at，不再随进度和结果更新时间跳动。

Migration 059 增加 evolution_states、evolution_goal_pins、evolution_evidence。存量已绑定工作台的原始目标固定基线且不采样；新目标保留策略与模型源版本。后台调用使用既有 outbox 的 evolution.model 类型，只含稳定标识，不保存模型正文，且不进入通用出站调度器。预算默认低档预设（每日 50 次调用），迁移不触发历史任务重放。

Migration 063 让上下文窗口、最大输出与压缩触发阈值成为按 model revision 可配置的三个可空列；NULL 即未配置，存量行自动退回厂商 preset 与 provider 实测值，无需回填。表仍是 append-only：一个值要在编辑后活下来，唯一的原因是服务层把它带进了新 revision，仓储从不做 UPDATE 合并。三列的上界刻意排除"压缩阈值 = 100"，那等价于撞满整窗才压缩，而那一刻 provider 已经把 `max_tokens` 夹向 1。

Migration 064 为 partner_runs 增加可空 heartbeat_at：updated_at 的语义是"状态变更时刻"（已被工作台 agent 流当作"最后活动"展示），一个执行一小时却不发生状态迁移的 run 在那里看着像早已停摆，正是活着的搭档与死掉的搭档无法区分的由来。派发 actor 在 run 在途时每 tick 续写这一列，心跳过期即意味着持有该 run 的进程已经不在，这是运行期唯一能把"还在干活"和"已经死了"分开的证据。存量行为 NULL，且 NULL 必须保持旧语义——读取方对 NULL 回退旧规则而非视为过期，否则升级后第一次启动会把所有历史 run 一次性判死。

Migration 065 为目标输入增加可空 reopened_at，显式重试已消费目标或显式恢复隔离评审时更新。它是旧综合结果是否属于当前执行轮次的水位；last_opened_at 仍只负责首页排序，普通回答澄清或授权续跑不能让有效旧结果失效。存量 NULL 保持原有结果有效。

Migration 084 为目标地图增加可空 `review_recovery_epoch`。只有用户显式恢复隔离评审时与 reopened_at 同事务写入，评审身份包含此代次，允许复用同版本证据重新核对。默认 NULL 保留旧评审身份；迁移不更新已有地图、输入、Work、结果或 outbox，不安排历史回合。

Migration 066 为 10 秒 harness/evolution 安全扫描补齐按目标、Work、Turn 和权威结果读取的窄索引。它不改变恢复与回滚节拍；代价是相关状态写入增加有限索引维护和数据库体积，换取历史数据增长后不再反复全表扫描。

Migration 062 增加 `workbench_agent_tool_traces`（工具轨迹私密正文）与 `workbench_agent_conversation_entries.tool_call_id`。主时间线只保留一行 ≤200 字符的脱敏调用摘要；完整命令与输出按 `(run_id, tool_call_id)` 每条追加一次，凭据写入前脱敏、绝对路径保留（本机调试必需）、单条 ≤8 KB 超出截断并标记，只经桌面写权限路由按需读取，不进首页、诊断、SSE 或远端。只登记迁移后的新 run，不回填历史：存量 TOOL_CALL 行既无 `tool_call_id` 也无正文来源。

Migration 061 修复进化证据无法收敛的三处遗留状态，不新增表。为 evolution_evidence 增加 classified_at 承载幂等判定，使证据分类可随目标收敛单调升级，而 observed_at 仍是裁决窗口时间戳、只在真正升级时前移；关闭已撤销（取消 / 忽略）目标上永久停留在 ACTIVE 的清图，撤销时刻取自目标行本身，迁移不依赖时钟；按 059 的实际落库时间精确放行当时仍在途、结局发生在迁移之后的目标，已终结的历史目标继续遵循 059 的"固定基线且不采样"。触发口径改为跨工作台共享证据池见 ADR 0020 的 2026-09-24 修订。

Migration 067 让思考强度成为按 model revision 可配置的第五个可空列（off/low/medium/high/xhigh/max）。NULL 即未配置，存量行退回 baseUrl 白名单判定（always-on 主机 low，其余 off），无需回填。与 063 的三列同属 append-only revision：服务层在保留 Model ID 的编辑里显式携带，改 Model ID 时随三列一并重置——思考档位是"这个模型在这家端点上的事实"，换了模型旧档位可能直接 400。

Migration 068 为目标输入增加可空 `archived_at`，把「归档」做成 `dismissed_at` 的可逆对应物：归档的卡片离开首页信息流、进入「已归档」列表，可在那里撤销归档、继续或移除，因此单开一列而不是复用软删标记。只有终态目标可归档；显式重试与定时续跑在同一次写入里清空该列，重新跑起来的目标不会继续隐身。

Migration 070 增加可空 `continuation_prompt`，将本次用户继续要求与累计展示正文分开持久化；留空继续保存明确的续跑指令。NULL 不改变新目标语义，已存在 reopened_at 的历史续跑回退默认指令。手动继续清除旧 automation_routine_id，避免定时提示词覆盖本次用户要求。已有结论从目标事实按需读取，不复制进 inbox 正文或 transcript。

Migration 071 增加每目标可信输入来源日志、不可变有效需求快照和当前版本指针。Work brief 固定需求版本；运行保存不可变需求投影；综合、评审、用户动作和当前 outcome 投影关联需求版本。旧目标只在下次自然 Joi 编排初始化，既有运行不改写或重放。

Migration 072 在 `model_source_health` 增加可空 `anthropic_auth_mode`；NULL 保持 API Key 行为，`bearer` 仅表示自定义 Anthropic 无工具探测成功后学到的鉴权方式。该事实随健康状态原子比对当前 source/model/credential revision 与状态保存，不修改不可变配置版本或凭据内容。替换凭据或端点重置，普通编辑保留。

Migration 073 为本地任务增加四阶段执行记录、FIFO 写入等待及单调租约代次，并扩展实例状态约束以保留 SUSPENDED。已有 run 的 attempt 固定旧策略；未启动 attempt 默认新策略。检查点引用和独立附件路径仅存私有执行记录，continuation outbox 仅含稳定标识与执行代次，不修改历史结果或引擎权限配置。

Migration 074 为首页按目标关联输入、最新回合、Work 对应实例/run 及可见 Agent 会话增加覆盖索引。查询从目标关联集合开始，保留派生输入最新回合和稳定 Agent 去重语义；不删除历史会话，不修改执行事实。见 ADR 0029 与 AC-PERF-01。

Migration 076 为目标结论建立私有版本历史，按目标、结果版本、需求版本幂等保存，回填当前已有结论；分页取证保留当前与历史结论。结论仅在已有双版本和活动 Work 门禁通过后与发布事务一起保存，不修改正在运行的任务。见 ADR 0031。

Migration 088 为用户正式交付建立独立的不可变结果历史，以完成回合或接受动作标识幂等。事务内触发器仅归档当前且正式结项的完成正文及直接回答；中间综合不进入列表。迁移仅回填当前可核实的完成结果，不从 076 内部综合历史推测正式交付。导出任务保存可空 result_id，绑定历史正文及幂等身份；索引支持按目标稳定分页。见 AC-37/48/57。

Migration 082 更新 Work 插入与归属更新触发器。原始目标尚无 Turn 时，明确关联该原始目标、且输入与 Turn 都属于目标工作台的派生 Turn 也可建立 Work 归属。原始 Turn 的兼容路径保留，跨目标和跨工作台仍拒绝；不回填 Turn，不改变历史任务状态或重放 outbox。

Migration 083 保存方法学习的全局控制、工作台参与选择、调用账本、事实采集回执、不可变结构案例、实验检查点、案例引用、试验缓存及新目标策略绑定。默认共享上限为每日 150 次，只有存在已启用且未暂停工作台时才开启全局控制；各台原有关闭、暂停和子上限保持不变。调用预留与检查点、稳定 outbox 身份原子提交，未知用量可由同一调用的迟到账单补全。版本化读取回执仅登记升级后的真实工具读取；源变化的曝光失效记录不改写首次策略绑定。旧进化历史及目标绑定保留，不重跑任务、不修改真实执行状态。见 ADR 0020。

Migration 085 为 joi_turns 增加可空 review_replay_safe。只有已收尾的失败评审在所有工具均完成且仅包含只读查询、已成功提交的地图事实或明确无修改的事务拒绝时，才与 FAILED 状态同事务写入安全证明；进行中、崩溃及旧回合保持 NULL，已有副作用标记不改写。恢复扫描与写入重验共同限制同一评审身份至多一次自动重核，未知或外部副作用继续隔离。迁移不恢复目标、不重跑 Work 或修改既有问题门禁。

Migration 086 为 joi_turns 增加可空 failure_replay_safe。仅在失败收尾、全部可修改工具都有可信未提交证明且不存在持久派发计划时，与 FAILED 状态同事务写入。恢复查询可以排除带证明的失败回合，但不清除 side_effect_started 高水位；进行中、崩溃和旧回合保持 NULL。SDK 报错及提交后检查点失败不构成证明，取消、问题门禁、已完成回答和活跃 Work 的约束保留。迁移不回填证明或重放历史任务。

Migration 087 为 joi_inbox_messages 保存回合失败计数、最后失败时间与安全原因、下次尝试时间、会话代次和显式继续的重试代次。失败收尾与计数同事务，旧失败重复投递不再次计数；显式继续清除预算与退避并递增重试代次，保留会话代次，旧回合不能改写新继续请求的重试状态。新增列默认空预算，不推断历史副作用、自动重放或迁移任务状态。见 AC-67。

Migration 089 从工作结果的既有产物清单建立可分页的元数据读索引，并用同事务触发器维护新增、更新及删除。索引只接纳有效工作区相对路径及文件元数据，排除版本控制和依赖目录；原始清单和文件保持原样，文件打开标识保留来源结果ID及原数组下标。读取时按目标和当前权威结果去重，首页最多20条预览，完整列表独立分页，不在轮询中解析全部历史JSON。见 AC-PERF-01 / AC-37 / AC-57。

Migration 090 为每个产物来源及学习事实读投影维护同事务不透明版本标记，供有界内存缓存识别相关写入。来源清单变化更新来源标记；学习标记只覆盖事实和资格判断依赖的数据，不受凭据、会话心跳或单独产物清单更新影响。回填仅新增元数据，原结果、文件、历史及打开ID保持不变；回滚后的后续写入不复用已中止标记。见 AC-PERF-01 / AC-EVO-01..08。

Migration 091 为正在运行的 Turn、前台 Work、非终态派发尝试与 Run、未销毁实例建立部分索引，并补充 outbox 到派发尝试的反向查找。索引支持按当前活动集合及到期队列读取，保留原调度周期、依赖、门禁、恢复和原子认领语义；迁移不改写业务记录或重放任务。见 AC-PERF-01 / AC-EVO-03。

Migration 092 新增普通对话、逐轮配置快照与 Git 操作队列。首次发送原子固定工作台并写入稳定 outbox 身份；每个对话最多一个活动轮次。内部 Work 只在存在同工作台的对话轮次或显式 Git 操作时才允许无目标归属，其他 Work 的原有目标门禁保持有效。迁移不派发操作，也不重放历史副作用。见 CHAT-01–10 / ADR 0032。

Migration 093 为普通对话添加归档时间、删除墓碑与可见列表索引，既有记录默认保持可见。归档/恢复/删除仅更新本地状态，不产生执行 outbox；删除保留稳定对话和请求身份，禁止复用或恢复，隐藏正文读取且不删除工作区文件。见 CHAT-13/14。

Migration 097 为普通对话轮次增加安全失败事实 JSON，保存固定阶段、公开原因码、可恢复性和效果状态，不保存原始异常。

Migration 098 为普通对话新增按稳定条目身份追加的私有 Pi 会话日志；头信息、选中叶节点和格式版本留在原有会话元数据中。保存与当前 RUNNING 所有者同事务校验，拒绝源条目改写。旧私有消息保持兼容导入来源；迁移不产生执行意图或重放工具。见 REL-05/07/08/10、ADR 0033。

Migration 100 将 joi_session_messages、partner_instance_messages、conversation_execution_sessions 改名为会话投影表，保留原数据及外键关系。Pi 原生私有文件是新执行的历史权威；旧程序不能把这些投影继续当可执行历史。此格式不支持仅替换程序文件后直接降级读写同一库；回退必须使用升级前备份，升级后的原生文件、源备份及已结算事实需要另行保留。

Migration 101 新增普通对话执行段和 turn 到执行段的绑定。同搭档连续轮次复用当前段；切换搭档/引擎/能力时创建后继，A→B→A 创建 A1→B1→A2。段激活与当前 RUNNING 所有者、前驱和稳定 turn 身份同事务校验；旧会话表保持审计来源，不删除历史、不重跑旧任务。见 ADR 0035 与 PI-SESSION-21。

Migration 102 扩展既有目录等待表，读写请求共用序号，旧条目默认 WRITE 并保留身份和顺序。租约释放、队列退出通过事务触发器提前已有 outbox 的可派发时间，目标暂停及 Work 终态清理等待位置；工作结果、用户文件和执行事实保持原样。见 AC-WR-01/09。

Migration 103 保存对话分支的来源、初始配置和私有交接，以及执行段内的逐轮消息位置。旧轮次缺少私有截止位置时可从该轮的业务历史交接。创建分支不写入执行 outbox。见 CHAT-48。

Migration 104 保存 Joi、工作台和搭档的有界分节历史、带版本的来源引用及去重回执。历史从升级后的合格结算增量生成，原始依据经来源引用按权限读取。见 [HIST-01–07](../../docs/historical-context-policy-spec.md)。

Migration 105 为每个已记录的全局偏好主题保存最后采纳的输入顺序，并从现有条目初始化。该顺序在来源失效后仍保留，避免延迟整理恢复已被纠正的偏好。见 [HIST-04](../../docs/historical-context-policy-spec.md)。

Migration 106 添加主 Joi 取证回执，记录授权目标、结果与需求版本、来源引用及实际返回的正文区间。回执按 Turn 和工具调用去重，供恢复和结案核对。见 [REV-04–07](../../docs/joi-review-evidence-spec.md)。

Migration 112 为模型源修订增加 Codex 订阅来源，固定使用订阅接入与 OpenAI 协议。迁移保留既有来源、修订、凭据引用和历史 Turn 外键。见 [AC-65](../../docs/07-roadmap-and-acceptance.md#ac-65-搭档实际权限与模型来源新鲜度)。

Migration 115 增加 Antigravity 订阅来源与 Google 协议，约束其固定为订阅接入且不允许自定义端点。保留既有来源、修订及历史 Turn 外键，Google 协议仅用于 Antigravity。验收对应 AC-24、AC-55、AC-65。

Migration 119 持久保存补充进展停滞的结果版本，以及定时任务补足额度的 24 小时窗口和累计轮数。已有目标保留续跑额度、使用量和结果。验收对应 AC-66。

Migration 120 保存每次搭档执行的安全监督事实和物理目录隔离。停止未确认不会因租约到期或重启而释放；实际执行结算确认后才清除。验收见 [SUP-01–06](../../docs/runtime-supervision-spec.md)。

Migration 121 为原始目标登记持久检查义务、执行代次和独立检查预算，保存带业务回执的推进意图、主回合数据流与停止状态、私有可重试结算及结构化失败事实。旧消费恢复只有可验证派发引用才登记动作，否则记录 `NO_ACTION`，不退回已分配轮次。迁移不重置原有执行失败、补救或续跑额度；历史终态首次对账后不再生成业务回合。新检查器通过事务接管单目标恢复写入权威。见 [ACT-STAB-01–14](../../docs/joi-actor-stability-spec.md) 与 [升级回归](../../tests/integration/joi-orchestration-migration.test.ts)。

Migration 140 增加 `joi_turns.public_failure_reason_code`。只保存独立评审派发不合规和回复行动未分配两类安全分类。历史回合保持空值，不从输入的最近一次失败推断早期回合原因。

Migration 122 分开保存待巡检和已巡检水位，记录 Work 新增及状态转换的版本。主回合结算后，已有巡检欠账立即到期，其他目标仍在三分钟内检查。已有活动 Work 与失败并存的目标保留巡检义务；升级和重启均不重置原有 epoch 或两套预算。见 [转换回归](../../tests/integration/joi-state-machine-transitions.test.ts) 及从 121 升级的回归。

Migration 123 恢复被归档标记隐藏的当前巡检或总结队列：只解除归档早于当前有效输入、且未撤销或暂停的目标。保留之后主动归档、旧代次意图、结果和全部恢复预算；重复启动无新增业务动作。对应 AC-37 和 ACT-STAB-01。

Migration 124 将历史独立内部输入从递归目标巡检范围排除。撤销这些根的待处理巡检、评审和恢复输入，清除到期检查义务；保留原始一次性输入、结果、Work 与未结算回合所有者。所有者由正常启动恢复结算，不通过迁移强制删除。对应 AC-37、ACT-STAB-01/02/08。

Migration 138 保存主 Joi 的私有最终交付回执及版本化收束判定。旧目标不回填交付或评审证明，不重开历史终态；新回执绑定原始目标、结果与需求版本、执行代次、执行范围及规范消息身份。判定与地图结算在同一事务提交，影子模式保留原模型复查。见 [CLOSE-01–12](../../docs/goal-completion-scheduling-spec.md)。
