---
name: presentation-maker
description: 生成/编辑/逆向/导出 PPT 与演示文稿。工具优先：用插件注册的十一个 ppt_* 工具完成创建/编辑/撤销/重做/渲染/质检/导出，以及把既有 .pptx 逆向成 PPTD 工程或外科手术式轻改（引擎 @office-kit/pptx，本地纯 TS 构建最终 pptx）；Python 脚本（pptd_to_pptx.py 等）是逃生舱，只在库拒收的破损文件上启用。内置学术/咨询/金融/促销/工作等设计系统。当用户要求 PPT、PowerPoint、PPTX、幻灯片、演示文稿、答辩/汇报/讲义、信息图、海报，或要求套用设计风格、转换 .pptd/.pptx 时使用。
---

# presentation-maker：PPT 生成与本地导出

用 PPTD（YAML 中间格式，单页自包含）写 deck，**工具层直接产出最终 .pptx**。

默认先生成不可编辑的整页图片 PPTX，再通过 OCR 重建为可编辑 PPTX：第一阶段使用 `output_mode: image`，完成整页生图、逐页查看与返修后导出图片版；第二阶段在独立工程中用 `presentation_reconstruct_pages` 转换同一图片版，先确认代表页再转换其余页。保留并交付图片版和可编辑版两个文件，不能覆盖图片原稿，也不能把整页背景图叠加少量文字称为已完成 OCR 重建。用户明确只要图片版、原生可编辑新稿或编辑现有工程时遵循其要求。

项目图片、文献图和数据图必须原样嵌入 `media/`，不能让生图模型重新绘制事实素材。整页图片型也应先生成背景与留白区域，再将原图无损合成到预留区域；提示词逐字保存，并明确“在指定区域原样插入所附图片，不改动图中文字、数据、比例和内容”。保存原始 prompt、来源路径、文献页码/图号、模型参数和 SHA-256 到素材账本、页面 notes 与交付说明。

生图协议优先采用账户目录中可识别的分组类型：OpenAI 走 Images，Gemini 走 `generateContent`。分组类型未识别时，模型 ID 以 `gpt` 开头走 OpenAI，以 `gemini` 开头走 Gemini（不区分大小写），其他默认 OpenAI；分组名称不决定协议。当前任务明确像素尺寸如 `3840x2160` 时，OpenAI 必须传 `size: "3840x2160"`，不改为 auto 或 Gemini 档位；明确任务参数优先，其余实时读取环境默认值。具体模型是否具备图片、参考图、比例或分辨率能力，只采用上游能力目录声明；请求规格与实际 PNG 不符时如实报告。

## 工具优先

使用当前配置的图像模型，生图遵循 `image-generation` 的参数确认、有限自动修复与耗时报告：先只读查询 image_generation_options，缺少画幅时推荐常用规格让用户选择；生成前列出模型/分组/协议/尺寸/比例/质量/张数/并发。已确认页面规格不重复询问。参数错误先依据能力目录修正，保留用户明确规格，完成后展示真实耗时。

先加载本技能。需要工具时用 `tool_search` 搜索其精确名称，取得参数定义后调用；只发现当前阶段所需工具，不要一次加载全部 PPT 工具。做 PPT 一律先走工具，不要手写脚本调库。十一个工具（全部 raw JSON-Schema 注册，参数里有 `dir` 的都是工程目录，相对会话 cwd）：

| 工具 | 干什么 | 关键返回 |
|---|---|---|
| `ppt_create` | 新建工程 | `{ok, manifest:{revision:0,...}}` |
| `ppt_themes` | 列设计系统/主题 | `{ok, themes:[...]}` |
| `ppt_edit` | 原子编辑（ops 数组批量） | `{ok, revision, appliedOps, warnings}` |
| `ppt_undo` / `ppt_redo` | 撤销/重做（游标移动，append-only 快照） | `{ok, revision}` |
| `ppt_render` | 渲染每页 PNG 预览（libreoffice-kit 光栅化最终 pptx） | `{ok, images:[{page,path}]}` |
| `ppt_check` | 质检（规则层默认跑；`ai:true` 追加 AI 视觉质检） | `{ok, pass, issues:[...]}` |
| `ppt_export` | 立即导出 .pptx（质量记录为提示，不等待检查或审阅） | `{ok, path, revision, check}` |
| `ppt_import` | 把既有 .pptx 逆向成 PPTD 工程（`mode:'full'`；`surgical` 只回提示不建工程） | `{ok, dir, report}` |
| `ppt_patch` | 对 .pptx 外科手术式轻改（改字/换图/调页序），库不建模的部件原样保留 | `{ok, path, lostParts}` |
| `ppt_open` | 用右侧栏工作台打开一个工程（只登记打开请求，不改工程） | `{ok}` |

