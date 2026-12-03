# ADR 0002: 唯一 joi、Pi、工作台与搭档编排

- 状态：accepted
- 日期：2026-07-28

## Context

旧设计让每个 Life 绑定远端主 Agent，并由 Wake 链驱动。它要求用户先管理多个生命和 Agent，且把推理控制权分散在多个远端主体。目标体验要求用户只从首页输入，由系统理解上下文并安排工作。

## Decision

产品只有一个唯一全局 joi identity、system policy 与 scheduler。joi 以 Pi 为唯一主推理基座；routing 只读取工作台摘要，execution 只装配选定工作台的正文。工作台只保存人格、工程引用、记忆命名空间和任务上下文，不是 Agent 或 runtime。

旧主 Agent 降级为对应工作台的首选搭档。本机 Pi 与远端 A2A 通过版本化 Partner Registry 统一派发。joi 使用结构化的工作台、搭档、Work、记忆与用户工具管理交付。主控轮还可以使用宿主提供的文件、命令、外部查询、隔离浏览器与所选 Skill，直接核验事实或进行局部修正。主控从持久化目标恢复上下文，长期实施委派给搭档。文件和命令调用复用工作台租约，壳命令继承宿主进程权限。所有副作用经过 outbox 和稳定幂等标识。

首版不安装或自动发现第三方 Pi Packages，不引入第二套模型运行时，也不按任务自由切换模型。

## Consequences

- 单一身份不等于单一无限 transcript；工作台范围内 thread 提供正文隔离。
- 模型可以提出规划，但权限、容量、预算、breaker、workspace lease 与引用合法性由确定性策略决定。
- 迁移期允许无副作用 shadow 比对，任何时刻只能有一个调度权威产生正式表达或外部副作用。
