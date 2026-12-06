# Joi 与搭档权限边界调查

日期:2026-12-06 · 分支:test · 状态:调查完成;用户已决策并实施(见 §5)

问题:当前 Joi 与搭档的权限限制是否过紧?典型症状:用户明确要求"删除之前错误配置的 npm 包",Joi 无法代劳,必须用户自己动手。本文逐层核对代码中的真实门禁,区分**硬阻断**(代码强制)与**提示词治理**(模型可自行裁量),并给出分级放开选项。

所有引用均为本仓库源码(硬事实);对具体事故链路的还原标注为推断。

---

## 1. 权限分层现状

### 1.1 Joi 自身:内部能力目录 + 受限 leader 工具

- 内部工具目录 `JOI_INTERNAL_CAPABILITIES` 约 45 个,全部是编排/读取/结算类;未注册工具直接拒绝(`src/main/domain/work/joi-tool-policy.ts:30-79`;`src/main/infrastructure/pi/pi-reasoning-runtime.ts:58-62`)。
- **Joi 在 PLANNING 回合其实拥有 bash/edit/write**:`createJoiLeaderTools` 用与搭档相同的 `BuiltinPiCodingToolFactory` 创建 `PI_CODING_TOOL_NAMES`(bash/edit/find/git_read/grep/ls/read/write)+ web/financial/browser 工具,绑定到工作台 workspace root(`src/main/infrastructure/pi/joi-leader-tools.ts:24-62`;`src/main/composition/wire-joi.ts:123-125`)。SYNTHESIS/COVERAGE/CORRECTION 回合只投影观察类工具(`joiLeaderInspectionOnly`,`src/main/domain/work/joi-tool-policy.ts:117-120`)。
- Joi 自有 bash/edit/write 的执行门禁(`src/main/infrastructure/persistence/sqlite-joi-leader-store.ts:244-334`):
  1. 工作台必须有 READY 的 workspace 绑定,否则 `workspace_unavailable`(硬);
  2. WRITE 工具要求**当前版本 requirements 已 READY**(`requireActive` → `assertGoalRequirementsReady`,行 19-35、262)(硬);
  3. 必须拿到 workspace WRITE 租约;搭档持有则 `workspace_busy`(硬,`sqlite-workspace-lease-manager.ts`;准入规则 `decideWorkspaceAdmission`:WRITE 要求无其他读者、无写者、无更早冲突,`src/main/domain/work/workspace-write-scheduling.ts:18-20`);
  4. goal 活跃、未暂停、执行 gate OPEN(硬)。
- edit/write 的路径被限制在 workspace 内(`src/main/infrastructure/pi/pi-filesystem-boundary.ts:66-97`,symlink 解析后判定);**bash 无路径限制**——这是文档明示的诚实边界(`src/main/infrastructure/pi/pi-coding-tool-factory.ts:82-91`)。
- Joi 自有 bash **不经过 cc-safety-net**(该守卫只挂在会话扩展上,见 1.5)。
- 注意:`docs/06-security-and-operations.md:6`("不注册任意 read/bash/edit/write/grep/find/ls")已落后于 leader 工具现状,属于文档漂移。

### 1.2 搭档工具效果分类与 READ/WRITE 天花板

