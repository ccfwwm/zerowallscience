---
kind: upgrade-guide
description: ZeroWall Science 采用 DSH 0.4.1-alpha.1、独立的 Node.js 和可单独管理的桌面组件。
---

# 升级 ZeroWall Science 桌面版

[English](guide.md) | 中文

## 变更

完整安装包内置 DSH 0.4.1-alpha.1 和 0.3.0 版 ZeroWall 软件包。Host 使用 Node.js 24.22.3，原生模块 ABI 为 137。带原生代码的插件需要匹配该 Node 版本的构建产物。桌面壳通过应用安装包更新。Host 组件按操作系统和处理器架构获取签名版本。

插件目录切换至 `dsh-0.4`。插件可以声明其他受管插件的最低版本。桌面版保留满足要求的已安装版本，并在应用整组变更前列出需要联动升级的插件。市场中的单个 Skill 和套装共用目录。遇到本地修改时，需要用户明确选择处理方式。

## 迁移

1. 备份配置和会话数据。替换应用前，请导出[已停用的创作插件](../retire-creation-plugins/guide.zh.md)中的作品。
2. 安装适用于 Windows x64、Linux x64、macOS arm64 或 macOS x64 的完整安装包。将自定义插件与安装目录分开存放。按 Host 的 ABI 重新构建原生扩展。
3. 在设置的更新页选择组件，检查更新并核对全部版本变更。当前任务结束后再重启。如果激活失败，请先检查启动报告。回退应用版本不会降级会话数据。
4. 刷新 ZeroWall AI 云平台的账号模型目录，核对当前模型、推理强度与生图模型。在 Skills 中检查套装成员和本地修改。
