# @zerowall/dsh-plugin-environment

启动时先恢复安全存储，再校验七牛云签名配置并补全缺失变量。自定义值、进程环境变量和用户删除记录均保留。设置页展示同步状态，并提供只补全缺失值的重试；“恢复官方默认”仍需明确确认替换。网络或签名失败不改变本地配置。`ready()` 等待本地恢复及首次同步尝试，离线时正常完成；安全存储失败则拒绝完成，阻止依赖服务使用未知凭据。

[English](README.md) | 中文

## 摘要

在插件详情或设置页配置环境变量和上下文预算，生图设置归属生图插件。凭据保存在 Host 安全存储；打开或刷新页面只读取配置。

在 Windows 上，插件根据 `SystemRoot` 或 `windir` 为 Host 的 PATH 补齐缺失的系统目录，让打开文件夹和使用默认程序打开文件时能够找到 Explorer 与 PowerShell。保留原有工具查找顺序；卸载时仅撤回本插件添加的目录，不修改 Windows 保存的系统和用户 PATH。

加密变量元数据保存变量列表和退役变量清理凭证，继续读取旧配置中的变量名。恢复和同步不编辑 profile 配置，因此启动后立即重启更新时，可以等待初始化结束，而不会等待 Loader 重载。卸载会取消官方请求，并等待已开始的恢复结束。

对话输入栏提供 32k–1m 上下文预算，默认 500k。达到 90% 时，Host 精简工具结果并压缩较早对话，同时为模型输出预留空间。按会话读取和保存依赖实时 Agent 注册表；调整写入 Session 日志。保存未确认时保留最后确认的显示值，并提示重新打开对话核对实际预算。

## 使用

ZeroWall Desktop 根据安装清单选择此包。在插件页检查状态和插件提供的配置。ZeroWall Science 9.2 使用 DSH 0.4.1-alpha.1 和 Node.js 24.22.3。更新时保留已有配置与数据。

详细工作流及历史平台要求见[保留的迁移参考](migration-reference.md)。当前依赖版本以包清单为准。

## 开发

在仓库根目录运行 `pnpm run zerowall:build` 编译插件。GitHub Actions 的 ZeroWall Science desktop 工作流负责打包并在独立目录中验证安装。

再发行时保留包内 LICENSE 及第三方声明。

MinerU 未配置 Token 时显示远程轻量 Agent 可用。科研 Precision 工作流需要 Token；两种模式均向 MinerU 发送文档。已保存的 MinerU 凭据优先于 MINERU_API_TOKEN。