- `classifyLocalToolEffect`:bash/shell/edit/write/apply_patch/multiedit/notebookedit/browser 工具 = WRITE;已知读取工具 = READ;**其余一律 DENY**(`src/main/domain/work/workspace-write-scheduling.ts:22-27`)。
- Work 派发时 Joi 声明 `accessMode`(NONE/READ/WRITE)与 `executionNeeds`(SHELL/FILE_WRITE);Pi/Claude 的 SHELL 与一切 FILE_WRITE 都要求 WRITE(`src/main/infrastructure/pi/joi-reasoning-tools.ts:438-439`)。
- READ 天花板下 WRITE 工具直接从工具集移除(pi:`src/main/infrastructure/pi/pi-partner-engine-runtime.ts:331`;claude:PreToolUse hook 拒绝,`claude-agent-sdk-partner-engine-runtime.ts:192-199`)。
- 新本地 WRITE Work 在 SDK 启动前取得 WRITE 租约;Codex 的 read-first 协议在 READ_RUNNING 阶段写工具被 `LocalWriteGate` 挂起,checkpoint 后自动续跑(`src/main/application/partners/local-write-gate.ts:6-21`)。
- 搭档工具集来自 partner revision:`toolPolicyMode ALL`(tools=[] 即全部内置)或 CUSTOM 白名单(`src/main/domain/partners/partner.ts:74-105`)。**Joi 的 `partner_create` 只能创建 pi-core 引擎搭档**(无 engine/codexPermissions 参数,`joi-reasoning-tools.ts:663-674`);claude-code/codex 搭档由用户在 PartnerPage 创建并配置权限(`src/renderer/PartnerPage.tsx:349-356`)。

### 1.3 三种引擎的真实边界差异(关键)

| 引擎 | 文件写边界 | shell 边界 | 强制层 |
| --- | --- | --- | --- |
| pi-core | write/edit 拒绝 workspace 外路径(硬) | **bash 无路径限制**;仅提示词治理:"不要用 shell 绕过被拒绝的写"(`pi-partner-engine-runtime.ts:173-180`) | 工具操作层 |
| codex | OS 沙箱,仅 `read-only` / `workspace-write` 两档(`partner.ts:10-22,136-151`),**无 danger-full-access 选项**;workspace 外写入被 OS 阻断(硬) | 沙箱内 shell;分析型运行强制 read-only(`codex-agent-sdk-partner-engine-runtime.ts:140`) | OS 沙箱,且准入时实测验证沙箱只读(`codex-workspace-capabilities.ts:17-50`) |
| claude-code | 无 OS 沙箱;`permissionMode: acceptEdits` + PreToolUse hook 按工具白名单与 write gate 放行(`claude-agent-sdk-partner-engine-runtime.ts:184-219`);`settingSources: []` 不加载用户 ~/.claude 配置 | **Bash 获准后可写进程能写的任何位置**;边界是提示词(`workspaceRootBoundaryLine`) | hook + 提示词 |

- 环境变量隔离(所有引擎的 pi 系 bash):子进程只继承非敏感基线;其他变量需同时满足 `JOI_PARTNER_ENV_PASSTHROUGH` 进程级授权 + 选中 Skill frontmatter 声明(`pi-coding-tool-factory.ts:32-60`;`docs/06-security-and-operations.md:91`)。
- shell 输出预算:单次 16 MiB / 执行累计 64 MiB(`pi-coding-tool-factory.ts:98`;`bounded-shell-operations.ts`)。

### 1.4 workspace 绑定与验收检查

- **BOUND(用户绑定)是用户财产,Joi 不得改绑**——工具实现强制:`existing?.kind === "BOUND"` 时直接返回 alreadyBound 或要求用户去卡片操作(`joi-reasoning-tools.ts:1056-1072`;系统提示词 `joi-system-prompt.ts:40`)。
- MANAGED 绑定:共享 root + 每 Work 独立 `runs/` 子目录,派发时准备并验证(`sqlite-workbench-context-repository.ts:236-251`;`work-run-directory-provisioner.ts`)。
- 验收检查(FILE_EXISTS/FILE_CONTAINS_EXACT)只能引用 workspace 内相对路径(`src/main/infrastructure/workspace/workspace-prompt-boundary.ts:9-12`)。
- 读取永不限制:任何引擎都可以读 workspace 外路径(`workspace-prompt-boundary.ts:18-20`)。

### 1.5 会话扩展:cc-safety-net 与 agent-browser

