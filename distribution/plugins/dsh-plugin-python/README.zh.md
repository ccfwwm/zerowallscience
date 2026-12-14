# @zerowall/dsh-plugin-python

[English](README.md) | 中文

## 摘要

ZeroWallScience 复用 DSH 内置 CPython 3.12.14 和 uv 0.13.7。首次启动在后台准备哈希锁定的科学计算、MCP 和 OCR 依赖；扩展 wheel 与 OCR 模型使用下载方式，不内置于 Desktop。设置页显示 Python 与 OCR 状态、进度和重试入口；应用启动和普通 PPT 编辑不等待网络。

首次启动以及内置解释器或核心锁更新时，后台会准备新环境。核心依赖包含 `python-docx`、`python-pptx`、`openpyxl` 和 `XlsxWriter`。准备过程按新核心版本解析用户加装的软件包，验证成功后切换环境。解析或安装失败时保留原环境文件和当前指针。如果核心锁文件满足普通技能声明的全部包名或精确版本，技能会复用核心环境。其他主题和已发布的科研能力按需使用独立环境。

核心环境发布到依赖目录下的固定 `env` 路径，等待运行中的任务释放环境后再替换。验证通过后，插件会移除旧核心环境。在相同运行时上更改软件包时，`env/.rollback.json` 保存上一次的依赖声明和锁文件。回退时会在原路径重建环境，缓存缺少所需的 wheel 时可能需要联网。

安装失败时隔离未完成的代际，保留当前环境。取消清理时，当前文件系统操作结束后即停止删除；剩余文件留在 `.discarded-<uuid>` 中，由下次环境写入操作回收。写锁保证不同 Host 不会同时修改。Python 工具会在执行代码前自动准备指定的已发布 `capability_id`。并发请求复用准备任务；Python 设置中显示状态和失败原因。取消等待中的调用会阻止代码执行，但不取消其他调用需要的准备任务。只读的 `resolve_capability` 请求不安装包。停用插件时先取消并等待依赖命令退出，再完成释放。

启动时除软件包元数据外，还验证必需模块的实际导入。模块缺失或无法加载时显示模块名，不暴露异常消息。在 Python 设置中明确重试，会按该环境保存的精确锁文件重建导入失败的环境，并绕过软件包缓存。修复时保留额外安装的软件包及已有回退目标。替代环境全部验证通过后才启用；修复失败或取消时两份环境记录均保持不变。环境记录无效、校验和不符及路径重定向需要先纠正再重试。

## 使用

`resources/runtime/skill-capabilities.json` 保存整理后的技能依赖声明；`science-capabilities.json` 保存带修订号的科研依赖声明。构建从 Skills 所属包复制整理后的声明，因此独立安装的 Python 插件无需查找另一个插件目录即可准备依赖。

Desktop 通过 `DSH_PYTHON_EXECUTABLE` 提供基础解释器。npm 包携带 uv、哈希锁、清单和许可证，不携带扩展 wheel 或模型二进制。首次准备需要网络，已验证环境与模型可离线复用。独立 npm 载体未提供 DSH Python 时通过 uv 获取指定版本；不查找或迁移系统 Python、Conda 及旧 ZeroWall 环境。

在线“科学研究技能套装”使用 `python_environment` 操作 `resolve_capability` 和 `prepare_capability`。能力 ID、Python 版本、依赖及模块探测项只来自包内 `resources/runtime/science-capabilities.json`，不会接受导入技能自行声明的依赖。解析不会安装软件包；准备操作会启动由 `task_status` 查询的任务。每项能力使用独立的哈希锁定环境和回执；新环境原子发布，不会改变共享核心环境。普通套装使用内置 Python 3.12.14；AlphaGenome Atlas 使用单独由 uv 管理的 Python 3.14.0，首次选用时下载。下载解释器与软件包需要网络。可选能力准备失败时，核心 Python 和已成功提交的能力环境仍然可用。

