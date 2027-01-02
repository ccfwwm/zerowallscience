# @zerowall/dsh-imagecreate

[English](README.md) | 中文

## 摘要

提供 `image-generation` 生图技能（兼容旧名 `gpt-image-generator`）、generate_image、edit_image 和结果展示。图片模型、质量、比例与尺寸由生图插件配置管理；缺少必要尺寸时在提交生成前报告错误。

## 使用

生图设置使用当前 AI 云账户，与云平台共用目录刷新。模型区显示当前分组、模型、协议和未保存状态。在**输出设置**中选择分辨率、比例和支持的质量参数。选择**云账户**可检查登录或重试失败分组。待验证的选项仍可查看，验证前无法保存。刷新目录会保留尚未保存的图片参数。切换账号或退出登录会阻止尚未提交的请求。已提交的请求如果结果不明，请先检查平台生成记录再重试。

ZeroWall Desktop 根据安装清单选择此包。在插件页检查状态和插件提供的配置。ZeroWall Science 9.2 使用 DSH 0.4.1-alpha.1 和 Node.js 24.22.3。更新时保留已有配置与数据。

桌面安装包将内置 Skill 资源保留在 ASAR 外，并在打包前校验必要文件。Skill 从已安装的插件目录加载，不向用户文件夹复制说明。

在“生图配置”或本插件详情中选择模型、分组、质量与协议参数。生图和改图共用 `zerowallImageSettings`。设置原子写入 `DSH_HOME/zerowall/imagecreate/settings.json`，`home` 可覆盖 DSH 主目录。首次加载备份旧环境及媒体图片设置，已有选择标记为用户设置。组合配置声明 `preferredGroupName` 和 `preferredModelId`，仅从真实、可用且唯一匹配的路由初始化默认模型。手动保存后，登录、同步和重启均保留模型及参数；路由缺失或不唯一时提示选择，不替换为其他模型。

## 开发

在仓库根目录运行 `pnpm run zerowall:build` 编译插件。GitHub Actions 的 ZeroWall Science desktop 工作流负责打包并在独立目录中验证安装。

再发行时保留包内 LICENSE 及第三方声明。