**质检分两层**：规则层（文字溢出/出界/重叠/对比度/结构/缺字体）记录质量问题，blocker 为严重提示，不阻断导出；AI 层（`ppt_check` 传 `ai: true`）只出建议不阻断——把最终渲染页 PNG 送当前路由的多模态模型看配色/层级/平衡。路由不支持图像输入时，AI 层降级为返回 PNG 路径清单 + 版式指标摘要，由你（主模型）自行 `read_image` 复核。

## 交付产物（默认必须齐备）

1. **图片版 PPTX**：先导出，例如 `presentation-image.pptx`，保留不可编辑的整页视觉原稿。
2. **可编辑 PPTX 和独立 PPTD 工程**：OCR 重建后导出，例如 `presentation-editable.pptx`；工程含 `deck.pptd`、`pages/`、`media/`、`manifest.json` 和 `.history/`。说明仍保留为图片的复杂区域。

## 工作流

### 一、需求确认（先问清，别猜）

| 维度 | 取值 |
|---|---|
| 目的 | 新建 / 编辑现有 PPT / 从图片·PDF·大纲复刻 |
| 设计方向 | 自定 / 指定设计系统 / 套模板 / 风格迁移 |
| 输入 | 仅主题 / 完整文档 / 逐页大纲 |
| 页数 | 用户指定优先；只给文档时先给页数估算并确认 |

- 先读完用户上传的全部文件与 URL。PPTD 的格式约束读本技能目录下的 `../../docs/pptd-spec.md`（随插件安装）；上游继承字段的细则读 `reference/pptd.md`。
- 内容不足以撑满演示时，先用检索补充材料（除非用户明确说不扩展）。
- 需求冲突或无法判定时**先问用户**：调用 `ask_user_question` 把冲突项摆成选项（推荐项放首位并加 `(Recommended)`），一次一问；不要自行脑补。

### 二、用工具建工程

1. `ppt_themes` 看有哪些设计系统（学术/咨询/金融/促销/工作），用户指定了就用指定族，没指定就按场景挑一个；自定风格不要硬套预设。
2. 先分析主题、文献和参考图，用同一代表性页面生成四种样式候选，等待用户选择或调整。选定后写 `presentation-spec.json`（每页 `text` 为逐字正文）、`visual-assets.json`、`presentation-prompts.md` 和来源清单，再调用 `presentation_prepare(mode: new)` 绑定目录。新稿默认 `output_mode: image`。工程不存在时 `presentation_prepare` 自动 `ppt_create` 并打开演示台；样式选定、逐页提示词保存后，正式生成前调用 `presentation_confirm_plan`。
3. 用 `presentation_generate_fast` 生成整页图片稿并导出不可编辑 PPTX。通过 `presentation_status` 等待各页完成，实际打开 PNG 逐页查看，必要时局部返修并重新导出。先向用户展示图片版及其文件链接，再进入 OCR 阶段。
4. 为 OCR 新建独立工程，例如 `presentation_prepare(mode: new, output_mode: image, dir: presentation-editable)`，复用同一 spec 和素材账本。不要在图片原稿工程中转换。调用 `presentation_reconstruct_pages(pages: [1], source_pptx: presentation-image.pptx, representative_pages: [1])`；它从已导出的图片版读取整页并写入新工程，不重复生图。用 `presentation_reconstruction_status` 等待代表页完成，展示实际渲染、字体替代及仍为图片的区域。收到用户对代表页的确认后调用 `presentation_confirm_reconstruction`，再用同一 `source_pptx` 转换其余页；完成后检查、渲染并导出 `presentation-editable.pptx`。
5. 用户明确要求直接原生可编辑时才选择 `output_mode: editable`：用 `presentation_generate_templates` 生成代表页，保存原生对象计划并用 `presentation_resume_pages` 构建、渲染；用户确认后调用 `presentation_confirm_editable_samples`，再处理其余页。
6. 已有原生工程的普通编辑继续 `ppt_import` / `ppt_open` / `ppt_edit`；仅使用底层原生工具新建时用 `ppt_create`。`ppt_edit` 一次提交多项 ops，携带最新 `baseRevision`，409 后重读。改错用 `ppt_undo` / `ppt_redo`。

