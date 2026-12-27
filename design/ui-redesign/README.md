# Joi · 设计与交互演示

## 手机 App · [Android 应用](../../apps/joi_mobile/README.md)

**[三屏对照](prototypes/mobile-board.html)**　[单屏交互原型](prototypes/mobile.html)　[手机端 Spec](mobile-spec.md)　[操作与复验](mobile-review.md)　[Flutter 实现截图](mobile-review.md#android)　[预览图](previews/mobile-overview.png)

用 Edge 直接打开 HTML 即可离线操作。想走完一条流程，请用单屏原型。三屏对照的每块屏幕独立演示。手机端沿用电脑配对身份。写信密钥仍由桌面端管理，飞书授权在独立的写信网页中完成。

## 桌面端

**[打开主界面](prototypes/index.html)**　[群聊邮箱](prototypes/index.html#mail/weekly)　[看两位成员实时输出](prototypes/index.html#parallel)　[直接和小墨聊](prototypes/index.html#group/weekly/chat/story/r0a0)　[看两轮完成报告](prototypes/index.html#reports)　[看读书会的三位成员](prototypes/index.html#group/book)　[看对话收进任务卡](prototypes/index.html#fold)　[试试建群](prototypes/index.html#new)　[从安装开始](prototypes/index.html#install)　[原型导览](prototypes/index.html#guide)　[产品规格与验收](spec.md)　[正式客户端复验](verification.md)

用 Edge 打开 `prototypes/index.html`。保留同目录脚本、样式和角色资源即可离线评审桌面端。默认展示有历史的对话。安装体验从空白用户开始，左下角「全部功能 → 原型导览 → 重置演示」可切回历史示例。

## 远程写信

实际使用时，在桌面「设置 → 设备连接 → 远程写信」创建密钥。浏览器打开已有 Web 地址下的 `/write`，用密钥验证。接入方法见[规格与 HTTP 接口](remote-write.md)。下方入口用于离线评审。

**[打开写信页](prototypes/write.html)**　[并发写信](prototypes/write.html#compose)　[独立列表 B](prototypes/write.html#other)　[超过 100 封](prototypes/write.html#hundred)　[管理写信密钥](prototypes/mail-keys.html)　[规格与 HTTP 接口](remote-write.md)

**[绑定飞书](prototypes/write.html#feishu)**　[模拟群内 @ 和查看回信](prototypes/write.html#feishu-card)　[按 Key 隔离身份](remote-write.md#feishu)

在「写信」右侧点「绑定飞书」。示例 A 的两个机器人分别交给 Joi 和灵感周刊。可添加机器人，选择收件群，再点「模拟飞书消息」试单聊或群聊。通过「演示场景」切到 B，再打开绑定面板，可看到另一套飞书身份、机器人和独立邮件。模拟操作不连接飞书。

1. 点「使用示例密钥」。点击收件人可以搜索群聊。选择 Joi，点「填入示例」并发送，等待「灵感周刊」处理和 Joi 回信。也可直接看[等待](prototypes/write.html#waiting)和[回信](prototypes/write.html#reply)。
2. 第一封还在处理时，点左侧「新建邮件」发第二封。切换列表项可找回未发的草稿。在同一页打开「演示场景」，切换密钥 A 和 B，核对两份独立列表。选择「超过 100 封」，用「凭回执查收」输入 `M-OLD101` 可查看已隐藏的旧信。原型刷新后恢复示例。
3. 对比[指定群回信](prototypes/write.html#group)、[Joi 独立回答](prototypes/write.html#direct)、[资料不足](prototypes/write.html#problem)和[断线重连](prototypes/write.html#offline)。[演示 HTTP](prototypes/write.html#http)可分别模拟事件流和 HTTP 回调。
4. 从[设置 → 设备连接](prototypes/index.html#settings/connections)管理多组写信密钥，演示创建、停用、更换与撤销。原型不连接真实服务，请勿填写真实密钥。管理页的「重置示例」可恢复样本。

## 在任务里 @ 其他群聊

[打开灵感周刊](prototypes/index.html#group/weekly/flow/story)　[看提及菜单](previews/joi-mail-mention.png)　[看回信卡片](previews/joi-mail-mini.png)　[看任务下拉](previews/joi-mail-switcher.png)

1. 在「第 07 期 · AI 协作」点 @，从分隔线下选择「读者研究」。输入「帮我核对上次选题投票的结果，这期从哪里讲起更合适？」并发送。
2. 本话题会出现迷你邮件卡。试着切到「订阅页文案」，写一段草稿，点击左栏「读者研究」的小信封。邮箱子窗口会直接打开该群收件箱。
3. 在来信下点「演示下次检查」，再点「模拟完成并回复」。关闭邮箱，刚才的草稿仍在。切回第 07 期，原卡片已补上投票结果，右侧「群邮件」也能看到这封回信。

## 试用群聊邮箱

[从群标题的信封进入](prototypes/index.html#group/weekly)　[直接打开收件箱](prototypes/index.html#mail/weekly)　[试写一封信](prototypes/index.html#mail/weekly/drafts/d1)　[规格与任务生命周期](spec.md#群聊邮箱)

拖动标题栏移动邮箱，拖动任一边或角[调整大小](previews/joi-mail-resized.png)。点击右上角方框或双击标题栏空白处[最大化](previews/joi-mail-maximized.png)，再操作一次即可还原。也可以从最大化状态直接拖出窗口。

![灵感周刊的收件箱，分别显示待处理来信和已完成未查看的来信](previews/joi-mail-inbox.png)

1. 在「灵感周刊」点击信封，邮箱子窗口默认显示收件箱。左栏的小信封也能直接打开。四封新信带红点，另有一封已完成的历史来信带绿点。打开历史信可以直接重看任务单。
2. 选择「订阅页需要一张横版封面」，点「演示下次检查」或等 33 秒。小绘合并封面和署名需求，小播同时确认排期。角标依赖封面定稿，保留红点。对照[合并后的任务卡](previews/joi-mail-running.png)。
3. 点「查看任务单」，在[群聊页签和全部任务](previews/joi-mail-task.png)找到两项带信封的任务。点「模拟完成并回复」再「返回邮件」，查看[统一回复和倒计时](previews/joi-mail-result.png)。切换到「官网改版」邮箱，可看到两封需求只收到一封回信。
4. 在桌面左下角展开「原型演示」，点「快进 5 分钟」。封面任务从群中消失，角标任务在下一次检查时接手。打开[仍保留的邮件卡片](previews/joi-mail-hidden.png)，点「查看任务单」重开同一个页签，默认重新计时。点「立即隐藏」可提前收起。
5. 要留下这个任务，点邮件卡片或群聊底栏倒计时旁的 ×，也可以直接发送一句续聊。试试「顺便再做一个正方形版本」，底栏会显示[已保留](previews/joi-mail-kept.png)。再快进 5 分钟或手动隐藏后重开，都不会恢复倒计时。
6. 换到[写邮件](previews/joi-mail-compose.png)，选 Joi 或其他群聊作为收件人。试试存草稿、发送、切换至对方收件箱、归档和移回。原型在当前页面内模拟收发，刷新恢复示例。

## 从 Joi 开始

[打开灵感周刊](prototypes/index.html#group/weekly)，输入半句话，点击左上角「和我聊聊 →」。整块都是按钮，点击会把光标放进 Joi 输入框。再切回周刊，原来的半句话仍在。点击当前已选中的 Joi 也能立即开始输入。

在 [Joi 首页](prototypes/index.html#joi)，Joi 的回复和报告卡在左，你的消息在右。进入群聊后，Joi 的代发、分工和汇总移到右边，执行成员在左边更新进度。

首页右侧默认展开「全部动态」。点「订阅页文案」就能回到灵感周刊的第二项任务。点击右栏标题可[将动态收起到右上角](previews/activity-collapsed.png)。窄屏点右上角「全部动态」即可展开。

![首页中间与 Joi 对话，右侧显示待答、进行中和最近完成的任务](previews/joi.png)

**调整栏宽**　拖动主对话两侧的分隔线，切到群聊、报告和工作区仍保留宽度。双击分隔线可以复原。键盘聚焦后也能用左右方向键微调。设置和安装引导的分栏可单独调整。[看拖动效果](previews/resizing.png)

## Joi 有问题要问你

在卡片里选一项、写下自己的回答，或两者一起用。点「回答并继续」才会提交。底部输入框可以照常聊天。想稍后再答，点首页「全部动态」里带 Joi 头像的待办，就能回到原问题。

**[首页演示 · 确认采访对象](prototypes/index.html#ask-home)**　选「独立创作者」，试着补一句「重点问独立出书的经历」。提交后，点群聊回执进入灵感周刊，查看小墨收到的要求。[查看回答后的首页](previews/ask-home-answered.png)

![首页左侧的 Joi 问题卡和右侧的待办](previews/ask-home.png)

**[群聊演示 · 确认发布范围](prototypes/index.html#ask-group)**　选「内测读者」，切到「订阅页文案」再回来，确认选择还在。提交后，小播接手发布计划，小墨和小绘的成果保留。演示不会实际发送周刊。[查看小播接手后的群聊](previews/ask-group-answered.png)

![群聊右侧的 Joi 问题卡，目标栏显示小播准备接手](previews/ask-group.png)

## 看当前进展，点开完整对话

[打开灵感周刊](prototypes/index.html#parallel)。直接在群名下方切换任务，四个群工具固定在右上角。小墨和小绘各自显示最近两条正文，较深的一行是最新输出，右下角显示正在处理的文件或操作。停留几秒即可看到更新。

点击小墨的正文，在[右侧成员对话](prototypes/index.html#group/weekly/chat/story/r0a0)查看完整内容。可以直接问「写到哪了？」，中间输入框的草稿会保留。向上阅读时，点「回到最新」继续跟随输出。

![群名后显示伙伴人数，任务标签在下一行，右上角四个群工具常驻，右栏显示小墨的对话](previews/member-chat.png)

右上角可以随时切换「目标」「全部任务」「工作区」「群资料」。打开[群工作区](prototypes/index.html#group/weekly/files)会直接看到文件、变更、Git、浏览器。再点一次选中的工具就能收起右栏。成员对话、报告等详情仍可返回上一级。

[查看工作区截图](previews/workspace.png)　[打开全部任务](prototypes/index.html#group/weekly/tasks)

左下角「全部功能」里依次可以找到「查看伙伴」、[模型连接](prototypes/index.html#models)、定时任务、用量统计、归档和设置。版本号靠左栏底部右侧，点击打开版本与外观。窄窗口先点左上角菜单打开聊天列表。

## 管理群聊和任务

在[灵感周刊](prototypes/index.html#parallel)里，把鼠标移到左栏群名、顶部群名或「订阅页文案」标签上。点击浮现的「…」即可编辑名称、归档或删除。从任务页签选「定时任务」，[表单](previews/group-schedule.png)会带入该群和任务。也可以在[定时任务](prototypes/index.html#routines)里先选群聊，再按页签标题选择任务。[空群](previews/schedule-default.png)显示「默认」，首次运行会创建并绑定任务。操作另一项任务时，当前对话和草稿仍然保留。

[群聊菜单](previews/group-menu.png)　[任务菜单](previews/task-menu.png)　[归档预览](previews/archive.png)

从「全部功能 → 归档」可以恢复群聊或群内任务。回看和续聊都从群内的「全部任务」进入。删除需要确认，演示只影响本次打开的示例数据。

## 群名下方切换任务

在[灵感周刊](prototypes/index.html#parallel)里选择「＋ 新任务」，试发下面这句话。

> 我想把这段时间和几家独立书店的访谈放在一起，准备一份下周的采访提纲，重点是三位创作者的分工。

示例中群名仍为「灵感周刊」，新页签显示「采访提纲」。原文留在对话里。横向拖动标签栏可以浏览其他任务。点右侧下拉箭头可以查看本群的任务和状态，长列表支持按标题搜索。群名后显示伙伴人数，点群名或人数可打开群资料。

![群名下方并排显示四个任务，右侧下拉列表标出当前的采访提纲和其他任务的状态](previews/short-titles.png)

## 直接和执行中的成员聊

[在「灵感周刊」找小墨](prototypes/index.html#parallel)。试着点小墨卡上的「@小墨」。输入框显示「@小墨 · 补充当前工作」，小绘会继续画封面。也可以直接输入下方这句话。

> @小墨 开头保留受访者的原话。

![选中小墨，在原任务里输入补充](previews/mention.png)

1. 发送后先看到「Joi 已记录」。小墨接收后会说怎么改。问「@小墨 写到哪了？」可以查看进展。原型用示例回复模拟这两种情况。
2. 在右侧展开「原型演示」，点击「模拟进度更新」。小墨先交稿，点击她的「查看结论」看开头的改动。小绘仍在工作，小播开始排期。
3. 再点小墨的「@小墨」，输入框会提示「开启新一轮」。发送后只让小墨继续，其他人照常做手上的事。要单独开一件事，可显式选「＋ 新任务」。
4. [打开已完成的读书会](prototypes/index.html#group/book)，点小数的「@小数」，发送「请给出投票比例」。在右侧模拟完成，查看新的计算结果。旧卡的「查看结论」和 Joi 的「查看报告」仍能打开当时的版本。

[查看接收状态](previews/received.png)　[查看成员结论](previews/member-result.png)　[查看新一轮的输入框](previews/mention-next.png)　[查看上下文与等待机制](spec.md#上下文与等待)

## 查看伙伴交付和宽表

打开[读者研究的完整结论](prototypes/index.html#group/research/work/survey/r0a0)。这份样例有 47 条建议、12 列。用左右箭头比较字段，点「逐条查看」展开某条记录，再点右上角的放大图标。按 Esc 返回原栏。文末「成员对话」可回看[工具调用](prototypes/index.html#group/research/chat/survey/r0a0)，展开第一组能看到失败与重试。

[窄栏表格](previews/delivery-grid.png)　[逐条阅读](previews/delivery-row.png)　[放大表格](previews/delivery-expanded.png)　[工具摘要](previews/member-tools.png)　[展开工具详情](previews/member-tools-open.png)

## 在对话里回看每一轮结论

在[订阅页文案](prototypes/index.html#group/weekly/flow/parallel)的「目标」底部展开「原型演示」，点「模拟完成」。切到「第 07 期 · AI 协作」也做一次。回到首页，两项任务的最终结论会按完成顺序出现在 Joi 对话左侧。即使直接在群里发起，或收起右侧动态，每轮汇总都会保留。

首页结论卡沿用群聊回执的样式。点顶部的群图标、群名或「进入群聊」，可以直接回到那条任务对话。点下方的结论或「查看报告」，在首页右侧阅读当时的版本。

![两个并行任务先后完成，Joi 在首页分别发出结论卡](previews/home-reports.png)

[打开读者选题投票](prototypes/index.html#group/research)。小研给出票数，Joi 说明下一期建议写什么。展开「判断依据」看建议源自哪些数据，点摘要或黑色「查看报告」按钮阅读完整结论，点文件名预览选票统计。在 [Joi 主对话](prototypes/index.html#joi)也能看到这份摘要，点击时留在原对话。

**[试试两轮完成历史](prototypes/index.html#reports)**。第 1 版是投票结果，第 2 版是用户追问后生成的采访提纲。两条摘要之间保留原始追问。分别点开，核对各自的结论和文件。

![Joi 在两次交付后分别给出摘要，保留当时的版本](previews/reports.png)

[展开判断依据](previews/summary.png)　[打开报告](previews/conclusion.png)

## 一个群可以同时做两件事

[打开灵感周刊的并行演示](prototypes/index.html#parallel)。左栏仍然只有一个「灵感周刊」，显示「2 项进行中」。群名下方有「第 07 期 · AI 协作」和「订阅页文案」两条对话，点名字就能切换。右侧目标、成员进度和输入草稿随对话切换。

看右侧「目标」下的分工图。小墨和小绘并排，分别写稿、画封面。顺着连线往下看，小播准备排期。点击头像所在的节点可以查看个人分工。展开右侧气泡中的「分工依据」，可以看到为什么两人能同时动手，以及何时可以排期。

![周刊任务的两位执行成员和一位准备中的成员](previews/parallel.png)

1. 在周刊任务里写半句话，切到[订阅页文案](prototypes/index.html#group/weekly/flow/parallel)。小墨在两项任务中都有工作，卡片显示各自的进度。切回周刊，草稿还在。
2. 保持「续聊」发送「开场换成小组第一次交接的故事」。这句话补充给当前任务。试着 @ 小墨，给她的补充会收进她的进度卡。
3. 选择「＋ 新任务」，发送「整理下周的采访提纲」。第三条对话在发送后打开，前两件事继续。任务多时横向滚动，或从[全部任务](prototypes/index.html#group/weekly/tasks)找回。
4. 回到第一项，在右侧展开「原型演示」并点「模拟进度更新」。小墨写完初稿，小绘继续画封面。小播在图中原位转为进行中，Joi 在右侧解释这次交接，左侧新增小播的进度卡。可单独停止、恢复或模拟完成当前任务。

[展开分工依据](previews/arrangement.png)　[查看交接后的分工图](previews/progress.png)　[查看新任务输入状态](previews/new-task.png)

## 三位成员，一份共读计划

[打开读书会](prototypes/index.html#group/book)。小研筛选书目、小数核对投票、小墨编排计划，各有一张进度卡。点成员卡查看个人工作，点 Joi 摘要或右侧「查看报告」打开[完整结果](prototypes/index.html#group/book/report/list)。窄窗口通过右上角第一个图标打开「当前目标」。

直接在输入框发送「把阅读计划改成三周」。新一轮沿用原任务，旧报告保留。每张成员卡都可以专注显示自己的工作。

![读书会中每位成员单独展示进度与结果](previews/book.png)

## 用一句话建群

**从左栏新建**　点「＋ 新建群聊」，在[独立输入区](prototypes/index.html#new)选择「会议跟进」，或直接写下想做的事。示例可以改，目录可省略，也可以指定伙伴。点「创建群聊」，进入新群查看小记和小办的分工。回到 Joi，原有对话没有新增消息。

![聊天式建群，灰色示例提示目录和工作内容](previews/new-group.png)

**更多预设群**　点示例末尾的「…」展开另外九个组合。选择「PPT 制作」带入小呈和小绘，选择「Excel 分析」带入小表和小数。可在创建前修改描述和伙伴。无模型时使用预设群名。

![建群预设展开](previews/group-presets.png)

**绑定工作目录**　桌面端点「工作目录」打开系统选择器，选好后显示文件夹名。再次点名称可以改选，取消保留原选择，点「×」移除。创建成功后直接在「工作区」查看该目录。仅在文字里提到的路径需要另外确认。离线原型只模拟选择示例目录。

**从聊天里新建**　在 [Joi](prototypes/index.html#joi) 或[已有群聊](prototypes/index.html#group/weekly)中发送下面这句话。

> 帮我新建一个叫「春季计划」的群，在 D:\项目\春季发布 目录里整理会议纪要和待办。

原对话会出现可点开的回执。两个入口共用建群工具。建群不会自动发送任务，提到目录也不会自动授权访问。若原需求还在等你选择去向，建群后可在原问题上单独点「分发到…」。

![在原聊天中通过回执进入新群](previews/chat-create.png)

**试试没有模型的情况**　在[模型设置](prototypes/index.html#settings/models)添加一个模拟来源，再把主模型设为不可用。新建时仍由备用模型协助。两个来源都不可用时，同一个输入区改为填写群名，允许本地建群。恢复任一来源后，可以回到群里继续聊。

## 从安装到首次分工

1. 在[安装页](prototypes/index.html#install)看默认清单，或切换到 [macOS](prototypes/index.html#install/mac) 模拟拖放。打开 Joi，使用示例密码继续。
2. 在[连接模型](prototypes/index.html#setup/connect)选择「用示例模型体验」，试试[不同场景](prototypes/index.html#setup/ready)。也可以跳过连接，照常查看十二个预装场景和十八位伙伴。
3. 带着示例或空白进入[首次首页](prototypes/index.html#welcome)。普通问题直接聊，选择示例只填草稿。第一次分发才创建工作群，重复分发可以复用群。试发「会议跟进」，小记和小办共同处理一项需求，Joi 只给一行回执。未连接时补连后由用户决定何时发送。

[角色与表情](prototypes/index.html#identity)　[安装截图](previews/install.png)　[首次首页截图](previews/welcome.png)　[全部预装成员](previews/agents.png)　[场景组合](prototypes/index.html#agents/scenes)

![准备就绪时按场景预览伙伴和示例](previews/ready.png)

## 让定向回复收进任务卡

**[播放收起动画](prototypes/index.html#fold)**。小码问移动端按钮放在哪里，用户选「跟随正文」，随后又补充了窄屏要求。把鼠标移到气泡外，约 6 秒后两轮对话会收进「检查移动端订阅页」。点击「2 轮对话」可在原卡展开。刷新这个演示链接可以重播。

- 移到气泡上暂停阅读计时，也可以直接点「立即收进任务卡」。
- 想亲自操作时，在新标签页打开[官网改版](prototypes/index.html#group/site)。先回答问题，直接发一条补充。再选择「新任务」发送另一件事，回到原对话查看收起效果。
- [查看收起后的任务卡](previews/folded.png)　[查看展开后的原文](previews/discussion.png)

## 其他演示路径

| 其他入口 | 建议试用 |
| --- | --- |
| [单成员群](prototypes/index.html#group/research/info) · [群成员](prototypes/index.html#group/weekly/member/lime) | 从成员页 @ 某人，邀请另一位伙伴。检查原群名、历史和草稿 |
| [右栏全部动态](prototypes/index.html#joi/activity) · [成员提问](prototypes/index.html#group/site/task/mobile) | 在原群另发一项需求，再回答已有问题 |
| [分工](prototypes/index.html#group/weekly/task/story) · [报告](prototypes/index.html#group/weekly/report/cover) | 看个人分工和伙伴对话，模拟中断和重试，从报告回到原对话继续，回看旧版本 |
| [全部任务](prototypes/index.html#group/weekly/tasks) · [群工作区](prototypes/index.html#group/weekly/files) · [变更](prototypes/index.html#group/weekly/changes) · [Git](prototypes/index.html#group/weekly/git) · [浏览器](prototypes/index.html#group/weekly/browser) | 选中已完成的「第 07 期 · 封面提案」，查看报告并在原任务中续聊。切群后核对文件与变更范围 |
| [查看伙伴](prototypes/index.html#agents) · [编辑](prototypes/index.html#agents/edit/blue) · [定时](prototypes/index.html#routines) · [统计](prototypes/index.html#stats) · [归档](prototypes/index.html#archive) | 编辑成员、设置计划，从统计回群，分别恢复任务和群聊 |
| [设置](prototypes/index.html#settings) · [诊断](prototypes/index.html#settings/diagnostics) · [登录](prototypes/index.html#login) · [异常](prototypes/index.html#error) | 切换明暗、模拟断开与恢复，查看登录及首次启动分支 |

## 演示边界

全部数据在页面内存中，刷新后恢复示例。浏览器已有可用的本机语言模型时，原型会尝试用它概括短标题，否则使用示例短标题或临时名称。不会下载模型或向云端发出请求。其他模型回复、建群工具、安装、授权、目录绑定、任务执行和外部操作均为模拟。只使用示例内容，无需提供真实路径、密码或密钥。正式产品的实现边界与验收条件见 [spec.md](spec.md)。图标沿用 [Phosphor Icons](prototypes/Phosphor-LICENSE.txt)。
