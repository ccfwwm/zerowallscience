---
kind: upgrade-guide
description: CellGemma 将直连 GPU 会话改为绑定账户的订单。
---

# CellGemma 订单

[English](guide.md) | 中文

## 变更

ZeroWall Science 用户通过桌面工具 `cellgemma` 访问服务。旧会话链接和任务工具已停用。新订单绑定当前登录的 AI Cloud 账户。已下载的文件仍可在本地查看。

## 迁移

1. 在服务切换前下载旧会话的待领取结果，保留原始文件。
2. 更新桌面、AI Cloud 和 MCP 插件，安装 `zerowall-cellgemma` 2.0.0。
3. 登录 AI Cloud，在账户设置中检查自动扣费授权和消费提醒。
4. 调用 `quote`，在不开机的情况下确认报价和授权状态。后续下单后保存 `order_id`，用它执行 `status` 和 `billing`。
