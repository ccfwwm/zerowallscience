# @zerowall/dsh-plugin-mcp

[English](README.md) | 中文

## 摘要

管理 MCP 连接与凭据引用。databasePath 可指定 SQLite；默认使用 ZEROWALL_RESEARCH_DB，未设置时使用 DSH home 下的 zerowall/research.sqlite。连接中新发现的工具从后续模型步骤开始可用；Host 拒绝对话直接执行远程 R 项目管理。

## 使用

通过桌面托管工具 `cellgemma` 提交云端任务。仅询价不会下单。明确要求执行且账户已授权时，估价暂缺或未回复费用提醒均不阻止提交。计算始终在云端进行。

普通对话默认使用 `toolLoading: on-demand`：先展示基础工具和 `tool_search`，组装提示词时无需等待 MCP 目录就绪。按能力或精确名称搜索后，下一个模型步骤加载对应插件工具定义。`mcp_search` 连接匹配的服务，最多加载 `toolSearchLimit` 个匹配定义（默认 5）；`mcp_connect` 显式加载一个服务的完整实时工具列表。选择按会话隔离，并从成功的发现结果恢复。权限检查和原生执行继续生效。自定义和 PTC 预设保留各自的执行器。

在 MCP 插件条目中设置 `alwaysAvailableTools` 可替换基础工具名称列表；设置 `toolLoading: all` 可恢复全量展示和组装提示词时自动连接。更新此插件后重启桌面端。

ZeroWall Desktop 根据安装清单选择此包。在插件页检查状态和插件提供的配置。ZeroWall Science 9.2 使用 DSH 0.4.1-alpha.1 和 Node.js 24.22.3。更新时保留已有配置与数据。设置页标记当前选中的连接并显示其运行状态。连接启动、工具发现或列表读取失败时，设置会自动刷新连接列表。刷新保留当前连接的未保存编辑。创建成功后即使列表读取失败，也会保留新连接的编辑状态。

Python MCP 连接等待 Python 依赖服务准备完成后再启动。解释器、环境和依赖路径使用 `ZEROWALL_PYTHON_EXECUTABLE`、`ZEROWALL_PYTHON_ENV_ROOT` 和 `ZEROWALL_PYTHON_SITE_PACKAGES`。Node 与 HTTP 连接不等待 Python。依赖失败会显示在连接状态中；先重试 Python 准备，再重新连接。

Bio Tools 和 Ketcher 资源随本 npm 包提供；SciMaster 服务从锁定的构建依赖原样复制，并附带许可证。已安装插件直接启动内置服务，无需安装 SciMaster CLI 及其 React 终端界面。桌面安装包将资源树保留在 ASAR 外。绝对路径环境变量 `ZEROWALL_BIO_TOOLS_ROOT`、`ZEROWALL_KETCHER_ROOT` 和 `ZEROWALL_SCI_ROOT` 可选择其他资源目录；`ZEROWALL_SCIMASTER_ENTRY` 可选择其他 SciMaster 入口。Node 使用 `DSH_DESKTOP_NODE_EXECUTABLE` 或当前 Host 可执行文件。资源查找不检查旧 Python 安装。

科研工作流模块仅在保留相应 Skill 时声明关联。遗传学使用 `zerowall-mr`，OmicVerse 使用 `zerowall-omicverse`；计算、文件传输和包管理直接提供操作参数。

Host 工作流可调用当前模型步骤开始后注册的无条件 R 工具。当前会话的权限限制和执行守卫继续生效；发现工具不会向模型展示全部 R 工具定义。

详细工作流及历史平台要求见[保留的迁移参考](migration-reference.md)。当前依赖版本以包清单为准。

## 开发

在仓库根目录运行 `pnpm run zerowall:build` 编译插件。GitHub Actions 的 ZeroWall Science desktop 工作流负责打包并在独立目录中验证安装。

再发行时保留包内 LICENSE 及第三方声明。

保留的 R 服务名称为 zerowallrmcp，工具前缀为 mcp__zerowallrmcp__。启动时迁移 rmcp 和 zerowall-rmcp 配置，保留凭据及用户配置。远程服务地址与已有会话项目绑定保持原身份。