技能套装与 Python 插件版本不匹配时，请同时更新两者。桌面安装包内置当前平台的 uv 和核心依赖锁文件。npm 插件按系统和架构选择 Windows x64、Linux x64、macOS Intel 或 Apple 芯片的资源。可选功能还需要相应平台的依赖 wheel。

路径由环境变量或 profile 提供：

| 环境变量 | 用途 |
| --- | --- |
| `DSH_PYTHON_EXECUTABLE` | DSH 基础解释器的绝对路径 |
| `DSH_HOME` | DSH 用户数据目录，包含默认依赖存储 |
| `ZEROWALL_PYTHON_DEPENDENCIES_ROOT` | 共享环境、可选依赖和记录的目录 |
| `ZEROWALL_PYTHON_ASSETS_ROOT` | 对应目标平台的清单、uv 和哈希锁 |
| `ZEROWALL_PYTHON_WHEELHOUSE` | 可选绝对目录，包含清单锁定的核心 wheel |
| `ZEROWALL_UV_EXECUTABLE` | 可选 uv 路径，版本必须与资源一致 |
| `ZEROWALL_PYTHON_INDEX_URL` | 核心与专题使用的 HTTPS 索引；默认清华，设置提供阿里云和官方 PyPI 选项 |

在 Python 设置中确认的软件包索引原子保存到依赖存储的 `settings.json`，下次启动时优先于 profile 或环境变量提供的初始值。索引 URL 不得包含凭据、查询参数或片段。保存失败时保留当前配置；诊断不返回命令错误输出，子进程不继承令牌、密钥、secret 或密码变量。

核心安装按 `core.lock` 执行强制哈希校验，并只使用二进制 wheel。仅显式配置 `ZEROWALL_PYTHON_WHEELHOUSE` 时启用离线来源，不自动选择源码检出的旧 wheel 目录。明确指定目录无效时停止准备。可选专题成功更新后，插件会等待运行中的任务完成，再移除该专题的旧环境。

准备后向消费者发布 `ZEROWALL_PYTHON_ENV_ROOT`、`ZEROWALL_PYTHON_EXECUTABLE` 和 `ZEROWALL_PYTHON_SITE_PACKAGES`；消费者先等待就绪再启动进程。子进程环境移除外部 Python 和 Conda 覆盖变量，不写死安装目录、用户名和旧环境路径。

当前目标元数据覆盖 Windows x64，其他平台交付前须准备匹配资源。OCR V5 使用 RapidAI 官方 ModelScope 国内固定版本地址，并锁定大小和 SHA-256。模型默认保存在 `DSH_HOME` 下的可写目录；`ZEROWALL_OCR_MODELS_ROOT` 可覆盖目录，`ZEROWALL_OCR_MODEL_MIRROR` 可指定兼容的 HTTPS 镜像目录。半成品不会成为可用模型；下载最多尝试 `downloadAttempts` 次（默认 3），每次由 `timeoutMs` 限时。停用插件会取消并等待准备结束。

## 开发

在仓库根目录运行 `pnpm run zerowall:build` 编译插件。GitHub Actions 的 ZeroWall Science desktop 工作流负责打包并在独立目录中验证安装。

使用 `node distribution/scripts/prepare-python-runtime.mjs --python <absolute-target-interpreter> --target win-x64 --refresh-lock` 重新生成平台资源。省略 `--refresh-lock` 时保留已提交的锁文件。`--download-wheels` 将可选验收文件写到发布资源之外的 `.artifacts/python-downloads`。再发行时保留 uv 与 OCR 的许可证。

Python 设置展示实际 uv 版本，通过 catalogIndexUrl 搜索包名，并支持模糊筛选包名和版本。包目录默认使用阿里云 Simple 索引，与控制依赖安装的 indexUrl 相互独立。选择准确版本后先预览兼容依赖计划，再明确应用。查询失败不改变当前环境。
