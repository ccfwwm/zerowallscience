---
kind: upgrade-guide
description: "使用完整安装包升级 ZeroWall Science 并保留现有配置。"
---

# ZeroWall Science 9.2

[English](guide.md) | 中文

## 变更

使用 9.2 完整安装包升级到 DSH 0.3.0-rc.1。单独更新 Host 无法完成本次升级。Windows x64 沿用应用标识和可执行文件名。Linux x64 使用 AppImage。两个 Mac 版本均为测试版，尚未通过 Apple 公证，暂不开放自动升级。

## 迁移

关闭所有实例，备份当前 Harness 目录和外部项目。Windows 默认目录为 `%APPDATA%/zerowall-science/harness`，自定义 `DSH_HOME` 优先。启动 Host 前，桌面应用会将设置、加密凭据、桌面配置和标准位置的 SQLite 数据库备份到该目录的 `.migration/before-9.2` 下。备份失败时，请检查磁盘空间和权限后重启。保留原数据库及其 WAL 文件。请勿用旧版本打开迁移后的数据库。

个人微信和旧版在线目录插件停止加载。请保留原配置和加密凭据。可选的企业微信连接器需单独登录。在插件管理中选择科研工具，按需启用 Windows 电脑操作功能。