- cc-safety-net 2.7.11 是**普通会话页用户可选扩展**,不是 Work 派发默认(`src/shared/conversations.ts:6`;`src/renderer/ConversationPage.tsx:20`;`pi-conversation-extensions.ts:8-14`)。Work 的 `piExtensions` 来自会话配置(`conversation-service.ts:203,482`)。
- 启用后对 bash/文件工具做权威裁决:破坏性命令保护(rm -rf 各变体、Remove-Item -Recurse -Force、find -delete、git reset --hard、git push --force、dd/mkfs 等)与敏感文件保护(**.npmrc**、.ssh、.env、各 CLI 凭据配置);支持 `destructive_command_protection.allow_paths`/`overrides` 配置(node_modules/cc-safety-net/dist/chunks/index-seh2yy6z.js,模式标签实测提取)。
- 守卫失败即拒绝(fail closed,`pi-safety-net.ts:16-27`)。

### 1.6 系统提示词中的治理线(模型裁量层)

- "Respect explicit read-only requests and **existing approvals for external actions**, including when using the shell"(`joi-system-prompt.ts:18`)。
- AFK/HITL 分类:只有 AFK 可派发;"Never substitute a default for required human verification or authorization"(行 31)。
- "Never auto-grant credentials, cookies, private-network access, or **broader workspace write access**"(行 49)。
- 搭档侧:"write confinement does not cover shell commands … **do not use one to route around a refused write**"(`pi-partner-engine-runtime.ts:177`)。

---

## 2. npm 案例:门禁逐条对照

目标动作:删除全局错误配置的 npm 包/配置,路径在 workspace(项目目录)之外,如 `%APPDATA%\npm`。

| 路径 | 结果 | 层 |
| --- | --- | --- |
| Joi/搭档用 edit/write 删外部文件 | `WorkspaceBoundaryError` 拒绝 | 硬(pi 系) |
| 派发给 codex 搭档(WRITE) | OS 沙箱阻断 workspace 外写 | 硬 |
| 工作台已 BOUND 到项目,想改绑到 npm 目录 | 工具拒绝改绑,要求用户去卡片操作 | 硬 |
| Work 声明为 READ(未声明 SHELL) | bash 直接不在工具集 | 硬 |
| requirements 未处理到 READY 就用 Joi 自有 WRITE 工具 | `assertGoalRequirementsReady` 拒绝 | 硬 |
| 会话启用 cc-safety-net 后执行删除/.npmrc 访问 | 破坏性命令/敏感文件保护拒绝 | 硬(仅启用时) |
| **派发给 pi-core 搭档,WRITE + bash,brief 明确命令** | **工具层无阻断,可以执行** | 提示词治理可能使模型拒绝/转问用户 |
| **派发给 claude-code 搭档,WRITE + Bash** | **hook 放行后无 OS 阻断,可以执行** | 同上 |
| Joi 自有 leader bash(PLANNING,requirements READY,租约空闲) | 工具层无阻断 | 提示词治理("external actions 需既有批准")可能使模型转问用户 |

**推断(未取运行日志核实)**:用户遇到的"必须代劳"最可能是以下组合——目标路径在 BOUND workspace 之外 → Joi 依提示词把外部动作归为需批准/HITL,或派发了 READ/codex Work 被硬阻断 → 恢复两轮上限后转为让用户自己动手。实际上**用户本轮的明确指令本身就是批准**,但当前提示词与工具语义没有给"用户点名的外部维护命令"一条合法执行通道:file 工具拒绝、codex 沙箱拒绝、bash 通道又被"不得绕过被拒绝的写"与"external actions 既有批准"两条治理线压住。

---

## 3. 放开选项(分级)

### Tier 0 · 不改代码,现有通道即可走通

1. 对 npm 清理这类任务:派发 **WRITE + executionNeeds SHELL** 给 pi-core 搭档(tools 含 bash),brief 写明具体命令与目标;验收用 BODY_PRESENT 或 workspace 内清理日志。pi bash 无路径硬限制,命令可直达。
2. 或由用户创建 **claude-code 引擎搭档**(ALL 工具),同样 WRITE + SHELL 派发;hook 放行 Bash 后无 OS 沙箱。
3. 用户为系统维护类任务单独绑定一个工作台到目标目录(BOUND 由用户管理)。
4. 会话中启用 cc-safety-net 时,用其 `allow_paths`/`overrides` 配置放行特定维护路径,而不是整体关闭。

