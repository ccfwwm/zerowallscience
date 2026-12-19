---
kind: upgrade-guide
description: ZeroWall Desktop 9.2.5 移除独立 Windows computer-use 插件并调整云端默认设置。
---

# ZeroWall Desktop 9.2.5

[English](guide.md) | 中文

## 变更

ZeroWall Desktop 9.2.5 使用 DSH 运行时内置的 Windows computer-use 能力，不再安装 `@zerowall/dsh-computer-use-win` 或执行旧迁移 profile。AI Cloud 在倍率不低于 0.3 倍的可用分组中优先选择 `gpt-6.3-astra`。新对话上下文默认预算改为 500k token。

## 迁移

1. 使用 DSH Desktop 安装流程安装 9.2.5，不要再向 profile 添加已退役的 computer-use 插件。
2. 登录 AI Cloud 后打开“设置 → 模型”，确认分组和模型清单已显示。
3. 新建对话并确认上下文预算显示为 500k。已有会话会保留原先保存的预算，修改后才会变化。