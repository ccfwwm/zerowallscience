---
name: zerowall-faerskit
description: 对 FAERS 药物不良事件报告执行远程信号筛查，并在下载后完成跨分析比较、校验、图表和文档交付。
revision: v9
---

## ZeroWall runtime

Use only the tools exposed by the active DSH session. Load skills with the `skill` tool. Local Python dependencies are managed through `python_environment`; the executable and dependency paths come from the Host runtime service. Resource scripts read `ZEROWALL_PYTHON_EXECUTABLE`, `ZEROWALL_PYTHON_SITE_PACKAGES` and `ZEROWALL_PYTHON_ENV_ROOT` when they need explicit runtime paths. Never reconstruct an installation path or alter system Python. Remote workflows use the live `research_workflow` and `r_files` schemas; missing remote capabilities remain unavailable. Loading instructions does not execute code, install dependencies, enable external models or activate upstream CLI hooks.

# FAERS 分析与本地交付

使用 Host `research_workflow`，工作流 ID 为 `r.faerskit`，并按实时 `describe` 的 schema 执行。提示组装前，Host 会自动连接已启用 MCP 并动态发现工具；完整传入所有可用服务的实时 schema，不设工具数量上限；可用 `mcp_search` 按能力检索和刷新。无需预先调用 `mcp_connect`，也不要要求用户管理连接。若 zerowallrmcp 未公布通用 `r_runtime`，Host 会使用版本化操作契约完成目录/说明发现，并将 FAERS 查询和作业直接路由到实时 `r_faerskit` / `r_jobs` 工具；仍以工具在线状态和返回结果判断可用性。Host 自动创建或绑定当前对话所需的远端项目，遇到明确的项目不存在错误会修复绑定并重试一次。不要直接调用原始 `mcp__zerowallrmcp__*` 工具，也不要调用 FigureYa 的旧 catalog 工具；文件下载统一使用 Host `r_files`，由 Host 自动处理远端工具版本差异。不要要求用户创建项目或提供项目 ID。若自动连接或修复后仍失败，再报告实际服务错误，不静默切换数据源。FAERS 是去标识自发报告的群体信号筛查，不用于个体诊断或治疗建议。

远程作业和文件由 Host 自动绑定到当前对话的 R 项目；不要让用户查找或填写项目 ID。

## 分析与敏感性作业

1. 用 `r.faerskit.status` 检查连接、表结构、报告期、快照来源、导入时间和 MedDRA 版本；若字段为 `unknown`，在结果中明确保留未知。用 `lookup` 核对 PT。药物分析即使标准名命中，也先按下节完成范围解析，不能把单名或少量品牌当作完整成分范围。
2. 阅读 `r.faerskit.analyze` 的实时输入 schema，按问题选择规范工作流、队列、计数单位和筛选条件。提交前读取预检中的名称解析、候选数、角色计数、期覆盖和警告。零匹配、低计数或覆盖不足要如实保留，不把警告改写成肯定结果。
3. 用户明确要求进行 FAERS 分析即视为授权提交分析、绘图、报告和综合作业。直接用 `action=run` 执行，不再询问确认；Host 会为这些 FAERS 操作自动补入后端所需的 `confirm=true`。每个分析提供稳定且唯一的 `request_id`。在药物和目标 PT 均明确的情况下，优先让主分析和互补敏感性分析围绕同一问题设计；例如在支持的工作流中单独改变 `PS`/`PS+SS`、`case`/`pair` 或报告期。每个敏感性作业只改变一个主要维度，避免机械运行全部工作流，也不推断用户未提供的比较药。
4. 中断后先用已有本地 `run_id` 查询 `research_workflow action=status`，再用已有远端 `job_id` 查询 `r.get.job`、日志和 Manifest。作业仍在运行时继续等待；不要因断线或回复中断重复提交。只有用户调整分析条件或原作业确实失败并修正了参数，才用新 `request_id` 重算。

```json
{
  "action": "run",
  "workflow_id": "r.faerskit",
  "parameters": {
    "operation": "r.faerskit.analyze",
    "arguments": {
      "fun": "faers_analyze_drug_target_pt",
      "drug": "Citalopram",
      "name_resolution": {"mode": "reviewed_aliases", "groups": [{"field": "drug", "resolution_id": "scope_00000000000000000000000000000000"}]},
      "ptname": "Torsade de pointes",
      "drugEffect": "PS",
      "year": "2026Q1",
      "unit": "pair",
      "path": "faerskit/citalopram-primary"
    },
    "request_id": "faers-citalopram-torsade-2026q1-primary"
  }
}
```

