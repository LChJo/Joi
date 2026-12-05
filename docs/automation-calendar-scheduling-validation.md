# Routine 日历调度专项验证

日期：2026-12-05。范围：[调度规格](automation-calendar-scheduling-spec.md) AC-63-CAL-01 至 AC-63-CAL-14，以及[交互方案](design/automation-schedule-redesign.md)。本记录描述当前工作区的本地实现和隔离验证，未发布版本。

## 已实现行为

- 每天、每周多选星期、每月多选日期，分别组合多个指定时间或日内固定间隔窗口。
- 时间按分钟精度规范化，排序去重。间隔至少五分钟；窗口每天重置，起点包含，终点只在步长命中时包含；不支持跨午夜窗口。
- 短月跳过不存在的日期。跟随 Joi 主机时区，跳过缺失的夏令时时点，重复时点采用较早一次，包括正偏移和半小时夏令时地区。
- 保存前通过同一领域算法预览最多五次计划时间；有限范围为空与搜索达到上限分别投影。预览无 Routine、run、inbox、outbox 副作用。
- 表单按任务内容、触发计划、生效范围与预览组织，保留日期与方式分支草稿、明确日期清除、错误定位、预览重试和过期响应隔离。
- 单时点 cycle 保持兼容；连续间隔保留原锚点；RRULE 原样还原。单次时间和 RRULE 本地起点由主机解析。旧客户端不能无版本声明地把新日历计划覆盖成旧频率。
- 复用现有 JSON 频率字段和唯一 Joi scheduler，沿用稳定 occurrence 幂等标识、原子入队与忙碌/离线合并。内容编辑保留原待执行时点；计划修改按当前时刻之后重新安排。

## 自动化证据

专项 Vitest 范围共 **224 项通过**。完整范围运行中一个新增 HTTP 用例的错误响应断言按既有平铺协议修正后定向重跑通过，复用其余通过结果；随后新增的午夜与 DST 窗口断言也已定向通过。

| 验收范围 | 主要证据 |
| --- | --- |
| CAL-01 至 10：六种组合、精确序列、端点、日期边界、短月、DST | `tests/unit/automation-calendar.test.ts`、既有 `automation-domain.test.ts` |
| CAL-09 / 11 / 12：主机预览、无持久化读取、锚点、本地单次解析、内容编辑保留时点、空计划与兼容保护 | `tests/unit/automation-service.test.ts` |
| CAL-11 / 13：真实 HTTP、认证与 CSRF、无业务写入、计划往返、离线合并、重复 tick、重建 store 后幂等 | `tests/integration/automation-calendar-http.test.ts`、既有 `automation.test.ts` |
| CAL-01 / 12：生产 Pi 工具声明及入参传递 | `tests/unit/joi-reasoning-tools.test.ts` |
| CAL-08 / 11 / 12 / 14：真实提交 payload、草稿、焦点、预览乱序与错误、空计划、日期清除、目标锁定 | `tests/renderer/automation-panel.test.tsx`（19 项） |
| 唯一调度入口及新增接口清单 | `joi-automation-component.test.ts`、`single-joi-scheduler-authority.test.ts`、`http-route-manifest.test.ts` |

真实 Electron 场景 **1 项通过**：`tests/e2e/automation-calendar.spec.ts`。该场景从隔离应用的正式入口和真实认证/API创建每周三个时点的任务，保存、重新打开并修改为每月窗口任务；核对键盘添加时点后的焦点、权威五次预览与读写还原。中英文、深浅主题、768 / 960 / 1280px 的十二组布局无横向溢出，月日期点击区宽高至少 36px，并保留时间窗口错误态截图。

测试只使用合成任务、临时 SQLite、测试认证与 `JOI_TEST=1` 隔离 userData，没有读取真实用户任务或调用真实模型。

## 视觉复核

设计代理实际查看中文 1280px 浅色、英文 768px 浅色、中文 960px 深色三张月日期窗口截图，对照设计稿和组件后未发现阻塞或明显可用性问题。主代理另外查看每周多时点与英文窄屏错误态截图。截图位于未提交的 `test-results/automation-calendar-*.png`，可由上述 Electron 场景重新生成；不把未查看状态声称为已完成设计师视觉验收。

## 工程检查和边界

- `npm run typecheck`、改动 TypeScript 的定向 ESLint、`npm run i18n:check`、`npm run check:boundaries` 通过。
- 为桌面场景构建了最新 renderer 与 Electron 主进程，`npm run build:renderer` 和 `npm run build:electron` 通过。
- 数据库往返验证确认新计划可存入既有频率 JSON，未新增迁移。已有任务记录、运行历史、提示词显式查看和续聊目标锁定保留。
- 未执行全仓测试、覆盖率、原生/Android 构建、完整生产构建、安装包检查或发布；这些不属于本次局部变更的发布承诺。
