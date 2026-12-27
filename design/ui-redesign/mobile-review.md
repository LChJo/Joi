# Joi 手机端 · 原型评审与复验

[三屏对照](prototypes/mobile-board.html)　[单屏交互](prototypes/mobile.html)　[产品规格与验收](mobile-spec.md)　[返回设计目录](README.md)

## 先看界面

用 Microsoft Edge 直接打开 HTML 文件即可，保留同目录的脚本、样式和角色资源。三屏对照里每台手机可独立操作，点下方标题进入单屏。需要在多个页面间追踪同一项工作时，请留在同一份单屏原型中。

| 评审关注点 | 交互对照 | 清晰大图 |
| --- | --- | --- |
| 三个主要入口如何分工 | [Joi、群聊、邮件](prototypes/mobile-board.html#roots) | [主要入口](previews/mobile-overview.png) |
| 任务与伙伴如何协作 | [同群并行、查看目标、伙伴对话](prototypes/mobile-board.html#work) | [群内协作](previews/mobile-work.png) |
| 给 Joi 寄信后由谁处理 | [写信、查看回信、进入任务](prototypes/mobile-board.html#post) | [邮件流转](previews/mobile-mail.png) |
| 在哪里回答不同人的问题 | [全部动态、首页提问、群内提问](prototypes/mobile-board.html#help) | [直接试回答](prototypes/mobile.html#ask) |
| 电脑失联时能做什么 | [首次配对、连接状态、离线](prototypes/mobile-board.html#pair) | [深色外观](previews/mobile-connection-dark.png) |

**演示方式**　电脑上单屏原型左侧选择场景，右侧有深浅切换、重置和时间控制。手机宽度下通过「Joi → 更多 → 原型导览」选择场景或推进时间。「更多」在首页右上角。左侧导航可上下滚动。切换场景保留本页演示数据，重新加载恢复样本。三屏对照上方可切换五组场景，窄屏左右滑动看相邻页面。

## 走完一次周刊协作

1. 打开 [Joi 首页](prototypes/mobile.html#home)。从「读者研究」投票卡看报告，切到第 1 版，点群名进入任务。返回后仍在第 1 版。再返回，点「灵感周刊」回执。
2. 在 [第 07 期](prototypes/mobile.html#group) 点「查看分工」。正文、封面并行，小播等待定稿。点小墨看资料记录和初稿，返回。点小绘的「查看结论」查看完整封面。点 @小绘 可在当前任务里补充。
3. 在输入区点 @，在「其他群聊」选「读者研究」。输入「读者对改稿最关心什么？」并发送。原任务出现信封卡。切到「订阅页文案」，在输入区写一句话，先不发。
4. 电脑评审栏点「下一次收信」和「完成并回信」。检查仍停在订阅页，草稿不变。回到第 07 期，信封卡显示答复和「已写入任务上下文」。在目标面板也能找到这封信。
5. 另开一轮评审，从 [邮件详情](prototypes/mobile.html#letter) 看飞书来信。正文下方是 Joi 的回信，任务单说明由灵感周刊处理。点「查看任务单」后倒计时从 05:00 开始。点「立即隐藏」回原信，再点「查看任务单」重开。点倒计时的 × 或实际发送续聊后快进 5 分钟，这个任务仍然保留。

[![群任务、目标与伙伴对话](previews/mobile-work.png)](prototypes/mobile-board.html#work)

## 邮件的几种结果

- **并行与合并**　打开 [收件箱](prototypes/mobile.html#mail)。样本中增长分析正在处理一封信。「下一次收信」后，「订阅页横版封面」与「封面署名」共用一个任务单，「活动角标」等封面交付。点「完成并回信」，再点「下一次收信」，角标任务转入处理。发件方与收件方各自确认已读和归档。
- **草稿与附件**　打开 [新邮件](prototypes/mobile.html#compose)，指定发件群和收件群，输入主题和正文。选取或粘贴演示文件。超出合计 8 MiB 时已选项目保留，移除后能再选。返回并在该发件身份的「草稿」中继续。回复原信的双方固定。
- **Joi 直接回答**　从一个群寄给 Joi，主题写「开场问候」。推进一次收信，看原信下方的回复。这种情况没有代办群，也没有临时任务单。
- **自动隐藏**　打开 [临时任务](prototypes/mobile.html#mailtask)，只输入草稿，快进 5 分钟。页签消失，回到该群可见任务。经「邮件 → 全部邮箱 → 周刊几点发出？」重开，原任务和草稿仍在。发送「新任务」不会取消前一个任务的倒计时。

[![发件身份、展开的回信与临时任务](previews/mobile-mail.png)](prototypes/mobile-board.html#post)

## 其他入口与异常

| 入口 | 建议复验 |
| --- | --- |
| [首次配对](prototypes/mobile.html#pair) · [设备连接](prototypes/mobile.html#connection) | 模拟扫码过期后再扫描，或用演示码 `DEMO`。到首页点左上方 Joi 查看连接与诊断 |
| [初次见面](prototypes/mobile.html#empty) · [首次同步](prototypes/mobile.html#loading) | 使用空白首页输入第一条消息。同步占位与空白页分开，前者可点完成演示同步 |
| [动态](prototypes/mobile.html#activity) · [回答 Joi](prototypes/mobile.html#ask) · [群内提问](prototypes/mobile.html#groupask) | 选答案或直接输入，确认后保留回执。去官网改版试伙伴提问。核对待答数和处理目标 |
| [群聊](prototypes/mobile.html#groups) · [新建群聊](prototypes/mobile.html#new) | 搜索「小研」，查看单人群。用 PPT 场景创建空群，手动发送第一条消息。群标题和任务下拉分别提供管理入口 |
| [目标](prototypes/mobile.html#goal) · [伙伴](prototypes/mobile.html#partner) · [报告](prototypes/mobile.html#report) | 试暂停和继续、展开工具、定向补充、报告版本与宽表横移。定向补充在回执后收进所属伙伴卡，可再展开 |
| [更多](prototypes/mobile.html#more) · [归档](prototypes/mobile.html#archive) | 查看伙伴、外观、归档。定时任务先选群、再选短标题，空群显示「默认」。样本使用每周五演示计划编辑 |
| [未完成](prototypes/mobile.html#error) · [离线](prototypes/mobile.html#offline) · [旧版电脑](prototypes/mobile.html#legacy) | 失败由 Joi 卡片说明。断线后仍能打字，重连保留草稿。旧主机的邮箱页提示升级，可继续回群与伙伴对话 |

## 验证记录

在仓库根目录运行以下命令。验证范围限于手机端设计及其直接引用的本地原型资源。

```powershell
node --test tests/visual/mobile-prototype.mjs
npx eslint 'design/ui-redesign/prototypes/mobile*.js' tests/visual/mobile-prototype.mjs --max-warnings 0
git diff --check
```

[交互测试](../../tests/visual/mobile-prototype.mjs) 通过 30 项，对应 Spec 的 M01 至 M10。覆盖演示配对、答复、防止重复确认、版本往返、任务草稿与光标、临时任务、来源隔离、归档、附件边界、内容转义、状态文字及三屏跳转。脚本静态检查通过。

在 Microsoft Edge 以 320 × 640、360 × 780、390 × 844、430 × 932、844 × 390、960 × 620 和 1366 × 768 检查 21 个场景。检查整页与内容区溢出、主要按钮位置和评审栏可见范围。另查深浅外观、减少动态效果、放大字体、键盘提交和焦点返回。表格、任务页签和版本选择在各自区域内滚动。

**演示边界**　所有资料均为虚构样本。演示时间由控制按钮推进，33 秒检查与 5 分钟隐藏复用[桌面原型规则](prototypes/mail-state.js)。回复、任务进展、配对、计划和导出均为模拟。附件只保存本页内的文件名与大小。Markdown 演示覆盖标题、强调、列表、引用、代码及表格，链接交互和正式解析器留到实现。原型没有访问真实主机、飞书或模型。

## Android

下图由 [Flutter 复验驱动](../../apps/joi_mobile/test/mobile_review_test.dart)在 390 × 844 逻辑像素下渲染。使用固定的示例会话与邮件，系统状态栏和导航手势区由设备提供。

| Joi | 群聊 | 邮件 |
| --- | --- | --- |
| ![Joi 对话和分发](previews/android-home.png) | ![群与任务状态](previews/android-groups.png) | ![全部收件箱](previews/android-mail.png) |

| 群任务 | 当前目标 | 邮件详情 |
| --- | --- | --- |
| ![并行任务和伙伴卡](previews/android-group.png) | ![目标与分工](previews/android-goal.png) | ![回信和任务单](previews/android-letter.png) |

在仓库根目录用已配置的 Flutter SDK 复验。第二条测试命令将组件截图写到 `tmp/mobile-check`，便于和上方原型逐屏对照。

```powershell
Push-Location apps/joi_mobile
flutter test --no-pub test/mobile_shell_test.dart test/remote_session_test.dart
flutter test --no-pub --dart-define=MOBILE_REVIEW=true test/mobile_review_test.dart
Pop-Location
```

| 规格 | 复验重点 |
| --- | --- |
| M01、M10 | [应用与配对](../../apps/joi_mobile/test/widget_test.dart)、[会话](../../apps/joi_mobile/test/remote_session_test.dart)、[原生传输](../../tests/integration/native-remote-access-host.test.ts)与小屏、横屏和外观测试 |
| M02 至 M05 | [页面交互](../../apps/joi_mobile/test/mobile_shell_test.dart)核对返回、任务切换、分工、答复与输入隔离。[主机命令](../../tests/unit/mobile-remote.test.ts)核对请求格式、范围与增量结果 |
| M06 至 M09 | [桌面邮箱](../../tests/integration/desktop-mail.test.ts)与[远程来信](../../tests/integration/remote-letters.test.ts)核对草稿、附件、来源、临时任务与回信。页面检查合并收件箱、读信、归档和返回原任务 |

### 安装与配对实测

Android 0.2.1（24）使用 ARM64 安装包，在 Android 36.1 模拟器上通过架构转译运行。检查设备内安装文件与交付 APK 的 SHA-256 一致。模拟器使用三键导航，测试连接走本机直连、真实原生传输和临时 SQLite，决策与任务结果使用测试数据。

- **连接与分发**　从[配对页](previews/android-pairing.png)输入连接码，首页发送后只收到一次请求。点击回执进入对应的群和最前面的新任务。撤销配对后立即返回配对页。
- **邮件与任务**　@另一群生成邮件，推进收信检查后出现临时任务。任务隐藏后仍能从原信重开，重新计时。手机与主机日期不同的情况下，倒计时跟随主机。任务报告按新到旧显示，Markdown 表格可阅读，成功导出 PDF。
- **附件与重连**　用 Android 文件选择器添加 218,400 字节的测试文件，分三块上传并存入对应群的草稿。重启测试设备后自动恢复配对，草稿仍有原附件。发送后附件可见，上传次数保持三次。

模拟器的手势导航与系统任务截图曾触发系统图形服务异常。上述重启恢复测试在完整重启模拟器后通过。真机的摄像头扫码、系统手势、跨网中继、多设备并用和读屏仍按[原生远程验收](../../docs/13-native-android-remote-manual-test.md)单独核对。