`year` 可用 `YYYYQn`，例如 `2026Q1`；也可用服务端支持的 FAERS `getdatayear` 编码。保留用户指定的 `case`/`pair` 和 `PS`/`SS`/`C`/`I`。预检警告不会授权更改筛选条件。当前方法版本为 `faerskit-0.7.0-mgps-bcpnn-report-v1`。RRR 是独立的未收缩观察/期望比，不能标为 EBGM。EBGM/EB05 使用 MGPS 双 Gamma GPS 后验，IC/IC025 使用 BCPNN 收缩参数。

## 药名范围解析与审核

以上示例的 `resolution_id` 必须替换为本项目真实 finalize 返回值。`confirm=true`只表示授权运行作业，不代表用户已确认药名候选。

1. 通过 `research_workflow action=run`、`operation=r.faerskit.resolve`、稳定 request_id 调用 `action=discover`，传原始药名、角色和报告期，不传目标 PT。该操作同步返回范围记录，不提交分析任务；Host 自动绑定项目。普通分析按实际角色发现；相互作用、多药暴露需要各药所有角色，联用药和排除药按函数定义的角色处理。
2. 用 `action=page`和 `next_offset`读完全部候选。自动规则只接受完整可解释的剂量/剂型名称；盐型、品牌、厂家、缩写、错拼、多药拼接及成分冲突按返回证据审核。某药标准名精确命中也不能跳过候选。报告共现、模糊相似、泛化删除后缀和目标事件数都不能证明同药。
3. 对 pending 候选，按证据类别给出 AI 推荐、实际名称和成分、拟纳入/排除原因及尚不确定的部分，由用户批量确认清单。`review`提交候选 ID、决定、理由、`confirmation={source:"user",reference:"实际确认消息引用"}`。不得伪造引用、代理自认已确认或把“请分析某药”视为品牌/复方确认。品牌首次确认后可设 expand=true 发现它的剂量/剂型变体；冲突品牌不能借此扩大到其他成分。
4. review 返回新 resolution_id。阅读新修订的全部页，并继续审核新发现候选；当前角色、报告期内不得留下会影响队列的 pending。不能为了达到历史189或201筛选名称，也不能仅为最终选中的少数名称填写理由就声称审核完成。
5. 用 `finalize`冻结范围。仅当 ready、pages_complete、finalized 均为 true，才在每个药物字段的 `name_resolution.groups`引用该范围；分析中药物字段保留原始名称即可，服务端及 worker 执行保存的记录级条件，不要改用展开后名称向量以免丢失冲突限制。范围可缩小报告期，不能扩大角色或时期。数据库或规则变化后用 refresh 重新发现，按新证据确认。
6. 主药、比较药、联用药、排除药均需各自的范围引用。用户明确要求固定名称检索时才用 explicit_exact，说明该结果是固定范围；不能将其称为完整同成分队列。R 向量仍为规范化精确匹配；用户直接使用 R 时可调用 `faers_resolve_drug_names`并保留范围对象。

交付时核对“药名范围与匹配说明”和“药名候选审核明细”。范围说明的报告数仅按解析名称、角色和报告期去重，不等于加入人口学、联用或目标 PT 条件后的正式队列分母。重叠候选的证据计数不能相加。严重结局缺失仍为“未记录有效结局”，不得改称非严重。

## 下载、比较与报告

