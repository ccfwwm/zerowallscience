---
kind: upgrade-guide
description: ZeroWall Science 9.3.0 调整插件恢复、AI Cloud 同步和 CellGemma 任务提交行为。
---

# ZeroWall Science 9.3.0

[English](guide.md) | 中文

## 变更

ZeroWall Science 9.3.0 在正常启动和模型选择时使用本地加密的 AI Cloud 凭据缓存。只有登录、明确刷新模型，或缓存 key 被拒绝或不存在时才访问 Sub2API。macOS 插件更新使用与其他 Desktop 目标相同的签名更新流程。业务插件 generation 激活失败后会保留失败记录，插件页面可以禁用失败 generation，并准备重启到随应用提供的功能。CellGemma 批处理使用原始 request_id 安全重试，状态从 `.cellgemma-checkpoint.json` 恢复，结果文件在本地校验下载，计算仍在服务端完成。

## 迁移

1. 将 Desktop 更新到 ZeroWall Science 9.3.0，并更新与 9.3.0 兼容的 AI Cloud 和 MCP 插件。
2. 升级后登录一次。之后会复用已有的加密凭据。只有需要主动联系 Sub2API 时才使用模型刷新操作。
3. 如果 Desktop 报告功能激活失败，打开插件页面，选择恢复操作并重启。失败 generation 会在准备修复前保留，便于诊断。
4. 重试 CellGemma 时复用原始 `request_id`。保留包含 `.cellgemma-checkpoint.json` 的工作区和 `downloads/<order_id>` 目录，状态轮询即可继续执行，并跳过已校验的文件。
