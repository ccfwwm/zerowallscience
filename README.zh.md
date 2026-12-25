# ZeroWall Science

[![官方网站](https://img.shields.io/badge/%E5%AE%98%E7%BD%91-zerowallscience.org-0b1633?style=flat-square)](https://zerowallscience.org/) [![版本下载](https://img.shields.io/badge/%E4%B8%8B%E8%BD%BD-GitHub%20Releases-2563eb?style=flat-square)](https://github.com/ccfwwm/zerowallscience/releases) [![桌面版本](https://img.shields.io/badge/%E6%A1%8C%E9%9D%A2%E7%89%88-9.2.9-7c3aed?style=flat-square)](https://github.com/ccfwwm/zerowallscience/releases)

[English](README.md) | 中文

![ZeroWall Science 科研桌面工作区](docs/assets/zerowall-science-hero.png)

> **面向思考、操作与创作的科研桌面。**
>
> ZeroWall Science 将模型、文献、文件、桌面应用、计算环境和最终产物放进同一个可检查的工作区。你只需要描述想要的结果，工作区会在获得授权后收集上下文、执行操作，并把证据和产物保留在同一条会话中。

[官方网站](https://zerowallscience.org/) · [使用文档](https://zerowallscience.org/docs/) · [版本下载](https://github.com/ccfwwm/zerowallscience/releases) · [问题反馈](https://github.com/ccfwwm/zerowallscience/issues)

## 你可以完成什么

| 能力 | 可以完成的工作 |
| --- | --- |
| 模型工作区 | 提问、规划、比较答案，并让完整对话上下文与项目保持关联。 |
| 桌面自动化 | 用自然语言控制已批准的 Windows 和 macOS 应用，包括打开工具、点击、输入、滚动、读取窗口和截图。 |
| 截图工作流 | 控制电脑上的截图软件，截取指定窗口或区域，再把结果带回科研会话进行检查。 |
| 图像创作 | 生成新视觉素材、编辑参考图片、选择图像模型和画质，并把产物用于科研表达。 |
| 文献与文档 | 连接 Zotero、检索论文、使用 MinerU 解析文档，并让原始材料靠近分析过程。 |
| 科学计算 | 在需要真实计算时使用内置 Python、已配置环境、SSH 资源、MCP 服务和科研工作流工具。 |
| 演示文稿与媒体 | 将发现整理成图表、报告、可编辑演示文稿、视频和其他可分享产物。 |
| Skills 与 MCP | 为工作流添加领域指令和工具，不需要修改桌面核心。 |
| 更新与插件 | 通过产品内置流程更新桌面运行时和 ZeroWall 功能插件。 |

## 一条会话贯穿完整科研流程

ZeroWall Science 面向从问题到可核验结果之间的全部工作。

1. **定义问题**，说明目标、证据和约束。
2. **收集上下文**，读取项目文件、文献、Zotero、网页资源和已连接的 MCP 工具。
3. **操作桌面**，处理位于本地应用、浏览器或截图软件中的任务。
4. **计算与转换**，使用 Python、远程资源、文档解析器或领域工作流。
5. **制作产物**，输出图表、报告、演示文稿、视频或整理后的科研材料。
6. **检查过程**，在同一会话里查看提示词、工具结果、授权记录和最终文件。

## 在授权下控制电脑

Computer use 让智能体能够操作桌面应用。它可以打开截图工具、截取窗口、完成应用内流程、把信息复制回会话，并根据你批准的结果继续工作。

控制过程保持清晰可见。你先启用 Computer use，再用自然语言说明任务，检查应用授权请求，只允许需要被控制的应用。桌面可以显示受控应用的实时预览和操作动画。对于必须占用前台的应用，还可以单独开启系统鼠标和键盘访问偏好。

Computer use 支持 macOS 14 或更新版本以及 Windows 11 x64。锁定屏幕或 Windows UAC 提示会暂停操作，部分提权应用和受保护应用无法从普通用户会话控制。启用前请阅读[电脑操作指南](apps/cli/docs/user/guide/computer-use.md)。

## 生成与优化图片

图像创作插件可以把科研简报变成可直接使用的视觉素材。它支持文生图、图片编辑、模型选择、画质、比例和尺寸设置。生成结果会留在会话中，方便检查、修改，并用于后续的报告或演示文稿。

示例请求

- `生成一张透明背景的蛋白质相互作用网络科学插图，风格简洁，适合论文配图。`
- `编辑附件中的显微镜图片，提高对比度，去除空白边框，并保留所有标签。`
- `生成一张蓝紫色宽幅科研演示文稿主视觉，右侧有清晰的标题留白区域。`

## 让证据留在上下文里

会话会把模型请求与后续读取的文件、调用的工具、授权、计算和产物连接起来。Zotero、MinerU、MCP、Python 环境、SSH 资源和科研工作流插件都可以参与同一条对话。

这样既适合探索，也适合交付。分享结果前，你可以检查读取了什么、执行了什么、批准了什么，以及最终生成了哪个文件。

## 为扩展而设计

ZeroWall Science 是基于 DeepSeek Harness 和 Cordis 构建的产品层。桌面内置共享运行时，并加载云账户、图像创作、演示文稿、媒体、环境、MCP、Skills、Python、MinerU、Zotero 等 ZeroWall 插件。

Skills 提供可复用的工作流指令。MCP 连接外部工具和数据源。插件拥有自己的设置和生命周期，因此新能力可以持续加入，不会把核心对话变成写死的功能清单。

## 几分钟开始使用

### 下载桌面应用

从 [GitHub Releases](https://github.com/ccfwwm/zerowallscience/releases) 选择适合操作系统和架构的安装包。启动 ZeroWall Science，登录或配置模型提供方，然后新建会话。

### 描述你想要的结果

第一次请求最好直接说明目标，以及智能体可以使用的材料。

- `阅读项目中的论文，比较它们使用的方法，并生成一页带证据表格的总结。`
- `打开我的截图软件，截取当前分析窗口，检查图片，并标出需要提高清晰度的图例区域。`
- `根据附件 CSV 制作一张适合论文的图表，并把可编辑源文件和 PNG 导出文件保存到项目目录。`

### 在关键位置保留控制权

在控制桌面应用前先批准应用。根据数据和代码选择本地或远程执行环境。将模型输出用于论文、报告或决策前，请回到原始来源、方法和数据进行复核。

<a id="run"></a> <a id="run-from-source"></a>

## 面向贡献者

本仓库包含 Electron 桌面壳、内置 DSH 运行时、ZeroWall 插件集成，以及产品构建和发布流程。

使用 Node.js 24.22.3 或更新的 24.x 版本，或 Node.js 26.13.1 或更新版本，并使用 `package.json` 声明的 pnpm 版本。

```sh
git clone https://github.com/ccfwwm/zerowallscience.git
cd zerowallscience
pnpm install
pnpm run build:artifacts
pnpm run build:check
pnpm run start:desktop
```

请从 [ZeroWall 开发指南](docs/developer/zerowall/README.zh.md)、[架构](docs/architecture.zh.md)、[桌面参考](apps/desktop/README.zh.md)和[开发说明](docs/development.zh.md)开始。当前代码库目标是 Desktop 9.2.9 和 DSH 0.3.0-rc.4。

## 仓库结构

| 目录 | 重点内容 |
| --- | --- |
| `apps/desktop` | Electron 桌面壳、原生桌面集成、打包和更新。 |
| `apps/cli` | DSH 命令运行时和用户指南。 |
| `distribution/plugins` | ZeroWall 功能插件及其发布打包。 |
| `packages` | DSH 共享能力、客户端、Host、工具和运行时服务。 |
| `docs` | 架构、开发、用户指南和参考资料。 |
| `native` | 桌面与电脑操作提供方使用的原生辅助程序。 |

## 信任、隐私与责任

桌面控制始终依赖明确的应用授权和操作系统权限。处理不可信代码或远程资源时，请选择与数据风险相匹配的执行环境。

Windows 桌面通过操作系统支持的安全存储保存记住的 ZeroWall 凭据。更换电脑前请备份应用数据、外部项目和远程数据，因为会话记录不包含所有外部产物。

模型输出和计算结果需要结合原始文献、方法与数据核查。ZeroWall Science 帮助你从意图走向证据，最终科研判断仍由研究者负责。

## 许可证与署名

保留的 DSH 核心使用 [MIT](LICENSE)。ZeroWall 插件保留各自许可证，其中包含 AGPL-3.0-only 包。重新分发前请检查每个包的许可证，并阅读内置依赖适用的[第三方许可说明](THIRD_PARTY_NOTICES.md)。源代码和关于页面保留上游署名。
