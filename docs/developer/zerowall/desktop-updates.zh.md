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

在安装了 Rosetta 和 Xcode 的 Apple 芯片 Mac 上运行 `bash distribution/scripts/build-local-macos.sh`。脚本使用 `ZEROWALL_NODE_ROOT` 下的 `arm64/bin/node` 和 `x64/bin/node`，要求版本为 24.22.3，默认目录是 `~/dsh-ci/packaging/_tool/node/24.22.3`。可以用 `arm64` 或 `x64` 参数只构建一个架构。两个架构使用独立的工作目录，共享同一提交的辅助程序和下载缓存。在本机签名、公证、启动和更新测试通过后，脚本将已验证文件写入 `~/dsh-ci/local-releases/<提交>/<平台>/`。重试时先检查已有文件的摘要、签名和架构。

验收 9.3.6 安装包时，将通过测试的提交推送到 `build/zerowall-9.3.6`。等 Windows 和 Linux 启动检查及本机两套 Mac 构建通过后，在 `zerowall-stage.yml` 中将 `VERIFIED_RUN` 设为成功构建的运行编号。将该工作流变更推送到 `main` 后，受保护的候选任务会核验源码与构建记录，将四个安装包和 `SHA256SUMS` 写入七牛 `candidates/9.3.6/<commit>/` 并回读校验。正式更新入口、GitHub Releases 和 npm 保持原状。七牛对象查询遇到网络中断、请求超时、限流或服务器错误时，最多尝试五次。只有七牛明确返回 612，脚本才将对象视为不存在。

唯一支持的正式发布入口是 `.github/workflows/zerowall-release.yml`。GitHub 的 `build` 仅构建 Windows 和 Linux。运行 `candidate` 前，在本机准备同一提交的两套 Mac 文件。Mac 上的传输任务只复核和上传本地成品。工作流校验四个平台及插件，创建带签名清单的候选版。运行 `promote` 时会复查候选版并切换稳定更新源。

常规发布在候选版公开且 `acceptance.json` 获批后即可提升版本。工作流拒绝草稿、未来的发布时间、签名不匹配和验收记录不完整的候选版。

`release-9.3.6` 将已审核的四端安装包直接发布为 `v9.3.6`，候选标签和验收摘要均留空。该次发布使用自动化检查和暂存摘要，免交常规验收文件。在签名 Mac 的 `~/dsh-ci/local-releases/<提交>/publisher/` 下准备 GitHub CLI 可执行文件 `gh` 和指向本机七牛配置的符号链接 `settings`。工作流检查原构建、两套 Mac 签名和公证、四个安装包的 SHA-256 及已发布 npm 原包。在本机签名后，工作流校验七牛版本目录，发布 GitHub 正式版，再切换并回读更新入口。完成后移除本次发布的配置链接。

