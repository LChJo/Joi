# 桌面界面复验

以 [spec](spec.md) 和 [可操作原型](prototypes/index.html#guide) 为基准。验证对象为产品正式入口挂载的组件和真实宿主。只使用合成场景、临时数据目录和本地模型替身。原型数据只用于对照，不能写入用户数据库。

## 复验顺序

1. 选中本次改动的需求和相关视图，记录原型入口、语言、视口、缩放、主题和场景。先写行为回归，再在同尺寸下分别截取基准画面与产品画面。
2. 对齐分栏边界、角色图形、字号、行高、留白、图标、操作区和左右位置。对不同文案按相同状态核对，保留实际模型结果、权限状态及可访问名称。逐项记录偏差，修正后重拍对应状态。
3. 从产品入口操作一次完整流程，核对请求范围、切换与恢复、重复响应以及真实数据库结果。用两条独立执行记录验证并行，截图只提供界面证据。
4. 用窄窗口、英文、暗色、键盘和减少动态效果复查关键路径。检查无横向溢出、不可见操作、焦点丢失或重叠。保留未验证的平台和原因。

| 场景 | 基准 | 必查项 |
| --- | --- | --- |
| 首次使用 | [设置](prototypes/index.html#setup) · [欢迎](prototypes/index.html#welcome) | 密码、连接、跳过、五组十人、空首页与可编辑示例 |
| 首页 | [Joi](prototypes/index.html#joi) · [动态](prototypes/index.html#joi/activity) | Joi 固定、群列表、报告卡、动态计数与收起、版本 |
| 群 | [并行](prototypes/index.html#parallel) · [工作区](prototypes/index.html#group/weekly/files) | 单排标题、四个工具、分工与接力、草稿、滚动、分栏、定向输入 |
| 问题 | [首页](prototypes/index.html#ask-home) · [群](prototypes/index.html#ask-group) · [成员](prototypes/index.html#group/site) | 来源、问题版本、明确提交与过期恢复 |
| 结果 | [汇报](prototypes/index.html#reports) · [读书会](prototypes/index.html#group/book) | 两处同版、历史、导出、续做、定向补充收起 |
| 伙伴交付 | [结论](prototypes/index.html#group/research/work/survey/r0a0) · [工具记录](prototypes/index.html#group/research/chat/survey/r0a0) | 完整正文、并行归属、窄栏表格、逐条阅读、放大还原、展开工具组 |
| 管理 | [建群](prototypes/index.html#new) · [目录](prototypes/index.html#agents) · [归档](prototypes/index.html#archive) · [设置](prototypes/index.html#settings) | 仅建群、目录权限、成员、归档恢复、设置导航、退出 |

## 如何复验

在仓库根目录按[运行说明](../../.agent/commands/README.md)准备环境。浏览器对照使用 Microsoft Edge 和 `agent-browser`。首次执行可先跑一组页面，再运行全部页面。

```powershell
node tests/visual/compare-desktop.mjs home issue ask-home ask-group
node tests/visual/compare-desktop.mjs
```

用 Edge 打开本次运行生成的 `tmp/desktop-review/index.html`。默认左边为原型，右边为产品。切换到「叠加」拖动中线可核对边缘，「差异」显示逐像素差异，下方可查看同一控件的位置和宽高。左右方向键切换场景。单页重拍保留其他条目，完整采集重建索引。运行桌面用例后再次生成索引，左栏底部还会出现 Electron 的实际运行截图。

[采集脚本](../../tests/visual/compare-desktop.mjs)分别打开离线原型和挂载正式组件的[对照入口](../../tests/visual/desktop.tsx)。对照入口只提供本地合成数据，拒绝未覆盖的接口请求。一次采集保留同尺寸原图、差异图、`review.json` 和可离线查看的索引。像素百分比用于定位差异，受时间、内容、语言和焦点影响。脚本另查尺寸、横向溢出、错误提示、工具换行、成员卡位置、并行人数、接力状态和补充的收起与展开。

桌面用例从正式 Electron 入口启动。若本次生产构建已通过且源码未改，直接运行下面的 Playwright 命令。发布前按[打包说明](../../.agent/commands/package.md)重新构建并检查包内容。测试的 `JOI_TEST` 模式为每个进程生成独立数据目录，运行前请清空外部开发服务器及自定义数据目录变量。

```powershell
npm run build:prod
npx playwright test tests/e2e/desktop-redesign.spec.ts tests/e2e/desktop-members.spec.ts tests/e2e/goal-final-delivery.spec.ts --trace off --output tmp/desktop-review-e2e
npx vitest run tests/renderer/desktop-chat.test.tsx tests/integration/desktop-chat.test.ts tests/integration/goal-member-messages.test.ts tests/contract/desktop-chat-http.test.ts
```

### 伙伴交付与工具记录

`node tests/visual/compare-desktop.mjs delivery small-delivery member-tools` 对照 [47 行样例](prototypes/index.html#group/research/work/survey/r0a0)和正式组件。把桌面右栏调整到 320 px，再用 390 × 844 视口复验。核对编号与日期宽度、滚动到表尾后固定表头和短首列、放大后的阅读位置、Esc 焦点恢复、逐条字段及链接、失败次数和独立展开。复验截图位于 `tmp/desktop-review`。

[桌面双任务用例](../../tests/e2e/desktop-members.spec.ts)使用临时数据和本地模型替身。由同一伙伴执行两项任务，第一项仍在输出时，点开第二项的结论。核对 18 行表格、末段强调、最后一条编号和放大返回。第一项的补充与第二项的正文分别留在各自任务中。

### 群聊定时任务

运行 `node tests/visual/compare-desktop.mjs schedule`。在[群标题菜单](previews/group-menu.png)中选择「定时任务」，核对[新建表单](previews/group-schedule.png)选中「读者研究」和「创建新任务」。在[界面测试](../../tests/renderer/desktop-chat.test.tsx)中从左栏另一个空群和顶部群名分别保存计划，核对所选群、独立任务类型和原对话草稿，再从非当前任务页签进入，核对续聊目标。

### 文件行与伙伴最后一轮输出

运行 `node tests/visual/compare-desktop.mjs files report reader delivery small-delivery`。在群聊、报告、工作区、当前目标附件和伙伴对话核对图标与名称起点、字号、数量与箭头的右边缘。核对用户的单个附件和群内单件交付靠右，多件交付左起。右栏缩到 320 px 后复查长名称与目录数量。滚到伙伴对话底部，最后一个文件应完整露出，和操作栏保持间距。实测截图见[报告与文件](previews/delivery-files.png)、[群工作区](previews/workspace.png)和[伙伴对话](previews/member-files.png)。

[双任务用例](../../tests/e2e/desktop-members.spec.ts)让单独的交付接口返回 404，点击第二项任务的「查看结论」仍能读到[伙伴最后一轮正文](previews/member-last-message.png)。[界面测试](../../tests/renderer/desktop-chat.test.tsx)覆盖没有交付编号、正文后的工具与附件、分段长文、历史摘要和跨任务隔离。[大批量交付](../../tests/e2e/goal-artifact-scale.spec.ts)在常规窗口和 480 px 窄窗校验文件夹图标与箭头两端的位置。

## 关键证据

| 复验对象 | 应当观察到的行为 | 用例 |
| --- | --- | --- |
| J01、J03、J07、J09–12、J25–27 | 未连接模型也能完成首启。首页没有演示群聊，目录里有十二个场景、十八位不同成员。用系统目录弹窗替身返回临时目录，创建后从群工作区核对文件名。拖动分栏、切换页面、建群、改名、归档及恢复后仍能返回群聊。 | [首启和群管理](../../tests/e2e/desktop-redesign.spec.ts) |
| J02、J05、J13–15、J28 | 从专用入口建群和在群内要求 Joi 建群，都只建立群。首页单独回答问题后才能分发。独立交付可共享一张回执，每个入口指向各自任务。 | [真实工具与交付](../../tests/e2e/goal-final-delivery.spec.ts) · [建群与分发事务](../../tests/integration/desktop-chat.test.ts) |
| J04、J16、J17、J20–22 | 同群同一位小墨在 A 尚未结束时接手 B。B 先交付，给 A 的补充仅由 A 接收。核对后 A 的需求升至第 2 版，B 留在第 1 版。首页两张汇报卡可分别进入原任务。 | [桌面双任务](../../tests/e2e/desktop-members.spec.ts) · [独立 Pi 会话与迟到回执](../../tests/integration/goal-member-messages.test.ts) |
| J06、J08、J18、J19、J23、J24 | 首页和群里同版汇报对应同一份结果，查看旧版仍使用当时的交付记录。能区分等待资源、等待回答、正在执行和已交付。短标题恢复时不覆盖用户改名。 | [界面状态](../../tests/renderer/desktop-chat.test.tsx) · [报告历史](../../tests/integration/goal-result-history.test.ts) · [文件分页](../../tests/integration/goal-artifact-paging.test.ts) |
| J08、J20、J28 | 首页答案绑定原请求，群内答案绑定原任务及问题版本，普通发言不会替代答案。成员已收到与 Joi 已核对分别显示。新增硬性验收条件仍需交付证据。 | [问题队列](../../tests/integration/sqlite-goal-question-queue.test.ts) · [补充处理](../../tests/integration/goal-interjections.test.ts) · [结果核对](../../tests/integration/sqlite-goal-result-synthesis.test.ts) |

## 本次复验结果

2026 年 12 月 23 日，在 Windows x64 上使用 Joi 0.1.23。Edge 采集了 37 组同尺寸画面。15 张单独标记的实测图来自隔离的 Electron 进程。复验页的「对照」和「实测」可互相跳转，已在 1440 × 920 和 390 × 844 下核对 52 个场景、125 张图片及 68 个关联跳转。首次首页没有可见像素差异，切换到差异模式会直接显示这一结果。

| 画面 | 复验结论 |
| --- | --- |
| 初次进入空首页 | 1440 × 920 下像素差异 0%。首次设置使用真实密码输入和语言选择。窄屏去掉演示密码提示后，表单按可用空间重新居中。 |
| 群聊及同时执行的成员 | 周刊群 1440 × 920、1180 × 760、960 × 720 和 390 × 844 下，首张成员进度卡的左边、顶边、宽、高均与参考画面相同。工具在一行内，接手后第三张卡随实际执行出现。 |
| 成员补充 | 最新可见输出稳定占两行。分别对照发送后、自动收起后和再次打开三种状态。实际运行图补充了成员收件和 Joi 核对的区别。 |
| 伙伴与模型 | 更新后复验准备页、首次首页、伙伴、场景、群目标、完成汇报、模型连接、定时任务和设置。9 组同尺寸对照均无横向溢出或页面告警。非当前任务的「…」打开计划表单时带入所选标题，原任务保持选中。 |
| 伙伴交付 | 桌面 1440 × 920 与窄窗 390 × 844 的结论栏头和表格位置、尺寸与原型一致。将右栏调到 320 px，翻列并滚动到末行，放大后第 47 条仍可见。Esc 返回后焦点与滚动位置保留，逐条阅读可展开 12 个字段。英文深色窄窗无页面横向溢出。[桌面交付](previews/member-result.png) · [逐条阅读](previews/delivery-row.png) · [工具详情](previews/member-tools-open.png) |
| 完成汇报 | 群内汇报在 1440 × 920 下像素差异 0.222%。目标栏没有底部操作行，从群名「…」创建独立任务，从任务页签「…」创建续聊计划。右栏交付文件补齐打开提示，旧版报告的右键定位和普通打开都按交付记录寻址。 |
| 首页、问题和动态 | 首页主要分栏、顶部、输入框与原型对齐。实际日期和任务排序按数据呈现。群内问题继续提供默认回答选项，当前对照场景因该操作区增加 44 像素。 |
| 英文与暗色 | 暗色主题按同状态复查，英文以中文参考画面核对空间和可读性。功能可用性由独立的桌面用例验证。 |

**本地验证**　渲染层 51 个文件共 705 项通过。调整报告文件入口后，复跑涉及的 42 项全部通过。服务、领域、持久化和接口共覆盖 70 个文件、809 项。第一次合跑有两项旧库迁移断言缺少 145、146 两个版本，另有一项千任务检查超时。补齐迁移历史期望后，按原超时设置单进程复跑这两份文件及实时消息测试，106 项通过。桌面端到端 39 项通过。类型、改动文件 ESLint、导入边界和语言资源检查通过。共享 Flutter 资源已重新生成，消息适配器静态检查及 9 项本地化测试通过。

**更新预设群前的安装包**　执行 `npm run package:win -- --output tmp/desktop-final-win`，生产包内容检查通过，共 988 个文件。从本次 NSIS 包中解出应用文件，核对嵌入的侧栏插画、可执行文件、`app.asar` 和迁移 146。用解出的 `joi.exe` 运行首启、跳过连接、十位成员、本地建群、窄窗、归档及恢复，确认实际进程处于打包状态且使用独立数据目录。可在一次性 PowerShell 窗口中使用以下命令复测已解包应用。

```powershell
$env:JOI_DESKTOP_TEST_EXECUTABLE = (Resolve-Path -LiteralPath tmp/desktop-final-win/win-unpacked/joi.exe).Path
npx playwright test tests/e2e/desktop-redesign.spec.ts --trace off --output tmp/desktop-packaged-e2e
```

**范围**　本地 Windows 包未签名。未执行写入系统的安装、卸载或真实云端模型调用。macOS 的 DMG 资源和启动处理已有配置及单元验证，实际拷贝、系统提示与公证仍需 macOS 主机复验。定向消息在支持实时发送的 Pi 会话取得真实接收回执后才显示成员已收到。其他执行环境没有接收回执时，只展示已记录和实际核对情况。