局限:依赖模型正确选择通道;提示词治理仍可能让它转问用户。

### Tier 1 · 低成本:给"用户点名的外部动作"合法执行语义(推荐优先)

- 修改 `joi-system-prompt.ts:18/49` 与 `piWorkspaceAccessLine` 的措辞,区分两类行为:
  - **file 工具写 workspace 外** → 维持拒绝(边界不变);
  - **用户请求中明确点名的外部维护命令**(如"删除 npm 包 X")→ 视为已获批准,允许经 bash/Bash 直接执行,无需改绑 workspace、无需用户代劳;批准以 durable requirement 记录(`goal_update_requirements` 已支持持久规则),跨回合可复用。
- 效果:直接消除 npm 案例的摩擦;不新增任何工具、不扩大默认权限面;codex 沙箱维持原样(它本来就该拒绝)。
- 风险:措辞需精确,防止模型把"推断的外部写"当成"用户点名"。可要求 brief 中引用用户原话作为批准凭据(现有 requirements 的 source span 机制可承载)。

### Tier 2 · 中成本:结构化扩大写边界

1. **多 root workspace / 受信目录**:工作台绑定增加"附加可写根"(用户在卡片上批准),`isWithinWorkspace` 改为 root 列表判定;codex 侧需核实 SDK 是否支持 `sandbox_workspace_write.writable_roots`(未核实);验收检查需指明 root。把外部维护变成一等公民的受限写,而不是 bash 通道。
2. **外部命令批准卡**:复用 user_ask/批准卡基础设施,Joi 提出精确命令+目标,用户批准一次,搭档执行并留证。人仍在环上,但不再代劳。
3. (不推荐默认)暴露 codex `danger-full-access` 为用户显式 per-partner 选项:需改 `normalizeCodexPermissions`、UI 与沙箱能力探测,等于放弃 OS 沙箱,与现有安全设计相悖。

### 不应放开的部分(安全不变量)

- 凭据/环境变量默认拒绝隔离(`docs/06-security-and-operations.md:91`)。
- 验收检查不得引用 workspace 外文件(验证完整性)。
- READ 天花板、未知工具 DENY、WRITE 租约互斥与排队(并发/重放安全)。
- BOUND workspace 用户所有权(用 Tier 2 多 root 替代改绑)。
- 用户主动启用的 cc-safety-net 裁决(用 allow_paths 配置,而非绕过)。

---

## 4. 结论

- 权限面并非全面过紧:**pi-core/claude-code 的 bash 通道在 WRITE Work 下本来就能执行外部命令**;真正过紧的是"用户明确批准的外部动作"没有语义通道,以及 codex 沙箱与 BOUND 改绑这两处硬边界被无差别地套在了维护类任务上。
- 最高性价比:**Tier 1 提示词/要求语义修订**(小改、可测试、不动安全不变量),辅以 Tier 0 的派发指引;若维护类需求频繁,再评估 Tier 2 多 root workspace。
- 待决策:是否按 Tier 1 实施;是否需要先取运行日志核实 npm 事故的具体阻断点。

## 5. 用户决策与实施记录(2026-12-06)

用户选择:**全面放开 workspace 写权限,靠默认启用 cc-safety-net 确保安全**(比 Tier 1 更彻底)。已实施:

1. **写边界移除**:删除 `pi-filesystem-boundary.ts`;`pi-coding-tool-factory.ts` 的 write/edit 改用 pi 默认操作,不再拒绝 workspace 外路径。bash 本就无路径限制。
2. **CC Safety Net 默认启用**:
   - pi Work 派发:无扩展开关,默认挂载守卫(`pi-partner-engine-runtime.ts`,workspace 存在时);
   - Joi leader 文件/shell 工具:逐调用裁决(`joi-leader-tools.ts`,按 workspace root 缓存守卫,失败 fail closed);
   - claude-code 引擎:同一守卫适配进 PreToolUse hook(`claude-agent-sdk-partner-engine-runtime.ts`),工具名归一化(Bash→命令路由);
   - 普通会话:新建默认选中(`DEFAULT_CONVERSATION_PI_EXTENSIONS`),已保存的显式选择(含关闭)原样恢复;
   - `pi-safety-net.ts` 命令工具检测改为归一化名称匹配,兼容原生引擎大小写。
3. **codex 保留 OS 沙箱**:守卫无法 hook 其独立 CLI 进程,沙箱是其等效安全层;未暴露 danger-full-access。
4. **提示词治理同步**:Joi 系统提示词明确"用户点名的外部动作即批准,直接执行或派发 WRITE+SHELL,不要让用户代劳";pi/claude 搭档提示词改为"写不受 workspace 限制,守卫裁决权威,不得绕过";`workspaceReadScopeLine` 改为引擎中立;BOUND 改绑保护、验收检查范围、READ 天花板、租约互斥、凭据隔离全部保留。
5. **文档**:`docs/06-security-and-operations.md` §0 leader 工具描述更新(原文档漂移),新增 §6.1 记录写边界政策与已接受风险。

验证:typecheck/lint 通过;新增回归(pi Work 默认守卫拦截 git reset --hard、leader bash 拦截、claude hook 放行 git status/拦截 git reset --hard、外部写放行);全量测试 4300+ 通过(conversation-git 一次负载型超时,单独复跑通过)。

**剩余风险(已向用户披露)**:守卫不是沙箱——非破坏性的错误外部写(覆盖其他项目文件)不再被拦截;会话中显式关闭守卫后同样暴露;codex 之外无 OS 级隔离。敏感文件(.npmrc 等)访问仍被守卫拦截,若维护任务确需触碰,用 allow_paths 配置放行。

## 引用索引

- `src/main/domain/work/joi-tool-policy.ts` — Joi 内部能力目录与阶段投影
- `src/main/infrastructure/pi/joi-leader-tools.ts`、`src/main/composition/wire-joi.ts` — Joi leader 工具
- `src/main/infrastructure/persistence/sqlite-joi-leader-store.ts` — leader 工具门禁(requirements/租约/outbox)
- `src/main/domain/work/workspace-write-scheduling.ts` — 工具效果分类与 workspace 准入
- `src/main/application/partners/local-write-gate.ts` — 写阶段挂起/续跑
- `src/main/infrastructure/pi/pi-filesystem-boundary.ts`、`pi-coding-tool-factory.ts`、`bounded-shell-operations.ts` — pi 写边界与环境/输出隔离
- `src/main/infrastructure/pi/pi-partner-engine-runtime.ts` — pi 搭档工具过滤与提示词规则
- `src/main/infrastructure/mana/claude-agent-sdk-partner-engine-runtime.ts`、`codex-agent-sdk-partner-engine-runtime.ts`、`codex-workspace-capabilities.ts` — 原生引擎权限
- `src/main/domain/partners/partner.ts` — 搭档工具策略与 codex 权限枚举
- `src/main/infrastructure/pi/joi-reasoning-tools.ts` — work_dispatch / partner_create / workbench_bind_workspace
- `src/main/infrastructure/workspace/workspace-prompt-boundary.ts` — 验收检查与读边界
- `src/main/infrastructure/pi/pi-safety-net.ts`、`pi-conversation-extensions.ts`、`src/shared/conversations.ts` — cc-safety-net 挂载点
- `src/main/application/joi/joi-system-prompt.ts` — 治理线
- `docs/06-security-and-operations.md` — 安全不变量(第 6 行 leader 工具描述已过时)