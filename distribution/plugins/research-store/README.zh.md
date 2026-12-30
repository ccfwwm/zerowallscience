# @zerowall/research-store

[English](README.md) | 中文

## 摘要

在科研与 MCP 插件之间共享 SQLite 存储。消费者提供数据库路径并负责关闭存储。此包不启动应用。

## 使用

ZeroWall Desktop 根据安装清单选择此包。在插件页检查状态和插件提供的配置。ZeroWall Science 9.2 使用 DSH 0.4.1-alpha.1 和 Node.js 24.22.3。更新时保留已有配置与数据。

详细工作流及历史平台要求见[保留的迁移参考](migration-reference.md)。当前依赖版本以包清单为准。

## 开发

在仓库根目录运行 `pnpm run zerowall:build` 编译插件。GitHub Actions 的 ZeroWall Science desktop 工作流负责打包并在独立目录中验证安装。

再发行时保留包内 LICENSE 及第三方声明。
