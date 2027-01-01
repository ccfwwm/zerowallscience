# @zerowall/dsh-claude-coderun

[English](README.md) | 中文

## 摘要

插件内置 Anthropic Claude Agent SDK `0.3.358`。CLI 版本由独立配置管理。

登录 ZeroWall 后分别授权两个助手的分组，支持连续对话和单层协作。

## 使用

选择 Claude Code 或 Codex 后，通过 DSH 的模型菜单或 `/model` 选择兼容的模型和推理强度。首次发送时确认 AI 云平台分组和倍率，当前模型会成为协作任务的默认模型。可在「设置 → 助手与协作」中更改默认模型或撤销授权。两个助手在设置中各有独立页面。

账号、节点、提供商和倍率一致时，同一授权分组内可切换对话模型，协作任务仍使用原默认模型。更换分组请新建会话。请求失败时不会自动切组。若所选模型不可用或授权失败，输入框会保留草稿。授权标识只保存在本机，退出登录会清除授权。

详细工作流及历史平台要求见[保留的迁移参考](migration-reference.md)。当前依赖版本以包清单为准。

托管 Claude Code 使用分组的 Messages 接口，Codex 使用 Responses 接口。模型目录只能用于筛选，实际兼容性取决于网关。已有手动 Anthropic Messages 路由仍可用于 Claude Code。智能协作默认开启，助手可委派给另一位已授权的助手。必要的任务内容会发往对方分组，各组分别计费。关闭协作阻止新委派，在任务侧栏可单独停止已运行的委派。

Codex 默认使用独立目录中的 0.180.0，配置项为 `codexVersion` 和 `codexStartupMs`（默认 45000 毫秒）。原生沙箱只读，写操作通过主机会话工具及其审批策略执行。主会话按原有授权和目录恢复，子任务使用临时线程。上次提交结果未知时请核对工作区并新建会话。

新建 Claude Code 会话时，主对话和 Claude 子代理的 Prompt Cache 默认保留 `5m`。两项设置均可选择 `5m`、`1h` 或 `auto`。保存后对新会话生效，外部 TTL 覆盖仍优先。

自动准备时会更新旧版运行器。用户主动回退后，应用在目标版本变化前保留回退选择。运行准备使用 Desktop 提供的独立 Node 与 pnpm 路径，不使用个人 Claude 安装。安装脚本的 PATH 优先使用内置 Node 目录；隔离依赖采用扁平目录，缩短 Windows 安装脚本所在的路径。插件 Config 默认 `version: 2.1.358`、`registry: https://registry.npmmirror.com` 和 `autoInstall: true`。数据目录默认为 `DSH_HOME/zerowall/claude-code/runtime`，可通过 `runtimeRoot` 或 `ZEROWALL_CLAUDE_RUNTIME_ROOT` 覆盖。状态刷新只执行限时版本探测，不安装或移动激活指针。自动准备、手动安装和会话启动共享任务；候选失败保留有效版本。退出时取消并等待安装进程树结束；明确卸载会持久化禁止自动安装的状态，手动安装可恢复。

## 开发

在仓库根目录运行 `pnpm run zerowall:build` 编译插件。GitHub Actions 的 ZeroWall Science desktop 工作流负责打包并在独立目录中验证安装。

再发行时保留包内 LICENSE 及第三方声明。

Claude 使用当前会话的 Host 工具桥接 MCP，支持按需能力发现。会话插件目录包含启用的 Skills 并保留相对资源，包括从 Desktop ASAR 归档复制给原生 CLI 的资源。外部 MCP 凭据和直接连接配置由 Host 管理。Host 工具 NAME 在 Claude 中调用为 mcp__zerowall__NAME；Skills 中的 MCP 引用也会转成桥接名称。注册变化会刷新会话工具定义；工具操作启用新 Skills 后会同步投影。
