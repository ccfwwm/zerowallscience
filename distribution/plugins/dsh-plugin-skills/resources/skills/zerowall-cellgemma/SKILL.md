---
name: zerowall-cellgemma
description: 通过 ZeroWall 桌面提交和恢复 CellGemma 云端订单，查询进度及账单，逐目标下载并校验结果。费用提醒无需确认，禁止转到本地推理。
metadata:
  version: "2.0.11"
---

# CellGemma 云端任务

只使用当前会话公开的 `cellgemma_catalog`、`cellgemma_quote`、`cellgemma_start`、`cellgemma_status`、`cellgemma_billing` 和 `cellgemma_control` 工具。工具不可见时用 `tool_search` 搜索 `cellgemma_`。不要调用不存在的 `cellgemma.job.*` 名称，不要调用原始 MCP、直连订单服务或索取凭据。

所有推理在托管 GPU 上执行。禁止下载模型权重、安装推理依赖、运行本地推理、切换模型或用模拟结果代替 CellGemma 结果。允许下载、校验和整理服务器已生成的结果。

## 目录和预检

先用 `cellgemma_catalog` 查询 `datasets` 和 `references`。HepG2 CRISPRi 使用 `dataset: "hepg2"`、`cell_line: "HepG2"` 和服务端返回的单一 `reference_id`。正式批量任务必须先校验目标词表、marker 面板、参考 ID、目录 SHA-256 和可用 GPU 工位。

首批 HepG2 marker 面板使用服务端支持的 `ALB,TTR,APOA1,HNF4A,AXIN2,NKD1,RNF43,GLUL,CDKN1A,MDM2,GADD45A,BBC3,NQO1,HMOX1,GCLC,GCLM`。其中 `APOA1` 是线上解码器不支持 `APOB` 时的 Hepatic identity 替代项，批次清单必须记录这项替换。统计只报告预测 LFC 和描述性效应量，`statistical_significance_estimated` 必须为 `false`。没有独立生物学重复时不要计算 p 值或 FDR，也不要称为真实 CRISPR-KO 实验结果。

## 提交批次

批量任务传 `job.plan`，推荐参数如下。

```json
{
  "targets": ["EIF2S1", "EIF2S3"],
  "markers": ["ALB", "TTR", "APOA1", "HNF4A", "AXIN2", "NKD1", "RNF43", "GLUL", "CDKN1A", "MDM2", "GADD45A", "BBC3", "NQO1", "HMOX1", "GCLC", "GCLM"],
  "reference_id": "hepg2:a7ba33ca6d3a89d1d3275a8f4151922a",
  "seed": 20261205,
  "queue_window": 6,
  "worker_count": 3,
  "engine": "reference"
}
```

`worker_count` 不得超过预检报告的就绪工位数，最多使用 3 个工位。首批保持 `reference` 引擎。`max_new_tokens` 默认省略，由 Worker 根据真实模型上下文上限和实际 prompt 长度自动计算。不要写入固定的 256、512、8192 或 12000 作为通用上限。只有 `finish_reason` 为 `length` 的目标才加入重试批次。重试可以显式提供更大的预算，也可以省略预算让 Worker 自动使用剩余上下文。失败和截断重试必须使用新的 `request_id`，并保存 `retry_of` 关系。

执行前生成唯一 `request_id`，明确要求执行后直接调用 `cellgemma_start` 并传 `confirm: true`。不需要先等待报价提醒。报价只用于用户明确要求估价时的免费查询。

## 进度、下载和恢复

用 `cellgemma_status` 按 `after` 游标分页。每页返回后立即下载新归档文件并核对字节数和 SHA-256，然后保存新的 `next_cursor`。单个目标完成后应立即取得以下服务器文件。

- `GENE-raw.json`
- `GENE-marker-summary.json`
- `GENE-expression-lfc.csv`
- `GENE-lfc-ranking.png`
- `GENE-summary.json`
- 批次完成后生成的带批次前缀的 `marker-summary.csv`、`pathway-summary.csv`、`summary.json` 和图表

`GENE-expression-lfc.csv` 固定包含 `gene`、`predicted_expression` 和 `predicted_lfc` 三列。每个基因的 CSV、PNG 和摘要都使用标准化基因符号作为文件名前缀。服务器生成这些文件，本地只下载和校验。

服务器生成 CSV、排名表和图表，本地只下载，不重复绘图。每个目标完成后立即下载对应的基因名文件并校验 Manifest，不等待其他目标。已下载且哈希相同的文件跳过。重启容器或服务后使用原 `order_id` 调用 `cellgemma_status` 或 `cellgemma_control` 的 `resume`，已归档目标不重复提交。暂停只保留在途任务，恢复后从检查点继续。

## 结果解释

每个目标摘要包含每个 marker 的 `predicted_lfc`、四个通路面板的平均 signed LFC 和平均 absolute LFC、最大 absolute marker LFC，以及 `abs(predicted_lfc) >= 0.25` 和 `>= 0.5` 的候选标记。结果属于 CellGemma HepG2 CRISPRi 敲降预测。报告中保留 `statistical_significance_estimated: false` 和效应量性质。

订单关闭后再用 `cellgemma_billing` 核对实际单价、用量、应收、已付、冻结、欠款和余额。通信超时沿用原 `request_id` 和原参数恢复，不换号重提。只有 `failed` 或 `truncated` 项可以按用户要求建立新的 retry 订单。
