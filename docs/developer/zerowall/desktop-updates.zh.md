---
description: "管理 ZeroWall 独立 EXE 更新源与重启激活的 npm 业务更新。"
---

# ZeroWall 软件更新

[English](desktop-updates.md) | 中文

## 摘要

Windows 安装包使用七牛，业务插件使用 npm，Host Runtime 使用签名的 `stable/host-runtime/` 更新源。检查只发现版本，不下载包。下载需要用户操作；EXE 准备好后等待重启，停止运行中的任务前需要确认。官方环境配置服务保留当前端点。9.x 正式版沿用原版 8.x 稳定通道。

## 目录

- [桌面发布](#desktop-release)
- [业务包](#business-packages)
- [Host Runtime](#host-runtime)
- [恢复](#recovery)
- [验收](#qualification)
- [开发说明](#dev-note)

<a id="desktop-release"></a>

## 桌面发布

公开的[发布配置](../../../apps/desktop/config/zerowall-release.json) 区分 9.x 正式通道与预览构建。Windows 正式版沿用 appId `com.zerowall.science`、`ZeroWallScience.exe`、`stable/latest.yml` 和不可变的 `stable/releases/<version>/` 产物。预览构建保留独立的 `newui` 身份与更新地址。ZeroWall 包声明精确稳定版本和 `latest` 标签，不标记 preview 发布状态。

显式的 `package:zerowall:stable` 命令生成已批准的未签名 Windows x64 正式版，包含更新地址。其他未签名构建仍是无更新源的测试产物。产品版本 9.1.6 与内置 DSH 0.2.2-rc.1 独立。[9.1 Host Runtime 升级指南](../../upgrade-guide/v0.2.2-rc.1/zerowall-host-runtime/guide.zh.md) 说明 Bootstrap 与外部运行时迁移。打包仅读取公开配置，七牛与资源签名凭据保留在忽略的 `apps/desktop/config/publishing/.env.qiniu` 及其引用的 PEM 文件中。

`publish:zerowall:stable --stage <absolute-exe> --version 9.1.6` 要求打包生成的 `.exe.plugins.json`，校验安装包身份与资源信任，暂存不可变的 EXE、blockmap 和签名元数据。签名检测索引绑定安装包大小、SHA-256、SHA-512 及内置插件版本。暂存时可用 `--notes-file <utf8-file>` 设置桌面更新界面显示的版本说明。`--promote <absolute-publication.json>` 重新检查全部对象，拒绝并发指针变更，切换旧版 YAML、官网 JSON 与 `stable/updates/v1/win-x64.json`，刷新 CDN 并验证三个指针。可变指针要求 `Cache-Control: public, max-age=60, must-revalidate`；公开缓存头不符时验证失败。

发布元数据采用 Ed25519 资源签名，与 Windows Authenticode 独立。安装包沿用 8.x 的未签名方式。同一不可变对象出现不同字节时停止发布。记录与旧指针字节保留在 `.desktop-build/zerowall-stable-publications`；切换失败时必须先检查并恢复，再进行发布。

已启用稳定更新源的 8.x 安装可在原渠道检测 9.x。无更新源的 newui 构建需手动安装一次。检测不下载，点击后在后台准备安装包。准备完成后可立即重启或继续工作；已验证的安装包保留到下次正常启动。重启会先检查运行任务，并在安装前停止 Host。

打包会核对 Host 与 Science 实际解析的插件版本、精确版本锁定和运行时插件兼容性策略；没有 `engines.dsh` 时也检查 DSH peer 要求。不匹配即停止打包。生成的 `.exe.plugins.json` 记录所选版本。9.1.6 选择侧边栏 0.32.0，这是 DSH 0.2.2-rc.1 支持的最新版本；侧边栏 0.32.1 要求 DSH 0.2.2-rc.2。

`zerowall:build` 先完成 AI Cloud 声明文件，再编译其余插件。部分已发布的依赖版本锁定会解析到版本更高的本地覆盖，仅依赖 pnpm 工作区排序无法避免使用方读取正在重写的声明文件。

运行时准备将注册表元数据保留在打包存储目录下并优先使用缓存，缺少的条目仍从注册表获取。包完整性校验保持开启，每次构建都检查运行时锁文件和所选插件。

<a id="business-packages"></a>

## 业务包

Science 的 `zerowall.defaultBundles` 生成自有包白名单。通过 `node distribution/scripts/sync-update-policy.mjs --check` 检查；修改归属后使用 `--write` 重新生成 Desktop Host 清单。DSH 核心、Cordis、React 与原生载体由安装包持有。`pnpm run zerowall:verify-formal` 核对本地清单中的精确版本；未发布的本地修订不改变公开目录。业务压缩包按 [npm 分发流程](npm-distribution.zh.md)构建和发布。

Windows 安装包内置 `@zerowall/dsh-computer-use-win`，新 profile 默认关闭。通过插件管理器启用后即可加载其原生 profile 层和电脑操控设置。桌面端会迁移旧 Windows profile 中的无作用域包，并保留启停选择。写入前会检查目标窗口能否响应。文字发出后若无法确认是否写入，请先查看文档，再决定是否重试。

设置 → 更新显示随包版本、生效版本和可用版本。独立更新会将指定版本的包暂存到 profile 下的 `.business-updates/generations/<uuid>` 目录。Pnpm overrides 排除共享运行时依赖。所有嵌套包都必须支持安装的运行时。桌面端检查 bundle patch、包身份和兼容性，用 SHA-256 封存文件，再在 `state.json` 中记录待激活的更新。取消准备会保留当前插件和用户配置。

使用内置 Host 且没有待激活的更新时，桌面端会在启动前比较已验证的当前插件与安装包中的版本。如果安装包包含全部插件且版本均相同或更高，桌面端直接使用随包插件，跳过旧插件目录的遍历。Windows 内置的电脑操控插件也会替代已停用的独立版 0.6.5 和 0.6.6。若有独立插件版本更高，桌面端会保留当前选择并分批校验文件，使窗口能在校验期间响应输入。

Host 和主渲染器确认启动成功后，桌面端在后台清理已失效的托管插件目录，包括启动时已存在的未完成安装。待处理的更新、含有非预期顶层文件或自定义补丁的目录，以及启动后新增的安装都会保留。清理时不会沿目录链接进入目标，也会在下次启动时重试清理被占用的文件。

<a id="host-runtime"></a>

## Host Runtime

Desktop Bootstrap 从 `$DSH_HOME/zerowall/host-runtimes/` 解析生效的 Host Runtime；找不到可用外部代际时回退到安装包内置运行时。运行时代际暂存后不可修改，目录中包含签名的 `host-runtime.json`；状态文件记录 `active`、`previous` 和 `pending`。只有在检查任务并停止 Host 后，重启才会激活代际。新 Host 必须报告自身运行时版本、来源和协议，并由主渲染器完成挂载后才确认成功；启动失败会恢复上一代并保留诊断记录。

Host Runtime 元数据发布在 `stable/host-runtime/latest.json`，不可变产物位于 `stable/host-runtime/releases/<version>/`。Bootstrap 在选择运行时前校验 Ed25519 签名、平台、架构、DSH 和 Host 协议版本、Electron/Node ABI、LibreOffice kit、Python、pnpm、载荷大小及 SHA-256。Bootstrap 随 Desktop 安装包提供，旧版 Desktop 不读取外部更新源，继续使用内置 Host。

使用 `pnpm --dir apps/desktop run host-runtime:release -- --runtime <runtime-dir> --output <feed-dir> --version <runtime-version> --product 9.1.2 --dsh 0.2.2-rc.1 --protocol 4 --electron 44.7.0 --abi 149 --libreoffice 0.1.5 --pnpm 11.28.5 --python 3.12.14 --platform win32 --arch x64 --archive-url <https-url> --key-file <ed25519-pem> --key-id <key-id>` 从准备好的 Host 目录生成签名运行时归档和 feed。ABI 使用打包 Electron Runtime 的 `process.versions.modules`。`pnpm --dir apps/desktop run host-runtime:publish -- --stage <feed-dir>` 使用内置信任公钥验证 feed，并上传、校验不可变对象；`--promote <publication.json>` 检查更新指针未被并发修改后才发布 `latest.json`。

共享的 `restart-transaction.json` 在激活前记录两个原始代际，并在任何确认写入前持久化联合提交决定。中断后重放提交决定或恢复两个原始代际；每次事务的证据保留在 `transactions/` 中。重启先检查任务并锁定准入，然后停止 Host。下一进程在启动 Host 前激活并核验候选字节。Host 插件失败或跳过已更新 bundle 会导致启动失败。只有全部 Client 条目激活且渲染器挂载后，代才被标记为已验证。Host 或 Client 失败时恢复上一代，并独立核验下一次启动。激活中断也会请求恢复。成功重启保留选择、禁用状态、精确版本、兼容性豁免与用户配置；明确的覆盖包缺失时绝不静默回退。

固定 DSH 根目录在升级过程中保持为解析出的用户数据目录。首次迁移只从保留的版本化目录补入缺失的附件、插件配置、MCP 记录、工作区设置和 Skills 文件。已有文件、明确删除记录、启停状态、工作区作用域和凭据继续使用当前值。迁移会在固定根目录写入收据，不替换根目录，也不创建另一个活动副本。Host 启动诊断记录首次绘制、Host 就绪、渲染器就绪、可输入和超过 100 毫秒的事件循环阻塞，不记录提示词、凭据或文件内容。

<a id="recovery"></a>

## 恢复

恢复后的启动在设置 → 更新保留提示。**恢复随应用提供的功能**准备基线代并要求重启，不修改用户 patch、账户或明确的 profile 依赖。恢复失败持续可见，并阻止新的普通业务更新。无法启动到设置时，原生恢复弹窗中明确的禁用插件操作将更新日志归档为 `state-before-repair-<uuid>.json`，重置代选择，并使用现有 profile 恢复流程。候选目录与证据保留供诊断。

不要手动替换已封存代内的文件，也不要删除日志来制造启动成功。报告失败时保留 profile 与发布记录。EXE 安装修复遵循原生更新器已有的任务关闭与确认流程。

<a id="qualification"></a>

## 验收

测试覆盖候选准备、运行时依赖拒绝、完整性失败、激活中断、版本持久化及独立恢复；发布器测试使用内存对象存储和注入的签名校验器。这些测试不代表公网版本可用或硬件签名完成。需要在已安装应用中验收 Windows 原生按钮、最大化/Snap 与 100/125/150% 缩放。使用两个真实签名版本核验检测、下载、安装、重启及最终版本，并对比公网安装包摘要与本地记录。认证与支付使用批准的测试账户，不进行真实扣款。

<a id="dev-note"></a>

## 开发说明

<details>
<summary>维护者详情——点击展开</summary>

发布及激活日志不属于 Session 持久化，不改变会话记录格式。签名凭据、npm 授权与可访问的七牛存储空间属于部署输入，不是仓库默认值。

</details>