最小 `presentation-spec.json`：

```json
{"width":960,"height":540,"fonts":{},"palette":{},"slides":[{"text":["逐字标题","逐字正文"]}]}
```

空 `visual-assets.json` 为 `{"schemaVersion":2,"assets":[]}`。调用 `presentation_prepare` 的参数：

```json
{"spec_path":"presentation-spec.json","manifest_path":"visual-assets.json","dir":"presentation-image","mode":"new","output_mode":"image"}
```

省略 `assetIds` 时自动按目标页匹配已登记素材；显式提供该字段时须随新素材登记追加 ID，不能保留空数组漏掉事实图。已有工程需要受管生图或模板转换时，用 `mode: edit` 绑定。

创建与首次编辑会自动打开右侧演示台，需要重新展开时调用 `ppt_open`。每页独立处理，PPTD 写入短事务串行。`presentation_generate_templates` 立即返回任务 ID，默认并发 10（范围 1–10），后台逐页生成、写入、检查和渲染。用 `presentation_status` 查看逐页结果。单页或多页修改用 `presentation_repair_templates` 选择对应图片，只处理选定页；构建保存独立修订，未变化页复用。图片稿高还原时用 `presentation_reconstruct_pages` 先重建代表页，展示文字、字体和复杂科研图的可编辑边界后调用 `presentation_confirm_reconstruction`，再并发处理全稿。用 `presentation_write_component_manifest` 记录组件 bbox、sourceRegion、zIndex、OCR 置信度和 fallback，再保存原生对象计划；复杂区域保留为独立图片。重启后中断页仅由用户明确选择后 `presentation_resume_pages` 手动恢复，不自动重复计费请求。

**整页生图逐页查看与修复**：`spec.slides[].text` 保存逐字文本。生成完成后必须实际打开返回 PNG、全分辨率检查乱码、错漏字、图中文字、布局与事实准确性；无法直接显示时按返回绝对路径查看。用 `presentation_review_templates` 记录当前图片 SHA、实际看到的逐字 `text_transcription` 和三项检查，转录与 spec 不符必须判失败。失败图使用 `presentation_repair_templates` 调用原图 `edit_image` 局部返修，只重做受影响页，保留原始及返修 prompt、父图 SHA、模型与质量参数；新图需重新打开复核。审阅记录保持真实，但未审、失败或过期审阅仅作质量提示，不拦截构建、转换和导出。全局 `stylePrompt`、`styleReferenceAssetIds` 分别继承，逐页同名字段覆盖；有参考图走 `edit_image`，纯风格图不自动嵌入页面。

图片型事实图必须在 `spec.slides[].assetPlacements` 提供 `{assetId,bounds:[x,y,width,height]}`，在明确留白区以原文件字节图片对象覆盖，保持比例。缺位置阻断，不能把未引用的 media 复制称为嵌入；可编辑计划也必须实际引用原图。原生对象计划与实际渲染 QA 各自保留记录；审核只提供质量建议。

### 三、生成内容的纪律

- **新建**：按场景读 `reference/slides_categories.md` 对应场景的规范；指定设计系统时只读该主题（`reference/design_system/<族>/<子风格>/design.md`），**严禁混搭**。
- **复刻**（图片/PDF → PPTD）：尽量 1:1。看不清的位置用网格线、放大观察；照片/头像这类无法用图形近似的，存 `media/` 后作为图片元素插入。
- **编辑现有 PPT**：既有 .pptx 走 `ppt_import`（全量逆向成 PPTD 工程，改完再 `ppt_export`）或 `ppt_patch`（只改字/换图/调页序，不逆向你没动的东西）；已在 PPTD 工程里的直接 `ppt_edit`。
- **版式纪律**：多页 deck 避免版式雷同——同一套「三张等宽卡片」不要页页复用，按内容换用非对称两栏、Zig-Zag 交错、整幅图配文字条、时间轴等；层级用字重与色彩对比控制，不靠超大字号撑场面。
- **语体纪律**：少用抽象套话与 AI 腔（"闭环/赋能/解构/主战场/看似…实则…/不是 A 而是 B"），以事实和证据说话。

**配图纪律**

