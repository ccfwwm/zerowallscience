---
kind: upgrade-guide
description: ZeroWall Desktop retires the presentation and multimedia creation plugins and stops resuming their tasks.
---

# Retire presentation and multimedia creation plugins

English | [中文](guide.zh.md)

## Change

Desktop no longer ships `@zerowall/dsh-pptcreate` or `@zerowall/dsh-videocreate`. The creation tools and skills, AI Cloud's `zerowallMediaJobs` service and automatic task recovery are gone. Desktop keeps local projects, downloaded files and task records. It cannot resume a draft or retrieve a pending result for you. Image generation, image editing and Office previews remain available.

Ciyuan PPT and Ciyuan Creative Studio remain available on the right sidebar’s Start page. They open web projects through your cloud account independently of these two plugins.

## Migration

1. Before upgrading, export unfinished presentations to PPTX and download any cloud results you need using your current app. Keep the project directories and local files.
2. Start Desktop. It removes the retired packages and their old names from the profile's `package.json` and disables their entries in `cordis.patch.yml`. Other plugin versions in the same update remain available.
3. Remove calls to `presentation_*`, `ppt_*` and `media_job` from custom workflows. Use `generate_image` and `edit_image` for standalone images.
4. Confirm that Plugins no longer lists the retired packages and that you can open an exported PPTX and your saved images.
