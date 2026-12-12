---
name: zerowall-cellgemma
description: 通过 ZeroWall MCP 提交 CellGemma 细胞扰动预测，恢复 HepG2 CRISPRi 批次，逐项下载结果和服务端图表。
---

# CellGemma 细胞扰动预测

先确认用户要的是模型预测还是实测数据。CellGemma 的 HepG2 基因扰动模式是 CRISPRi 敲降预测。实测 CRISPRi 或 CRISPR-KO 请求使用相应实验数据和实测读出。

通过 `mcp_connect` 连接 `zerowallrmcp`，使用连接结果里的 `r_runtime` 工具。所有 CellGemma 操作使用同一工具，参数形如 `{"action":"cellgemma","arguments":{"operation":"cellgemma.status","parameters":{}}}`。用 `action="workflow_describe"` 和 `arguments={"workflow_id":"cellgemma","operation":"完整操作 ID"}` 查询字段。若出现 `unknown tool`，刷新一次连接并使用返回的工具名。若网关尚未支持 `action="cellgemma"`，仅在连接结果列出时使用对应的 `cellgemma_runtime` 或 `cellgemma_jobs`。

## 单次预测

1. 用 `cellgemma.prediction.validate` 预检，并提交其返回的 `prediction`。`cellgemma.datasets` 查询覆盖，`cellgemma.references` 通过 `dataset`、`cell_line`、`condition` 和 `next_offset` 查找参考。提供外部对照时使用同体系已处理的 `control_expression` 和 `control_assay`。保留指定的参考、seed 和 token 上限。
2. 用 `cellgemma.session.open` 和 `confirm:true` 启动，`cellgemma.status` 等到 `current.phase="ready"` 后领取私有 `session_handle`。用 `cellgemma.job.submit` 提交同一个 `prediction` 与唯一 `request_id`。同一请求重试时保留 `request_id`。`cellgemma.job.status` 可传 `wait_seconds=10`，`cellgemma.job.events` 通过 `next_cursor` 续读。用原 `session_handle` 和 `job_id` 恢复已提交任务。
3. 每个任务一到 `complete`，立即调用 `cellgemma.job.save`，随后下载。用当前对话的项目，可通过 `research_workflow` 执行 `r.files` 下的 `r.ensure.project` 查询。保存时用 `submitted_prediction` 记录实际输入。用户只要原始结果时，到此即可。
4. 需要分析时，向 `cellgemma.job.plot` 传 `project_id`、已保存的 `remote_path`、靶点 `target` 和 `confirm:true`。已有项目 JSON 可以直接绘图。只有本地 JSON 时，用 Host 上传到当前项目后调用同一服务端操作。按返回的文件名下载，例如 `HNF4A-stage-2.csv`、`HNF4A-summary.json` 和 `HNF4A-lfc-ranking.png`。

## HepG2 批次预测

1. 先确定 `reference_id`、`markers`、目标范围、seed 和 token 上限。使用 `cellgemma.job.batch.plan` 核对可用靶点、标志基因和 GPU 工位，无需启动实例。省略 `targets` 使用当前知识图谱接收的全部靶点。每个靶点独立预测。
2. 用 `cellgemma.job.batch.start` 启动，保留 `project_id`、`batch_id`、`request_id`。`cellgemma.job.batch.status` 从 `after=0` 开始，逐页下载已归档的每个 `results[].remote_path`。下载校验成功后才持久记录 `next_cursor`，网络失败沿用原游标重试。继续跟踪时从已验证的游标恢复。批次终态后继续取完剩余页，再下载最终表和图。长任务可以在之后通过同一项目和批次 ID 接着领取。
3. 并行使用 `worker_slot` 和 `worker_count` 一次提交整批，按 `batch.plan` 返回的工位数选择范围。每个工位是一台独立 GPU 容器。`queue_window` 是每个工位的在途任务数。正式筛选默认 `engine="reference"`，保留原 BF16 采样。用户明确接受单卡批处理输出差异时可用 `engine="batched"`，由 Worker 按显存和 token 预算控制合批大小。
4. `cellgemma.job.batch.pause` 停止补充队列，继续归档在途任务。`cellgemma.job.batch.resume` 恢复同一批次，容器替换后只重排未归档靶点。`cellgemma.job.batch.retry` 用新的 `request_id` 创建关联批次，传 `states` 和可选 `targets` 只重试失败或截断靶点。可选新的 `worker_slot` 与 `worker_count`，保留原批的记录和结果。

`finish_reason="length"` 表示本次用完了输出预算。优先保留原输入和参考。截断重试用提升后的 `max_new_tokens`，不能超过工位挂载镜像的输出上限和 `16384 - input_tokens` 中较小的一个。用 `batch.status` 中的 `timing` 与错误信息核对上限。默认把截断结果排在完整结果之外，保留原始文件和两次参数。

## 工作区下载

用 `r_download_workspace` 下载单个项目文件。最小参数为 `{"source":"project","project_id":"已绑定的项目 ID","remote_path":"服务端返回的文件路径"}`。省略 `local_path` 默认保存到当前工作区的 `downloads/<文件名>`。批次使用 `downloads/<批次 ID>/raw/<基因>.json`，图表使用对应任务名或批次 ID 的子目录，避免同名文件冲突。

`local_path` 只接受相对当前工作区的文件路径。例如工作区为 `C:/research/study`，用户指定 `C:/research/study/cellgemma/raw/HNF4A.json` 时，传 `cellgemma/raw/HNF4A.json`。目标在工作区外时，先下载到工作区并返回实际位置。若收到 `local_path must be a relative path`，保留原 `project_id` 和 `remote_path`，省略 `local_path` 或改为相对路径后仅重试下载。向用户报告下载工具返回的验证路径。图表由服务器生成。

报告实际参考、目录版本、解码器、预测耗时和 `finish_reason`。`length` 结果单列，完整结果按标志基因预测 LFC 的效应量排名。需要统计显著性时使用有实验重复与对照设计的实测数据。SDK 用户可通过 `cellgemma.session.link` 获取同一私有会话的短时链接。
