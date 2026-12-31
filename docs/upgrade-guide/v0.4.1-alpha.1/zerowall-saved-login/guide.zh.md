---
kind: upgrade-guide
description: ZeroWall 账号客户端无法再通过 savedLogin() 读取已保存的密码。
---

# 恢复保存的 ZeroWall 账号

[English](guide.md) | 中文

## 变更

ZeroWall AI 云平台插件将已保存的密码保留在主机凭据存储中。`zerowallAccount.savedLogin()` 的返回值不再包含 `password`。客户端可以显示账号提示并提供继续使用该账号的操作。

## 迁移

1. 移除对 `savedLogin().password` 的读取及依赖该返回值的密码回填。
2. 调用 `zerowallAccount.relogin()` 恢复保存的账号。未保存账号时显示登录表单。
3. 确认可以进入账号，并检查已保存登录信息的响应不包含密码。