`v9.3.1-rc.4` 也可在自动验收通过后发布。使用 `qiniu-9.3.1` 操作时，生产任务在签名 Mac 上复核本地两套安装包和测试记录，读取[第 63 次工作流](https://github.com/ccfwwm/zerowallscience/actions/runs/52796323176)中已通过测试的 Windows 和 Linux 文件。四端文件须匹配同一份源提交。重试会按 SHA-256 验证缓存的安装包。对于至少 16 MiB 的不可变文件，发布脚本按 8 MiB 分段回读公网文件，只重试中断的分段，并校验完整文件的 SHA-256。发布凭据支持 PKCS#8 PEM 和 Base64 编码，签名前必须匹配应用内置信任公钥。任务仅向七牛发布安装包和更新文件，签名清单位于 `stable/releases/9.3.1/release-index.json`。如果发布签名不可用，仅上传和校验版本目录，任务会报告失败，所有正式更新入口保持原样。该操作不创建 GitHub Release，不发布 npm 包，也不修改插件市场目录。

切换桌面正式更新入口前，每种正式发布流程都会匿名读取 `stable/catalog/dsh-<major>.<minor>/plugins.json` 和所有 `@zerowall` 锁定版本的 npm 元数据。市场目录必须通过 npm 提供每个可独立更新的 ZeroWall 插件的锁定版本。脚本还会核对共享服务，有归档时会比对 npm 摘要。若回读失败，桌面更新入口保持原值。请通过获授权的插件发布流程补齐报错版本和对应市场目录，确认可匿名访问后重跑同一次正式发布。单独重试桌面发布无法修复 npm 或目录。

提升版本时会上传 `stable/releases/<version>/` 下的不可变安装包目录、旧版 `stable/latest.yml` 与 `stable/stable.yml`、`stable/releases/latest.json`、签名的旧版索引 `stable/updates/v1/win-x64.json`，以及签名的 v2 索引 `stable/updates/v2/win-x64.json` 和 `stable/updates/v2/linux-x64.json`。同一次提升操作会在 `newui/releases/<版本>/<平台>/` 发布各平台文件和 `release.json`。校验版本目录后，再刷新 `newui/stable/win-x64/stable.yml`、`newui/stable/linux-x64/stable-linux.yml` 和两个架构的 `newui/stable/mac-<架构>/stable-mac.yml`。工作流在成功前会刷新每个可变指针，并通过公网地址重新读取校验。可变指针要求 `Cache-Control: public, max-age=60, must-revalidate`。

发布元数据采用 Ed25519 资源签名。Windows 9.3.6 安装包使用自签名 Authenticode 证书，系统可能提示发布者未知。工作流核对公开证书和签名记录的 SHA-256 摘要后，将这两个文件发布到 GitHub 和七牛。同一不可变对象出现不同字节时停止发布。记录与旧指针字节保留在 `.desktop-build/zerowall-stable-publications`；切换失败时必须先检查并恢复，再进行发布。

已启用稳定更新源的 8.x 安装可在原渠道检测 9.x。无更新源的 newui 构建需手动安装一次。检测不下载，点击后在后台准备安装包。准备完成后可立即重启或继续工作；已验证的安装包保留到下次正常启动。重启会先检查运行任务，并在安装前停止 Host。

打包会核对 Host 与 Science 实际解析的插件版本、精确版本锁定和运行时插件兼容性策略；没有 `engines.dsh` 时也检查 DSH peer 要求。不匹配即停止打包。生成的 `.exe.plugins.json` 记录所选版本。9.1.6 选择侧边栏 0.32.0，这是 DSH 0.2.2-rc.1 支持的最新版本；侧边栏 0.32.1 要求 DSH 0.2.2-rc.2。

`zerowall:build` 先完成 AI Cloud 声明文件，再编译其余插件。部分已发布的依赖版本锁定会解析到版本更高的本地覆盖，仅依赖 pnpm 工作区排序无法避免使用方读取正在重写的声明文件。

运行时准备将注册表元数据保留在打包存储目录下并优先使用缓存，缺少的条目仍从注册表获取。包完整性校验保持开启，每次构建都检查运行时锁文件和所选插件。

<a id="business-packages"></a>

## 业务包

Science 的 `zerowall.defaultBundles` 生成自有包白名单。通过 `node distribution/scripts/sync-update-policy.mjs --check` 检查；修改归属后使用 `--write` 重新生成 Desktop Host 清单。DSH 核心、Cordis、React 与原生载体由安装包持有。`pnpm run zerowall:verify-formal` 核对本地清单中的精确版本；未发布的本地修订不改变公开目录。业务压缩包按 [npm 分发流程](npm-distribution.zh.md)构建和发布。

Windows 安装包内置 `@zerowall/dsh-computer-use-win`，新 profile 默认关闭。通过插件管理器启用后即可加载其原生 profile 层和电脑操控设置。桌面端会迁移旧 Windows profile 中的无作用域包，并保留启停选择。写入前会检查目标窗口能否响应。文字发出后若无法确认是否写入，请先查看文档，再决定是否重试。

<a id="host-runtime"></a>

## Host Runtime

Desktop Bootstrap 从 `$DSH_HOME/zerowall/host-runtimes/` 解析生效的 Host Runtime；找不到可用外部代际时回退到安装包内置运行时。运行时代际暂存后不可修改，目录中包含签名的 `host-runtime.json`；状态文件记录 `active`、`previous` 和 `pending`。只有在检查任务并停止 Host 后，重启才会激活代际。新 Host 必须报告自身运行时版本、来源和协议，并由主渲染器完成挂载后才确认成功；启动失败会恢复上一代并保留诊断记录。

Host Runtime 元数据发布在 `stable/host-runtime/latest.json`，不可变产物位于 `stable/host-runtime/releases/<version>/`。Bootstrap 在选择运行时前校验 Ed25519 签名、平台、架构、DSH 和 Host 协议版本、Electron/Node ABI、LibreOffice kit、Python、pnpm、载荷大小及 SHA-256。Bootstrap 随 Desktop 安装包提供，旧版 Desktop 不读取外部更新源，继续使用内置 Host。

使用 `pnpm --dir apps/desktop run host-runtime:release -- --runtime <runtime-dir> --output <feed-dir> --version <runtime-version> --product 9.1.2 --dsh 0.2.2-rc.1 --protocol 4 --electron 44.7.0 --abi 149 --libreoffice 0.1.5 --pnpm 11.28.5 --python 3.12.14 --platform win32 --arch x64 --archive-url <https-url> --key-file <ed25519-pem> --key-id <key-id>` 从准备好的 Host 目录生成签名运行时归档和 feed。ABI 使用打包 Electron Runtime 的 `process.versions.modules`。`pnpm --dir apps/desktop run host-runtime:publish -- --stage <feed-dir>` 使用内置信任公钥验证 feed，并上传、校验不可变对象；`--promote <publication.json>` 检查更新指针未被并发修改后才发布 `latest.json`。

设置 → 更新区分随应用版本、生效版本与候选版本。启用业务更新的安装在管理器连接时检查版本。更新只将已选版本和实际依赖安装到新的 profile `.business-updates/generations/<uuid>` 目录。旧的封存版本无需迁移。未更新的插件可能沿用更早的安装目录，备份或迁移 profile 时须完整保留 `.business-updates`。如需退回不支持跨目录引用的旧版桌面应用，请先使用“恢复内置功能”并完成重启。Pnpm overrides 排除共享运行时依赖；每层嵌套候选包的原始运行时要求都必须匹配安装。在 `state.json` 记录待激活代前，候选 bundle patch、包身份、兼容性和完整 SHA-256 封存必须通过。取消准备保留活动代与 profile 配置。

共享的 `restart-transaction.json` 在激活前记录两个原始代际，并在任何确认写入前持久化联合提交决定。中断后重放提交决定或恢复两个原始代际；每次事务的证据保留在 `transactions/` 中。重启先检查任务并锁定准入，然后停止 Host。下一进程在启动 Host 前激活并核验候选字节。Host 插件失败或跳过已更新 bundle 会导致启动失败。只有全部 Client 条目激活且渲染器挂载后，代才被标记为已验证。Host 或 Client 失败时恢复上一代，并独立核验下一次启动。激活中断也会请求恢复。成功重启保留选择、禁用状态、精确版本、兼容性豁免与用户配置；明确的覆盖包缺失时绝不静默回退。

<a id="recovery"></a>

## 恢复

没有活动插件代的旧 profile 会恢复使用随应用提供的插件及明确配置的覆盖包。未使用的 `previous` 记录可以指向已不存在的目录。若激活中断，上一代会成为恢复目标，必须通过校验。封存记录缺失、文件被修改或引用目录丢失时，系统会阻止重试启动 Host 并记录 `restore-failed`。请保留 profile，按下文使用原生恢复操作。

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
