---
kind: upgrade-guide
description: 为 ZeroWall 助手分别选择授权分组并迁移托管委派工具。
---

# 配置 ZeroWall 托管助手

[English](guide.md) | 中文

## 变更

ZeroWall 运行器注册 `zerowall-claude` 和 `zerowall-codex`。使用原生登录的实验插件保留各自的名称。托管委派现在通过工具结果直接返回最终答复，调用者仅收到一次结果。每个托管助手使用单独授权的 AI 云平台分组和模型。

## 迁移

1. 同时更新 AI 云平台和运行器。在「设置 → 助手与协作」核对每个助手的分组、模型和倍率，然后在本机授权。
2. 将指向托管服务的 `claude-code` 提供方引用改为 `zerowall-claude`。使用 `claude_subagent` 或 `zerowall_codex_subagent`，传入 `description` 和 `prompt`。移除 `claude_list_subagent_models` 调用和单次路由覆盖。
3. 读取一次工具结果。关闭协作会阻止新的委派，可从任务侧栏停止运行中的子任务。
4. 恢复原账号、分组和模型后可以继续已绑定的会话。更换路由时请新建会话。