1. 对所有准备纳入比较的成功分析作业，使用 Host `r_files action=download_job_manifest` 完整下载到工作区默认目录 `downloads/faerskit/<job_id>/`。确认 `result.local_delivery.status=complete` 且已校验文件数等于 Manifest 文件数。遇到 `partial` 时，对原 job 和同一本地目录重试续传；不要重跑分析。
2. 将这些**分析作业**的远端 `job_id` 提交给 `r.faerskit.synthesize`，同一远端 R 项目内可选 1 至 20 个。无需询问或传入确认字段。一个来源也要合成，以便生成统一的质量核查和报告；不能把 report、plot 或 synthesis 作业 ID 当作来源。
3. 合成作业从成功分析的受保护 RDS 快照读取统计，不重新查 ClickHouse。它会逐对识别 workflow、分析参数、`case`/`pair`、角色、报告期、人群筛选的差异；只对预先声明且口径兼容的配对做信号一致性比较。不同计数单位、不同核心队列或多个同时变化维度标记为不可直接比较，不合并、不做平均。根据实际输入给出方法信号一致性、低计数和零命中检查、可用的角色/人群/时间敏感性、队列流程图及 ROR/PRR 对照；缺少数据的维度不补造。
4. 等待 synthesis 作业完成并完整下载它的 Manifest 到 `downloads/faerskit/<synthesis_job_id>/`。同样核对完整性；不把远端临时报告当最终交付。
5. 阅读 `synthesis.json`、`sources.csv`、`compatibility.csv`、`signal_agreement.csv`、`methods.csv`、`cross_analysis.csv`、`data_quality.csv` 和图表 CSV，先对照检查来源、分母、兼容状态、缺失/零命中与稀疏计数，再撰写中文 `interpretation.json`。说明研究问题、队列和计数口径、主要跨分析结果、敏感性方向、限制与科学审查状态；每条发现都必须带可在实际 CSV 中定位的行条件、列名和实际值。不得只复述远端报告文字，也不得补算不存在的指标。

```json
{
  "format": "faerskit-narrative/1",
  "research_question": "本次分析要回答的问题",
  "executive_summary": "依据已核验聚合结果撰写的综合判断，并说明尚未独立科学审查",
  "findings": [
    {
      "title": "来源记录概况",
      "text": "仅陈述所引用行和列支持的结果，不把信号解释为发生率或因果作用。",
      "evidence": [
        {
          "table": "sources",
          "where": {"source_job_id": "实际 job ID"},
          "column": "signal_rows",
          "value": "实际单元格值"
        }
      ]
    }
  ],
  "limitations": ["仅写入真实适用的限制、缺失或不可比情形"]
}
```

6. 使用工作区 `python` 工具运行下载包内的 `faerskit_postprocess.py`，并传入该 JSON，例如 `--narrative-json downloads/faerskit/<synthesis_job_id>/interpretation.json`，同时传 `--bundle-dir downloads/faerskit/<synthesis_job_id>` 和 `--download-root downloads/faerskit`。脚本会重验合成包与每个源作业的 SHA-256 Manifest、RDS 哈希、参数与预检 JSON、比较表计数、Excel/CSV 值、报告链接和 PNG/SVG/图表 CSV，再把逐条证据核验结果、中文解释及来源队列/配对摘要放在报告前部，生成 DOCX、PDF、本地校验报告和最终交付 Manifest。DOCX/PDF 依赖本机 Pandoc、LibreOffice；运行时缺失或失败必须报告，不能标为已交付。
7. 只从 `deliverables/` 汇总交付。检查 `local_validation.json` 的全部检查状态和 `deliverables-manifest.json`；任一失败时先修复或重试下载/本地处理，不要把不完整产物说成最终报告。交付 Markdown、HTML、Excel、DOCX、PDF、PNG/SVG/图表 CSV、逐项校验和来源 job/哈希清单。报告正文采用带行证据的中文解释和限量摘要，完整分析表保留在 Excel/CSV。来源 RDS 和原始下载包留在各自作业目录，不复制到交付包、不上传回远端。

若本地 Python、Pandoc 或 LibreOffice 不可用，保留已下载结果并明确报告未完成的校验或格式；不得退化成只下载后放置文件。不得在对话中展开病例级数据、原始记录、Base64 或凭据。

## 分析边界

- `r.faerskit` 只开放 ClickHouse 上的 14 个规范工作流。`faers_signal`/`faers_describe` 等 DuckDB 专用函数不能直接当作远端分析动作；`action=describe` 用于查询当前接口定义。
- 原始预检、报告参数、覆盖、队列分母、RDS 和所有产物哈希应能追溯到来源 job。校验通过只证明文件与结构一致，不代表临床或科学结论已经验证。
- 比例失衡受报告偏倚、混杂、缺失、重复报告处理、暴露角色与多重比较影响；信号不是发生率、相对风险或因果证据。
- 不把数据库凭据写入参数、提示词、脚本输出或报告。数据库导入、安装和切换服务不属于普通分析流程。

按问题读取[分析场景](references/scenarios.md)和[数据约定](references/data-formats.md)。结构化调用示例见 [examples.json](references/examples.json)；完整输入与作业生命周期见[生成操作目录](references/operations.md)，实时 `describe` 优先。
