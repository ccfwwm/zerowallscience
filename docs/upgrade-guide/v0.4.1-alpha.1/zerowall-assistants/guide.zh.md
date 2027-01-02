---
kind: upgrade-guide
description: 使用当前 AI 云端目录选择 ZeroWall 助手并迁移托管委派工具。
---

# 配置 ZeroWall 托管助手

[English](guide.md) | 中文

## 变更

ZeroWall 运行器注册 `zerowall-claude` 和 `zerowall-codex`。使用原生登录的实验插件保留各自的名称。托管委派现在通过工具结果直接返回最终答复，调用者仅收到一次结果。托管助手使用当前云账号中选定的可用分组和模型。

## 迁移

1. 同时更新 AI 云平台和运行器。直接选择已同步的兼容模型。移除 `assistantAuthorize` 调用。旧分组列表和授权记录不再设置默认模型。委派跟随对话，仅在用户明确指定新对话偏好时调用 `assistantSetChatDefault`。手动 Messages 路由不再继承本地模型映射、备用模型或凭据辅助命令。请使用 Claude Code 2.1.327 或更新版本。
2. 将指向托管服务的 `claude-code` 提供方引用改为 `zerowall-claude`。使用 `claude_subagent` 或 `zerowall_codex_subagent`，传入 `description` 和 `prompt`。移除 `claude_list_subagent_models` 调用和单次路由覆盖。
3. 读取一次工具结果。关闭协作会阻止新的委派，可从任务侧栏停止运行中的子任务。
4. 保持原账号、服务节点和项目目录，在当前对话中通过模式菜单或模型菜单切换托管助手。
