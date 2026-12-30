---
kind: upgrade-guide
description: ZeroWall 桌面版停用演示文稿和多媒体制作插件，并停止自动恢复这两款插件的任务。
---

# 停用演示文稿和多媒体制作插件

[English](guide.md) | 中文

## 变更

桌面版不再提供 `@zerowall/dsh-pptcreate` 和 `@zerowall/dsh-videocreate`。相关创作工具、技能、AI 云平台的 `zerowallMediaJobs` 服务和任务自动恢复功能均已移除。桌面版会保留本地工程、已下载的文件和任务记录。升级后无法继续处理草稿或取回待下载的结果。生图、改图和 Office 预览仍可使用。

右侧栏「开始」页仍提供「词元PPT」和「词元创意坊」。两者使用云账户打开网页项目，均不依赖这两个旧插件。

## 迁移

1. 升级前，用当前版本把未完成的演示文稿导出为 PPTX，下载需要的云端结果。请保留工程目录和本地文件。
2. 启动桌面版。应用会从配置目录的 `package.json` 中移除退役插件及其旧包名，并停用 `cordis.patch.yml` 中对应的条目。同一批更新中的其他插件版本仍可使用。
3. 从自定义工作流中移除对 `presentation_*`、`ppt_*` 和 `media_job` 的调用。独立生图和改图可使用 `generate_image` 和 `edit_image`。
4. 确认插件列表中已没有这两款插件，并检查能否打开导出的 PPTX 和已保存的图片。
