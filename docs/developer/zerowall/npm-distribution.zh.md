---
description: "构建与发布 ZeroWall npm 插件。"
---

# ZeroWall npm 发行版

[English](npm-distribution.md) | 中文

## 摘要

ZeroWall Desktop 默认提供上游 npm 插件和 ZeroWall 业务插件。自有包使用 `@zerowall` 和 npm `latest` 标签。自有插件声明 DSH 和 peer 依赖的最低兼容版本。Desktop 通过锁文件固定精确版本。

随 Desktop 提供的业务包通过设置 → 更新：精确 npm 版本在用户目录封存为候选代，重启后激活。白名单、共享运行时与恢复行为见[软件更新](desktop-updates.zh.md)。

## 目录

- [包的归属](#package-ownership)
- [构建与检查压缩包](#build-and-inspect-archives)
- [发布](#release)
- [已有配置](#existing-profiles)
- [开发备注](#dev-note)

<a id="package-ownership"></a>
## 包的归属

[Science 清单](../../../distribution/science/package.json) 维护默认选择。Desktop 分别选择各组合包，使每个插件可以独立停用，避免重复注册。Science 补丁配置 Discover 和账户引导。单独安装 Science 不会启用其全部依赖。

| 归属 | 包 |
|---|---|
| 上游 npm | `dsh-free-search`、`dsh-better-sidebar`、`dsh-ssh-ops`、`@michengai/dsh-archive-manager` |
| ZeroWall 业务 | 合并 Harvest 的 Zotero、生图与改图、Claude、AI 云平台和品牌界面 |
| 共享服务 | 环境配置、MCP、Python、科研存储和资源完整性 |

第三方包保留上游实现和原生配置。排除 File Review、Dream Skin、Open File Viewer 和 Office Tools。Office 预览仍使用官方转换服务和 LibreOffice kit。

桌面版内置 `dsh-free-search` 1.8.8，随包附带原始 MITNC-1.0 许可。再分发时须保留软件包中的 LICENSE 文件和对应条款。

Desktop 应用 [Better Sidebar 补丁](../../../patches/dsh-better-sidebar@0.37.0.patch)，支持拖入文件引用并适配 Host 路由。侧边栏的 HTTP 和 WebSocket 路由要求使用经 WebServer 验证的 owner 身份。

<a id="build-and-inspect-archives"></a>
## 构建与检查压缩包

在仓库根目录完成锁定依赖安装后，打包前先运行以下检查。

```sh
node distribution/scripts/verify-upstream-plugins.mjs
pnpm run zerowall:build
pnpm run zerowall:pack
pnpm run zerowall:verify-formal
```

首条命令匿名查询 npm 官方仓库的 `latest`，逐项核对 [Desktop Host](../../../apps/desktop-host/package.json) 的 `profileOverrides` 中除 `@zerowall` 外的直接依赖。检查对比 Host 固定版本、Science 最低版本、Host 本地安装、锁文件中的版本及归档完整性摘要，并按应用启动规则验证本地和 npm 清单与 DSH 的兼容性。

每次查询限时 10 秒，临时故障最多重试一次。查询失败或信息不一致时停止打包。网络恢复后重新检查。若上游已更新，先审核版本说明、许可证与补丁，再同步调整清单和锁文件。检查命令不会安装插件或改写文件。

打包命令检查导出、补丁、README 和许可证，拒绝本地依赖协议，并将版本和 SHA-512 完整性值写入 `.artifacts/zerowall-npm/manifest.json`。它使用现有产物，不重复构建。通过 `--output <directory>` 和 `--packages <comma-separated-names>` 选择独立的发布集合。保留这些准确归档用于发布。

将这些归档和对应的 DSH 版本安装到独立目录，再运行 `pnpm run zerowall:check-install <directory>`。命令导入公开 Host 入口、检查安装版本，并拒绝重复的 DSH 或 LibreOffice kit 版本。报告写入 `.artifacts/zerowall-npm/installed-validation.json`；通过 `--manifest <path>` 和 `--output <path>` 选择独立的发布清单与报告。

<a id="release"></a>

<a id="publish"></a>
## 发布

在 `main` 上运行 `zerowall-release.yml` 的 `plugins` 操作，可以独立发布插件。`main` 的最新提交修改[插件发布请求](../../../distribution/npm-release.json)中的构建编号或归档修订号时也会触发该操作。填写已成功构建 Windows 和 Linux 的运行编号、桌面版本和 Science 版本。两份通过本地测试的 Mac 安装包必须来自 GitHub 为该次构建记录的提交。工作流检查构建记录，如果此后应用代码有变化则停止。修订归档时，包清单只能更正仓库字段。已经发布的版本不能重新打包。

`zerowall-production` 环境需要向 `@zerowall` 发布包和管理版本标签的权限。各包授权 `ccfwwm/zerowallscience` 仓库的 `zerowall-release.yml` 工作流在此环境下发布。包清单中的 `repository.url` 必须指向该 GitHub 仓库，`repository.directory` 必须指向各自的源码目录。签名发布无需保存 npm 令牌。任务校验全部归档摘要、安装版本和版本冲突，先发布依赖，再发布使用这些依赖的包。所有包在 DSH 系列标签上通过验证后才更新 `latest`。中断后使用原始 `science-plugins` 归档重跑失败的任务。已发布的内容如有改动，必须递增版本。

发布任务最多等待 30 分钟让 npm 完成扫描，确认全部归档后才更新 `latest`，并再次检查两个标签。修复发布脚本后如要续发，保留原构建编号，递增 `revision`，将打包成功的运行编号和 `science-plugins` 的 SHA-256 摘要分别填入 `archiveRun` 和 `archiveDigest`。工作流只接受来自 `main`、源码一致且未过期的归档。新构建应省略这两个字段。

`pnpm run zerowall:isolated --registry` 从公开 npm 回装精确版本，逐个核对锁文件与归档摘要并导入 Host 入口。通过后才上传对应系列的插件目录和图标，并验证匿名访问。桌面更新入口和 GitHub Releases 保持不变。

在工作区运行 `node distribution/scripts/publish-plugins.mjs status` 即可检查公开版本、两个标签和插件目录，无需凭据或本地归档。读取 npm、插件目录和稳定版本信息时，如果网络暂时中断或服务器返回 HTTP 408、502、503、504，发布器会在请求时限内最多尝试五次。版本或完整性校验不符时停止发布。

本地归档检查不代表 registry 发布、需登录工作流或 Windows 安装验收通过。原生客户端验收遵循 [Windows 交付指南](windows-delivery.zh.md)。

<a id="existing-profiles"></a>

<a id="migration"></a>
## 已有配置

Desktop 将已启用、由安装器提供的旧包身份改为 `@zerowall`，并保存 `package.before-zerowall-scope.json`。新增默认 bundle 只补齐一次，记录在 `zerowall.defaultBundles`，并保存 `package.before-default-plugins.json`；无此记录的 profile 补入当前默认集合。后续启动保留停用和恢复选择，显式依赖保留名称及版本。用户补丁、凭据、任务数据和项目路径仍由用户管理。见[升级指南](../../upgrade-guide/v0.2.2-rc.1/zerowall-npm-scope/guide.zh.md)。

安装器提供的插件显示在“内置插件”，包括停用、缺失及失败的包。用户安装的组合包显示在“已安装插件”。打开插件可查看版本、状态、说明和插件提供的配置。内部运行组件位于高级清单。刷新只读取状态，不保存配置。

<a id="dev-note"></a>
## 开发备注

<details>
<summary>维护细节 — 点击展开</summary>

Registry 回装及需登录的工作流需要相应发布权限和账号授权。

</details>
