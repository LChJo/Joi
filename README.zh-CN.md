<img src="resources/branding/icon.svg" width="80" alt="Joi 图标" />

# joi

[English](README.md) · **简体中文** · [下载桌面版 v0.2.3](https://github.com/LChJo/Joi/releases/tag/v0.2.3) · [Android 客户端](apps/joi_mobile/README.md)

[![CI](https://github.com/LChJo/Joi/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/LChJo/Joi/actions/workflows/ci.yml)
[![License](https://img.shields.io/badge/license-Apache--2.0-blue)](LICENSE)

**Joi 是运行在你电脑上的多智能体助手。** 你可以直接和 Joi 聊，也可以把任务交给一群 AI 伙伴。每个群有自己的资料、工作区和任务记录。回到群里，选中原来的任务就能继续。

比如，你想用三份访谈做一期周刊。小墨写稿，小绘同时设计封面，小播等正文和封面就绪后安排发布。打开右侧的“目标”，就能看到谁在做什么、下一步在等谁。

![灵感周刊群聊。中间是小墨和小绘的进度，右侧是写稿、设计和发布的分工](docs/assets/readme/zh-CN/group.png)

[快速开始](#快速开始) · [截图](#截图) · [核心特性](#核心特性) · [架构](#架构) · [配置](#配置) · [开发](#开发) · [文档](#文档) · [常见问题](#常见问题与故障排查)

## 快速开始

1. 从 [GitHub Releases](https://github.com/LChJo/Joi/releases/latest) 下载 Windows x64 的 `.exe` 或 Apple 芯片 Mac 的 `.dmg`。签名情况见[项目状态](#项目状态)。
2. 首次打开时，设置至少 6 个字符的管理密码。你可以先选“稍后连接”浏览界面。要让 Joi 执行任务，请在“全部功能 → 模型连接”中接入模型。
3. 在首页说出目标，让 Joi 选择群聊，或自己指定一个群。也可以点“新建群聊”，从 [12 个预设场景](src/shared/starter-scenes.ts) 中选择，例如编辑部、代码审查和专题调研。

试试把三份访谈作为附件发给 Joi，再告诉它你想要什么。

> 根据这三份访谈，为周五的周刊写一篇关于 AI 协作的文章。每位受访者保留一句原话。先给我看提纲和封面草图。

开发者可以[从源码运行](#从源码运行)。如果只想从手机跟进任务，请先在电脑上启动 Joi，再[配对 Android 设备](#在手机上继续)。

## 截图

以下画面来自 v0.2.3 的桌面界面和配套的 Flutter 客户端。群聊、信件和投票结果均为示例数据。

### 从首页进入任务

“读者研究”群交回投票报告后，你可以直接请 Joi 按读者选出的主题筹备下一期。点回执上的“进入群聊”就能打开对应任务。右侧“全部动态”列出待回答的问题、进行中的任务和最近完成的工作。

![Joi 首页显示读者投票报告、周刊任务回执和全部动态](docs/assets/readme/zh-CN/home.png)

### 区分长期约定和本次要求

同一群里，“第 07 期”和“订阅页文案”有各自的任务页签和草稿。选中任务后，打开“需求”查看原始请求、补充、修订和教训。比如，“先看封面草图”只适用于这一次，可以点“转为临时需求”。各期通用的写作规范可以放进“群资料”，也可以附上 UTF-8 文本文件。

![需求面板按编号列出原始要求、交稿时间的修订和临时的看稿要求](docs/assets/readme/zh-CN/requirements.png)

### 给另一个群寄信

在群里 `@` 其他群可以寄信。比如，编辑想确认周刊几点发布，收件群的回复会回到原来的对话。如果邮件生成了任务单，点“查看任务单”就能跟进。隐藏后仍可从原信重新打开。

![桌面邮箱里显示周刊发布时间的回信和对应的邮件任务单](docs/assets/readme/zh-CN/mail.png)

### 查看和导出全文

首页先显示长回答的预览。打开全文或群聊报告，可以复制正文，也可以导出 Markdown、PDF 或 PNG。报告按选中的版本导出。导出邮件时只保存当前这封信的正文，附件需另存。浏览器端支持复制全文，文件导出请用桌面端或 Android 客户端。

![读者投票的完成报告列出结论、交付文件和成员分工，导出菜单提供复制、MD、PDF 和 PNG](docs/assets/readme/zh-CN/report.png)

### 在手机上继续

在电脑的“设备连接”中显示配对二维码，用 [Android 客户端](apps/joi_mobile/README.md)扫码。保持桌面端运行，就能在手机上回答问题、切换任务、收发群邮件。长按正文可跨段落选取文字。已加载的全文可以离线导出。

| Joi 首页 | 群聊分工 | 合并收件箱 |
| --- | --- | --- |
| ![手机上查看读者投票结果和任务回执](docs/assets/readme/zh-CN/android-home.png) | ![手机上查看两位伙伴的进度和结论](design/ui-redesign/previews/android-group.png) | ![手机上查看各群及飞书来信](design/ui-redesign/previews/android-mail.png) |

## 核心特性

| 场景 | 操作 |
| --- | --- |
| 多个任务同时推进 | 在群里选择“续聊”或“新任务”。`@` 伙伴可以直接补充要求。点击伙伴的进度卡查看对话、工具记录和结论。 |
| 交付文件 | 在报告里查看本次交付。桌面端还可从消息打开工作区内可访问的文件或目录。浏览器和手机展示文件信息。 |
| 定时任务 | 选定群和执行时间，按计划发起新任务，或在已有任务结束后继续。 |
| 跨群和外部协作 | 群邮箱支持草稿、附件、回信和归档。也可以通过[远程写信](#远程写信)接收网页、HTTP 或飞书来信。 |
| 模型与技能 | 可接入多个模型来源，支持 OpenAI 和 Anthropic 兼容接口。在设置中按需启用本机技能。 |
| 用量统计 | 按日期、时段、模型和工作台查看本机记录的 Token 用量，找出消耗较高的任务。 |
| 多端访问 | 可在可信局域网中使用浏览器，也可部署[浏览器中继](docs/11-browser-remote-relay-deployment.md)。Android 优先通过 iroh 直连，必要时使用中继。各端独立保存语言偏好。 |

## 架构

唯一全局 **joi** 编排者使用 **Pi** 规划任务。每个群对应一个工作台（Workbench），分别保存上下文和工作记录。Joi 可以把工作项（Work）交给本机伙伴或局域网中的 A2A 伙伴。工作项声明依赖和访问权限（`READ`、`WRITE` 或 `NONE`），结果（WorkResult）归入所属工作台。

### 为什么做 joi

一项工作可能跨越几天，中途需要你回答问题、调整方向或确认交付。Joi 把消息、定时唤醒和恢复请求作为事件处理。运行时在本地 SQLite 中保存身份、记忆、事件和任务进度，重启后据此恢复。模型会话结束后，工作记录仍在。

### 伙伴和工作台如何积累经验

伙伴从已验收的结果中学习处理同类工作的办法。工作台保留你的约定和反馈，供后续任务参考。对于参与[策略进化](docs/adr/0020-bounded-strategy-evolution.md)的工作台，候选方法先接受独立评测，再小范围试用。已启动的目标沿用原方法。

![伙伴和工作台分别从已验收的工作结果中积累经验](docs/assets/dual-evolution.svg)

### 运行时分层

![joi 架构总览](docs/assets/architecture.svg)

Joi 使用 Electron 桌面应用托管运行时。React 渲染进程通过 `/api/v1` 调用业务接口。

[仓库指南](AGENTS.md)规定各层职责，[架构检查脚本](scripts/architecture-boundaries.mjs)检查依赖边界。

| 层 | 职责 | 示例 |
| --- | --- | --- |
| `src/main/domain/` | 纯 TypeScript 领域模型；不导入 Electron、Node 运行时 API、SQLite、HTTP、文件系统或 A2A SDK。 | `domain/work`、`domain/workbench`、`domain/partners`、`domain/statistics` |
| `src/main/application/` | 编排 ports 与领域行为；不实现传输、SQL、Electron 生命周期或凭据存储。 | `application/joi`、`application/partners`、`application/actors`、`application/ports` |
| `src/main/infrastructure/` | 实现 ports：Pi、SQLite、`safeStorage`、A2A、iroh、artifact。 | `infrastructure/pi`、`infrastructure/persistence`、`infrastructure/remote` |
| `src/main/interfaces/` | 把 HTTP `/api/v1` API 映射到应用服务与共享 DTO。 | `interfaces/http/routes/` |
| `src/main/composition/` | 组合根与桌面 runtime worker。 | `composition/runtime-host.ts`、`runtime-worker.ts` |
| `src/renderer/` | 仅使用共享 DTO 与 `/api/v1` 的 React UI。 | `Console.tsx`、`ChatTimeline.tsx`、`TaskRequirements.tsx` |

### 数据与调度

- [数据库模块](src/main/infrastructure/persistence/runtime-database.ts)使用 Node 内置的 `node:sqlite`，按版本顺序执行 [SQL 迁移](resources/migrations/)。
- Hub 暴露 HTTP `/api/v1` API，默认只监听本机回环地址。渲染进程定期轮询状态。
- [Actor 树](src/main/application/actors/actor-tree.ts)由根节点统一调度。设计依据见 [ADR 0009](docs/adr/0009-actor-tree-single-root-tick.md)。
- 外部副作用先进入 outbox，并使用稳定幂等标识（见 [`AGENTS.md`](AGENTS.md) 的 “Development discipline”）。

### 运行时默认值

| 项目 | 默认值 |
| --- | ---: |
| 局域网 Web 端口 | `43130` |
| 单生命主唤醒并发 | `1` |
| 协作者并发 | `4` |
| 单 Endpoint 并发 | `2` |
| 每日自主唤醒额度 | `24` |
| 每日 A2A 调用额度 | `100` |
| 空闲探索门槛 | `120` 分钟 |
| 每日空闲探索上限 | `3` |
| 默认安静时段 | `23:00–07:00` |

用户消息、用户授权和系统恢复不消耗“自主唤醒”额度，但仍受并发和总调用额度约束。

---

## 配置

### 环境变量

Joi 启动时读取环境变量，应用内设置保存在 SQLite 中。程序不加载 `.env` 文件。

| 变量 | 作用 | 默认值 | 来源 |
| --- | --- | --- | --- |
| `JOI_TEST` | 测试模式：隔离 `userData`、跳过单实例锁、loopback 使用随机端口。 | 未设置（视为 `0`） | `src/main/index.ts` |
| `VITE_DEV_SERVER_URL` | 加载 Vite 开发服务器而非内嵌 UI。 | 未设置 | `src/main/index.ts` |
| `JOI_ANTIGRAVITY_OAUTH_CLIENT_ID`、`JOI_ANTIGRAVITY_OAUTH_CLIENT_SECRET` | 使用 Antigravity 订阅时，在启动 Electron 前同时设置 Google 桌面 OAuth 客户端 ID 和密钥。 | 未设置 | `src/main/infrastructure/pi/pi-antigravity-authorization.ts` |
| `JOI_RELAY_HOST_TOKEN` | 浏览器中继主机令牌。 | `""` | `src/relay/index.ts` |
| `JOI_RELAY_BIND_ADDRESS` | 浏览器中继绑定地址。 | `127.0.0.1` | `src/relay/index.ts` |
| `JOI_RELAY_PORT` | 浏览器中继端口。 | `8787` | `src/relay/index.ts` |
| `JOI_RELAY_STATIC_DIRECTORY` | 浏览器中继静态目录。 | `dist/renderer` | `src/relay/index.ts` |
| `JOI_PARTNER_ENV_PASSTHROUGH` | 允许透传给搭档 shell 命令的敏感环境变量名，逗号分隔。 | `""` | `src/main/infrastructure/pi/pi-coding-tool-factory.ts` |
| `JOI_AGENTS_SKILLS_DIR` | 覆盖 `~/.agents/skills` 扫描目录。 | 未设置 | `src/main/infrastructure/pi/pi-sdk-skill-catalog.ts` |
| `JOI_CLAUDE_SKILLS_DIR` | 覆盖 `~/.claude/skills` 扫描目录。 | 未设置 | `src/main/infrastructure/pi/pi-sdk-skill-catalog.ts` |
| `JOI_CODEX_SKILLS_DIR` | 覆盖 `~/.codex/skills` 扫描目录。 | 未设置 | `src/main/infrastructure/pi/pi-sdk-skill-catalog.ts` |
| `JOI_NATIVE_WRITE_TESTS` | 开启原生写工具测试。 | 未设置（跳过） | `tests/native/local-workspace-write.test.ts` |
| `JOI_NATIVE_TOOL_SMOKE` | 开启 Codex 原生写工具冒烟测试。 | 未设置（跳过） | `tests/native/local-workspace-write.test.ts` |
| `JOI_RELAY_SMOKE_URL` | 已部署中继的外部验收目标（Rust 测试）。 | 未设置（`#[ignore]`） | `native/joi-remote/tests/deployed_relay.rs` |
| `CARGO`、`ANDROID_HOME`、`ANDROID_NDK_HOME` | 定位原生构建工具链。 | 自动探测 | `scripts/build-native-remote.mjs` |
| `CSC_IDENTITY_AUTO_DISCOVERY` | 在 CI 中设为 `false` 以关闭代码签名自动发现。 | 未设置 | `.github/workflows/ci.yml` |

### 端口

| 端口 | 用途 | 来源 |
| --- | --- | --- |
| `43130` | loopback API/UI 端口（`JOI_TEST=1` 时为随机临时端口）。 | `src/main/composition/runtime-host.ts` |
| `43715` | Vite 开发服务器，`127.0.0.1`，`strictPort: true`。 | `vite.config.ts` |
| `8787` | 浏览器远程中继默认端口。 | `src/relay/index.ts` |
| `43130` | 默认局域网 Web 端口；仅能选择 RFC1918 地址。 | `src/main/infrastructure/operations/system-settings-service.ts`、`src/main/interfaces/http/runtime-listeners.ts` |

### 应用内设置

设置保存在 SQLite 中（`src/shared/system-settings.ts`）：

- `uiLocale` —— `system` / `en` / `zh-CN`。
- LAN 监听 —— 开关、所选 RFC1918 地址、端口与风险确认。
- `launchAtLogin`。
- `joiSkills` —— 已勾选的本机 Skill 名称。
- 模型来源、工作台绑定、人格、Routine 与预算。

### 远程写信

在桌面端打开“设置 → 设备连接 → 远程写信”，为不同使用者分别创建密钥。密钥只显示一次，请妥善保存。在现有 HTTPS 地址后加上 `/write`，把地址和密钥分开发给对方。创建密钥不会开启网络访问。

**只把密钥交给可信的人。** 持有人可以给 Joi 或指定群寄信，按回执查收回复，也可以在写信页授权飞书机器人并选择收件人。群任务可以在现有审批规则下使用该群的历史、工作区和工具。不同密钥的信件相互隔离。

写信页展示该密钥最近受理的 100 封信。邮箱每 33 秒检查一次来信。飞书转发和随附说明在符合配对条件时会合为一封信。详见[网页、HTTP、回调和飞书接入指南](design/ui-redesign/remote-write.md)。

---

## 目录结构

```text
joi/
├── .agent/            # 面向 Agent 的命令索引（dev / verify / i18n / package / clean）
├── .github/workflows/ # CI “quality”：windows-latest + macos-latest
├── apps/
│   └── joi_mobile/    # Flutter Android 受限远程客户端
├── docs/              # 产品、架构、协议与验收文档 + adr/ + design/
├── native/
│   └── joi-remote/    # Rust iroh 远程传输 crate
├── public/            # 静态 favicon
├── resources/
│   ├── branding/      # 应用图标源（icon.svg / icon.png）
│   ├── fonts/         # 离线导出字体 NotoSansSC.ttf（OFL）
│   ├── licenses/      # 第三方许可证文本
│   ├── locales/       # 唯一 i18n 源：en/ 与 zh-CN/
│   └── migrations/    # SQLite 迁移脚本与说明
├── scripts/           # 构建、打包、i18n 与边界审计脚本
├── src/
│   ├── main/          # Electron 主进程：domain / application / infrastructure / interfaces / composition
│   ├── preload/       # 桌面窄桥（index.cts）
│   ├── relay/         # 浏览器远程中继
│   ├── renderer/      # React 同构 UI（桌面 + 局域网 + 远程网页）
│   └── shared/        # 跨层 DTO 与 i18n
├── tests/             # unit / integration / contract / renderer / architecture / native / relay / e2e
├── AGENTS.md          # 仓库指南：事实源、分层边界、验证范围
├── package.json       # 脚本、依赖、engines、electron-builder 配置
└── tsconfig*.json / vite.config.ts / vitest.config.ts / playwright.config.ts
```

---

## 技术栈

| 层 | 技术 | 版本 | 来源 |
| --- | --- | --- | --- |
| 语言 | TypeScript | `6.0.3` | `package.json#devDependencies` |
| 桌面壳 | Electron | `43.1.1` | `package.json#devDependencies` |
| UI | React + react-dom | `19.2.7` | `package.json#dependencies` |
| 构建器 | Vite + `@vitejs/plugin-react` | `8.1.4` / `6.0.3` | `package.json`、`vite.config.ts` |
| UI 组件 | `@radix-ui/themes` | `3.3.0` | `package.json#dependencies` |
| 持久化 | Node `node:sqlite`（`DatabaseSync`） | 内置 | `src/main/infrastructure/persistence/runtime-database.ts` |
| HTTP | Node `node:http` + `/api/v1`（桌面端轮询状态，见 [ADR 0009](docs/adr/0009-actor-tree-single-root-tick.md)） | 内置 | `src/main/interfaces/http/` |
| 中继 WebSocket | `ws` | `^8.18.3` | `package.json#dependencies` |
| 推理基座 | `@joi-pi/pi-agent-core`、`@joi-pi/pi-ai`、`@joi-pi/pi-coding-agent` | [0.2.0](https://github.com/LChJo/Joi-pi/releases/tag/joi-sdk-v0.2.0) | `package.json#dependencies` |
| A2A 客户端 | `@a2a-js/sdk` | `0.3.14` | `package.json#dependencies` |
| 搭档引擎 | `@anthropic-ai/claude-agent-sdk`、`@openai/codex-sdk` | `0.3.251` / `0.151.0` | `package.json#dependencies` |
| 原生传输 | Rust crate `joi-remote`、`iroh` | `=1.0.2` | `native/joi-remote/Cargo.toml` |
| 移动端 | Flutter / Dart（`joi_mobile`） | Dart `^3.11.5` | `apps/joi_mobile/pubspec.yaml` |
| 测试 | Vitest + `@vitest/coverage-v8`、Playwright | `4.1.10`、`1.61.1` | `package.json`、`vitest.config.ts` |

---

## 开发

### 从源码运行

需要图形桌面环境、Node.js `>=24.12.0 <25` 和 npm `>=11.0.0`。版本要求见 [package.json](package.json) 和 [.npmrc](.npmrc)。

```bash
git clone https://github.com/LChJo/Joi.git
cd Joi
npm ci
npm run dev
```

`npm start` 也能启动开发环境。Vite 默认监听 `127.0.0.1:43715`，把 `/api` 请求转发到 `127.0.0.1:43130`。用 `npm run app:run` 构建并启动生产版时，还需要 Rust 和 Cargo。Android 构建另需 Flutter SDK 和 Android NDK。

### 按改动范围验证

根据实际 diff 和受影响调用方，按 [`AGENTS.md`](AGENTS.md) 与[验证范围表](.agent/commands/verify.md)选择检查。局部代码修改先跑相关测试文件、TypeScript 检查和定向 lint；文档修改检查 diff、链接和命令。例如：

```bash
npx vitest run tests/renderer/automation-panel.test.tsx
npm run typecheck
npx eslint src/renderer/AutomationPanel.tsx tests/renderer/automation-panel.test.tsx --max-warnings 0
```

根据改动范围补充集成、契约、Electron 或原生测试。涉及构建或打包时再检查相应产物。`npm run check` 用于全量验收。CI 和发布检查单独运行。

### 脚本

所有命令都由 `package.json#scripts` 定义。

| 命令 | 说明 |
| --- | --- |
| `npm run dev` / `npm start` | 开发态：构建主进程、启动 Vite、监听 TypeScript、启动 Electron。 |
| `npm run app:run` | 完整生产构建后用 Electron 本地运行。 |
| `npm run typecheck` | `tsc -b tsconfig.json`。 |
| `npm run lint` | ESLint (`--max-warnings 0`)。 |
| `npm run test` | 运行 Vitest。 |
| `npm run test:coverage` | 带覆盖率的 Vitest。 |
| `npm run test:renderer` / `test:integration` / `test:contract` | 定向测试层。 |
| `npm run test:e2e` | 生产构建后运行 Playwright Electron E2E。 |
| `npm run build:prod` | `rimraf dist` 后依次构建原生桌面、renderer、Electron 与中继。 |
| `npm run build:renderer` / `build:electron` / `build:relay` | 单个构建目标。 |
| `npm run build:native:desktop` | 构建 iroh sidecar（需要 Rust Cargo）。 |
| `npm run build:mobile:android` | 构建 Android APK（需要 Flutter + Android NDK）。 |
| `npm run check:boundaries` | 强制校验架构边界。 |
| `npm run package` / `package:win` / `package:mac` / `package:dir` | 用 electron-builder 打包当前平台、Windows NSIS、macOS DMG 或 unpacked 目录。 |
| `npm run package:verify` | 构建并审计打包内容。 |
| `npm run remote:relay` / `remote:relay:package` | 运行或打包浏览器中继。 |
| `npm run i18n` / `i18n:check` / `i18n:stats` | 生成、检查与统计文案覆盖率。 |
| `npm run assets:icons` | 重新生成应用图标。 |
| `npm run clean` | 清理可重建产物。 |

### 测试与质量

- 覆盖率门槛为 statements、branches、functions、lines 均 `90`（`vitest.config.ts`）。
- E2E 用 Playwright 驱动真实 Electron 窗口（`tests/e2e/`）。
- push、pull request 及 **Actions → quality → Run workflow** 均触发 Windows/macOS 质量门禁：安装依赖、国际化、typecheck、lint、生产构建、coverage 和 Electron E2E（`.github/workflows/ci.yml`）。
- 只读版本规划比较包及锁文件根版本与 GitHub Latest；仅 `main` 版本升级或首次发布才生成 Windows NSIS `.exe`、macOS `.dmg` 并上传 `joi-windows` / `joi-macos` Artifacts，保留 14 天。普通提交、PR 及其他分支跳过安装包和 Release，手动运行同样受版本门禁约束。
- 双平台全部通过后，独立任务再次检查 Latest，自动生成上一版本至当前提交的版本说明，再将两个安装包和 `SHA256SUMS.txt` 上传草稿并公开为 Latest。说明为空或生成失败则停止发布；已公开版本不覆盖，同提交可恢复中断草稿。打包进程保持 `--publish never`，只有发布任务持有自动 `GITHUB_TOKEN` 的写权限，无需个人 Token。

### 国际化

- 唯一事实源是 `resources/locales/`（`en/`、`zh-CN/` 和 `manifest.json`）。
- `npm run i18n:stats` 报告覆盖率；`npm run i18n:check` 已接入 `prebuild:prod` 门禁。
- 架构与维护步骤见 [`docs/20-internationalization.md`](docs/20-internationalization.md)。

### 打包

- `electron-builder` 产出 Windows NSIS 与 macOS DMG 安装包（`package.json#build`，appId `com.aimana.joi`，输出目录 `release-joi/`）。
- Android release APK 输出到 `release-joi-mobile/`，当前使用调试签名（见 [`docs/design/joi-android-c-package-verification.md`](docs/design/joi-android-c-package-verification.md)）。
- 构建产物和 `release-*/` 不纳入版本库。

---

## 项目状态

[v0.2.3](https://github.com/LChJo/Joi/releases/tag/v0.2.3) 已通过 [Windows 和 macOS 的自动化检查](https://github.com/LChJo/Joi/actions/runs/52515158440)，发布页包含两个安装包和 `SHA256SUMS.txt`。Windows 安装包未签名。macOS 应用使用临时签名（ad hoc），未经 Apple 公证。Android APK 需[单独构建](apps/joi_mobile/README.md)。

项目仍在早期开发阶段。真实 A2A 对接、跨设备测试、长时间运行和人工无障碍验收有单独的验证要求。详见[发布验收报告](docs/09-release-validation-report.md)和[路线图](docs/07-roadmap-and-acceptance.md)。

---

## 文档

- [桌面群聊、任务和交付](design/ui-redesign/spec.md)
- [Android 操作与验收](design/ui-redesign/mobile-spec.md)
- [远程写信与飞书接入](design/ui-redesign/remote-write.md)
- [Joi、Pi 和工作台的职责](docs/adr/0002-unique-joi-pi-workbench-orchestration.md)
- [来源与术语](docs/00-sources-and-glossary.md)
- [产品需求](docs/01-product-requirements.md)
- [交互与页面规格](docs/02-ux-specification.md)
- [系统架构](docs/03-system-architecture.md)
- [领域模型与运行时](docs/04-domain-and-runtime.md)
- [A2A 集成协议](docs/05-a2a-integration.md)
- [安全与运维](docs/06-security-and-operations.md)
- [路线图与验收](docs/07-roadmap-and-acceptance.md)
- [参考后端调研与吸收清单](docs/08-reference-backend-assessment.md)
- [发布验收报告](docs/09-release-validation-report.md)
- [需求追踪矩阵](docs/10-requirements-traceability.md)
- [浏览器远程中继部署](docs/11-browser-remote-relay-deployment.md)
- [原生 iroh 中继部署](docs/12-native-iroh-relay-deployment.md)
- [原生 Android 远程手动测试](docs/13-native-android-remote-manual-test.md)
- [多 Agent 运行时评估](docs/14-joi-multi-agent-runtime-assessment.md)
- [Agent 核心完整度](docs/15-agent-core-completeness.md)
- [结果导出验收](docs/19-result-export-acceptance.md)
- [国际化](docs/20-internationalization.md)
- 架构决策记录：[`docs/adr/`](docs/adr/)

面向 Agent 的命令索引：[`.agent/commands/`](.agent/commands/README.md)。

---

## 常见问题与故障排查

**Joi 需要云端账号或远程后端吗？**
Joi 的运行时和数据库都在你的电脑上。使用在线模型、远程伙伴、飞书或中继时，Joi 会连接相应服务。模型服务可能需要单独的账号或密钥。

**我的凭据存在哪里？**
通过 Electron `safeStorage` 存储（`src/main/infrastructure/security/electron-credential-vault.ts`）。若 `safeStorage` 不可用，Joi 会阻止新的 Agent 调用，避免明文保存密钥。

**有 CLI 吗？**
Joi 没有命令行界面。你可以使用桌面端、网页端或配对的 Android 客户端。

**局域网端口被占用。**
Joi 会停止局域网监听，保留本机回环访问。释放端口或改用其他端口后重试（见[故障处理手册](docs/06-security-and-operations.md)第 12 节）。

**数据库迁移失败怎么办？**
Joi 进入只读恢复模式。导出诊断并从备份恢复（见[故障处理手册](docs/06-security-and-operations.md)第 12 节）。

**安装包有签名吗？**
Windows 安装包未签名，macOS 应用使用临时签名且未经公证。详见[项目状态](#项目状态)。

**数据保存在哪里？**
保存在 Electron `userData`（SQLite 数据库、artifact 与备份）。测试始终使用一次性临时目录，不会读取你的真实 `userData`。

**为什么没有 `.env` 文件？**
Joi 只读取少量环境变量，其余设置保存在 SQLite 中。仓库里没有 `.env.example`，也不存在 `.env` 加载机制。

---

## 贡献

1. 把每个行为变更映射到已记录的验收标准。
2. 先写并运行一个失败测试，再实现。
3. 外部副作用必须经过 outbox，并使用稳定幂等标识。
4. 测试使用一次性 SQLite、`userData` 与凭据替身——绝不读取真实 Electron `userData`。
5. 绝不记录或输出 token、cookie、CSRF、消息正文、persona、memory 文本或 A2A payload。
6. 交付前完成[按改动范围验证](#按改动范围验证)，说明实际结果及相关未验证范围。
7. 遵守 [`AGENTS.md`](AGENTS.md) 中的分层边界，并在 `scripts/architecture-boundaries.mjs` 中登记每个新增生产目录。

完整仓库指南见 [`AGENTS.md`](AGENTS.md)，命令索引见 [`.agent/commands/`](.agent/commands/README.md)。

---

## 许可证

**joi 以 Apache License 2.0 发布** —— 完整许可证文本见 [`LICENSE`](LICENSE)，标准原文见 <https://www.apache.org/licenses/LICENSE-2.0>。Copyright 2026 aimana。

随项目打包的第三方许可证文本位于 `resources/licenses/`；离线字体 `resources/fonts/NotoSansSC.ttf` 使用 SIL Open Font License 1.1（`resources/fonts/OFL.txt`）。这些随包组件各自保留其原有许可证。

你可以依据 Apache-2.0 使用、修改与再分发本项目，包括其明示的专利授权（第 3 节）；第 7、8 节分别免除担保与责任。

---

## 致谢

- **Joi SDK**（Pi 智能体运行时） —— `@joi-pi/pi-agent-core`、`@joi-pi/pi-ai`、`@joi-pi/pi-coding-agent`。
- **A2A Protocol** 及其 JavaScript SDK —— `@a2a-js/sdk` `0.3.14`。
- **Claude Agent SDK** 与 **Codex SDK** 提供原生搭档引擎。
- **iroh** 提供点对点远程传输。
- **Flutter** 支撑 Android 远程客户端。
- **Noto Sans SC**（SIL OFL 1.1）用于离线导出。
- 保留早期版本使用的 **AI Berkshire** MIT 许可声明。
