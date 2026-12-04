# ADR 0014：Claude/Codex 官方 Agent SDK 适配与 Joi 事件表面

- 状态：accepted
- 日期：2026-08-31
- 取代：ADR 0004 中基于 `@rd-efficiency/agentsdk` 的本地 CLI 实现部分

## 背景

共享 agentsdk 间接锁定旧 Codex SDK/CLI，并引入 Joi 不拥有的 conversation store 与供应商消息结构。它让 App 内依赖可能遮蔽用户 PATH 上的新 CLI，也使 Claude/Codex 的权限、恢复和错误语义难以分别按官方能力表达。

## 决策

- 删除 `@rd-efficiency/agentsdk`、Mana conversation store 代码与组合根接线；历史 025 表保留但不再读写。
- Claude Code 由 `@anthropic-ai/claude-agent-sdk` 的 `query` 驱动，启用 partial messages，显式使用用户 PATH 中的 Claude 可执行文件。认证交由用户 CLI 按本机配置处理，保留 SDK 默认设置来源与进程环境（包括显式 `ANTHROPIC_API_KEY`）；Joi 不读取或复制登录凭据，也不以环境 API key 是否存在作为前置门禁；resident 通过官方 `resume` 恢复。
- Codex 由 `@openai/codex-sdk` 的 `Codex/startThread/resumeThread/runStreamed` 驱动，模型名原样传递，系统提示词进入 `config.developer_instructions`。只使用用户安装的 Codex CLI；嵌套启动时继续移除四个上层 Codex 环境覆盖。
- 应用层定义 Joi 自有、A2A 风格的安全事件：message、status、artifact、tool activity。基础设施必须先丢弃工具参数、命令、结果、reasoning、供应商错误正文和完整绝对路径，再越过端口；应用 projector 再转换为现有 Agent conversation DTO。tool activity 事件另携带不透明的 `toolCallId` 与一行 ≤200 字符的摘要——两者都不属于上述禁载荷类别；摘要里的绝对路径缩写为「盘符/根 + 末三层」。本机 pi 引擎还有一个显式、可选、**非事件**的工具轨迹通道用于本机调试：它在基础设施内先脱敏凭据、限定单条 ≤8 KB，只写本机 SQLite 并按需读取，因此事件层仍然"先丢弃工具参数、命令、结果"；Claude/Codex 适配器同样接通此本机通道。
- Codex 不再使用工具白名单 UI，改为显式 `sandboxMode`、network、web search 权限；approval 固定 `never`，禁止 `danger-full-access`。配置写入不可变 revision 的 `engine_config_json`。
- 新 Codex revision 默认 workspace-write、network=true、web=live；approval 固定 `never`，不提供 `danger-full-access`（等效于 CLI 的 `--sandbox workspace-write -a never`，而非 `--dangerously-bypass-approvals-and-sandbox`）。旧空工具列表映射为兼容的 workspace-write/network=true/web=live；旧非空列表仅 shell/apply_patch 赋予 workspace-write，仅 web_search 赋予 network/live。
- 官方会话引用格式固定为 `native-agent:v1:<claude|codex>:<id>`。旧无标签引用不恢复、不重放历史正文；成功 turn 后写入新引用。
- probe 必须调用相同官方适配器，使用无工具最小请求；只返回和记录稳定原因码。
- 生产包保留两个 SDK 的 JavaScript bridge，同时排除 Codex CLI 包及 Claude/Codex 平台二进制。

## 后果

Claude 与 Codex 能独立升级并按官方契约测试；用户 CLI 所有权与 App 依赖边界清晰。旧 resident 会话第一次运行会开启新官方 session，这是有意的安全切换，不进行 transcript 转换。官方 SDK 仍可能把 CLI 包作为 npm 传递依赖安装到开发树，但 resolver 不选择 App `node_modules/.bin`，打包清单也显式排除平台二进制。

## 2026-09-26 修订（AC-60 / AC-61 / AC-62）

工具 activity 事件新增不透明 `toolCallId` 与一行 ≤200 字符脱敏摘要（不含参数正文）。pi 引擎另接一条非事件的 `onToolTrace` 本机通道，把每次工具调用的完整命令与输出（凭据脱敏、路径保留、单条 ≤8 KB）落 `workbench_agent_tool_traces`，只在桌面按写权限按需读取。

## 2026-09-27 修订（路径缩写）