1. 优先级：用户材料 → 官方/权威来源 → 检索到的相关图 → 生成图。
2. 涉及产品、人物、地点、事件、界面、实验对象时优先用真实图片。
3. 每页备好图即可按比例排版；存 `media/`，**严禁拉伸变形**。
4. 不放与页面结论无关的凑数图。

### 四、校验（导出前必做）

1. **规则质检**：`ppt_check`（默认全页）。blocker（文字溢出/出界/结构坏）必须修；warning（重叠/对比度/缺字体）逐条过目。
2. **视觉 QA**：`ppt_render` 出每页 PNG（最终 pptx 光栅化，所见即所得），逐页核对：图片清晰不变形、文字未压住关键画面、元素未越界、文字与背景对比足够、对齐/间距/字号层级统一。可疑页 `read_image` 全分辨率确认后再改，改完重跑直到全部通过。
3. **AI 深检（按需）**：`ppt_check` 传 `ai: true`。路由不支持图像时会降级成 PNG 路径清单 + 版式摘要，由你自行 `read_image` 完成视觉复核。

已绑定内容计划时，`presentation_check_pages` 只重做缺失或变化页。查看 PNG 后用 `presentation_record_reviews` 保存具体观察和接受的 warning 哈希；`presentation_status.requirements` 只作质量建议，不是导出条件；修改只检查/渲染目标页，不反复重跑未变化页。

### 五、导出与交付

`ppt_export` 立即导出当前工程，沿用已有 QA，不等待生图、检查或审阅；blocker 和过期来源记录作为提示进入回执。顶部导出包含当前画布和本地草稿，在保存或冲突时仍可用，临时快照不改写工程。版本历史选中哪版就导出哪版；真实序列化或素材读取失败才阻止导出。普通工程工具导出在 `manifest.exportReport` 落账，画布导出在 `.pptx.export.json` 保存修订、快照哈希及质量问题。

### 字体嵌入（本地 TS 链路原生，默认开启）

导出时自动把 deck 实际用到的字体嵌入 .pptx（`ppt/fonts/*.fntdata` + `embeddedFontLst`，EOT 封装），目标机未装字体也能正确渲染。

- **三档模式**（`deck.pptd` 的 `export.fontEmbed`）：`subset`（默认，只嵌用到的字符，体积小；他人在 PowerPoint 里新增未覆盖字符会豆腐块，与 PowerPoint 官方默认一致）、`full`（整字体嵌入，可自由编辑，体积大）、`off`（不嵌入）。
- **许可闸**：逐字体读 OS/2.fsType——Restricted / BitmapOnly 跳过并在摘要给出警告；Preview & Print 嵌入但目标机只读；No Subset 强制整字体。`ppt_check` 会提前列出每款字体的许可判定与缺失替代建议，不动导出也可见。
- **授权口径**：嵌入即随文件再分发，字体授权责任在用户侧；内置设计系统推荐的免费商用字体（MiSans / 思源系 / 阿里妈妈系 / 站酷 / LXGW 等）一般可嵌，一律以运行时实测 fsType 为准。
- **淡入淡出**：`export.transition`（默认 `fade`）页面级转场、`export.animations`（默认 `auto`）按 `.page` 的 `animations` 字段写入元素入场动画，均与原桌面轨道产物语义一致。

- **交付清单**：给出绝对路径的可点击链接——工程目录、`.pptd`、`pages/`、`media/`、`.pptx`；结尾补一句后续操作提示。
- **手动微调**：直接改 `.page` / `.pptd` 文件，然后 `ppt_render` 复核 + `ppt_export` 重出（工具层会发现磁盘内容与账本不一致并给 warning）。

### 六、Python 逃生舱（默认不启用）

`scripts/` 下的 Python 脚本（`pptd_to_pptx.py` / `pptd_to_png.py` / `check_fonts.py`）是**逃生舱**：只在引擎库拒收的破损文件、或工具层明确覆盖不了的边角场景启用。常规创建/编辑/导出**不要走这条路**（本地轨道对表格/图表/动画的支持是真子集，会打 `dropped` 降级清单）。

## 动画与备注

默认**不加**（阅读/自学/打印/发送类 deck 不需要）。用户明确要求或确属现场演示时才加，每页 1~3 组，优先 fade/fly/zoom；溯源 notes 始终保留。动画词表 95 个、转场 42 个的完整清单见 `../../docs/pptd-spec.md` 附录 A/B。