事件表面与展示投影对绝对路径的处理从「整段丢弃」改为「缩写后显示」：conversation 条目、tool activity 摘要、WorkResult 摘要、首页卡片结论、统计标签、workbench 上下文快照以及 LAN/远端响应统一缩写为「盘符/根 + 末三层」（`src/main/domain/text/path-abbreviation.ts`，幂等，重复脱敏不会继续吃掉路径段）。凭据的掩码规则一字未改；`onToolTrace` 私密通道仍保留完整路径，因此「摘要里看不到的东西，展开后仍看得到」这一对比仍然成立。诊断链路不受影响，仍整条拒写含路径的事件。上一条修订中「载荷禁止条款逐字不变」由此被本条取代。

## 2026-09-27 修订（native 工具行的可读标签）

工具 activity 事件的 `started` 帧此前只带 `toolCallId` / `toolName` / `state`。pi 引擎一直额外带一行摘要（由工具**参数**派生，脱敏并限定 ≤200 字符），两个 CLI 引擎没有，于是同一个 UI 里 pi 的工具行有内容、Claude/Codex 的行只有内部工具名——`apply_patch`、`shell` 这种。

现在两个 CLI 引擎也带一行标签，但**由工具名派生，不由参数派生**（`toolCallLabel`，见 `src/main/application/partners/tool-trace-presentation.ts`）。本条不是放松上面「参数、命令、结果一律先丢弃再越过端口」的约束，而是维持它：一个 shell 命令的正文正是这条规则针对的东西，而工具名是标识符、不是载荷。

因此两引擎的摘要**刻意不同**：pi 的由参数派生，CLI 的由名字派生。差异来自参数来源不同——pi 的参数由 joi 自己产生，CLI 的参数来自一个不可观测的黑盒——而不是实现不一致。若将来要让两者完全一致，需要先改本 ADR 的载荷约束。

## 2026-09-18 修订（AC-33 / AC-55 / AC-62）

已配置的 Claude 不应被环境 API key 检查误判为未安装。health 只检查用户 CLI；probe、ephemeral 和 resident 统一交由原生 CLI 处理认证。仅用户发起的无工具真实 probe 成功才代表调用可用；原生认证失败继续归一为安全原因码。

## 2026-12-04 修订（Codex 默认权限与现状对齐）

808f854 已把新 Codex revision 默认从 `network=false、web=disabled` 改为 network=true、web=live（`DEFAULT_CODEX_PERMISSIONS`），本条决策中的默认权限描述随之更正为 workspace-write + network + live search + `approvalPolicy=never`。这对应 Codex CLI 的 `--sandbox workspace-write -a never`：保留 OS 沙箱、只免审批，与「禁止 `danger-full-access`」的约束一致。docs/03、docs/07（AC-65）与 docs/10 此前已按新默认表述，本修订消除 ADR 与它们的滞后。

## 2026-12-04 修订（Claude 搭档运行一律 acceptEdits）

Claude 搭档运行（ephemeral/resident）此前按 `workspacePath` 分流：有工作区用 `acceptEdits`，无工作区用 `plan` 并限 `maxTurns=1`。现统一为 `acceptEdits`，与 Codex 的 workspace-write 默认对称；`plan` 仅保留给无工具 probe。无工作区运行的 `CLAUDE_WORKSPACE_TOOLS` 收窄（Bash/Edit/Write 等仅在有工作区时可用）不变，probe 仍为 `plan` + 空工具 + 单轮，gated Work 的 READ 上限仍由 PreToolUse hook 拦截（ADR 0028）。

## 2026-12-04 修订（原生工具的本机可观测性）

Claude/Codex 与 Pi 共用独立、可选的 `onToolTrace` 本机通道；本修订取代早期「Claude/Codex 适配器不接线」的限制。SDK 工具完成帧的参数、结果、退出码和错误只在基础设施映射，经凭据脱敏和大小限制后入本机私密轨迹表，不进入公共事件、SSE、远端或诊断。详情可用性由实际存储事实投影；没有轨迹的历史调用不提供详情入口。Claude 完整工具块补全流式开始帧的参数，进度帧可恢复关联身份，后台任务使用独立身份避免与启动调用的回执混淆。Codex 非致命错误投影为固定安全提示，回合终态仍由官方 turn 事件判断。原生运行失败后收集已产生的部分交付物，不把文件存在视为成功，也不放宽自动重放规则。当前仍使用官方 SDK，不迁移 App Server，不依赖新版本才有的字段。
