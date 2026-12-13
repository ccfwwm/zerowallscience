---
name: zerowall-cellgemma
description: 查询 CellGemma 价格，提交已授权的计算订单，跟踪进度与消费，恢复下载并核对最终账单。
metadata:
  version: "2.0.0"
---

# CellGemma 订单与账单

使用 ZeroWall 桌面本地工具 `cellgemma`，传入 `action` 和对象 `arguments`。如果找不到工具，提示更新桌面、AI Cloud、MCP 插件和技能。不要调用旧计算入口或索取登录凭据、私钥、授权串及 GPU 地址。用户只想查看已有结果时，先检查本地文件或已有订单。

## 免费预检和报价

1. 用 `{"action":"catalog","arguments":{"action":"datasets","parameters":{}}}` 查询服务目录。内层操作也支持 `references` 和 `validate`。预检返回待补字段时先补齐，保留用户提供的原始输入和执行模式。区分模型输出与实测数据。
2. 为这次请求生成唯一的 `request_id`，只用字母、数字、点、下划线和连字符，首字符为字母或数字。调用 `quote`，传入 `request_id`、`job`。单项使用 `job.prediction`，批次使用 `job.plan` 和用户指定的范围。省略批次范围可能覆盖整个目录，未经用户明确要求不得扩大。批次使用 `worker_count` 指定最多使用的工位。保留默认 `reference` 模式，只有用户接受输出差异才选 `batched`。
3. 说明项数、每任务小时单价 `rate`、预估总执行秒数 `estimated_task_seconds`、预估耗时 `estimated_elapsed_seconds`、预估费用 `estimated` 和可用余额。估时根据服务配置推算，排队和启动另计等待时间。实际单价按执行实例和订单锁定倍率计算，同卡并行逐项计时。若 `live=false`，标明模拟计费。报价结束后，只有用户明确要求执行才可创建订单。
4. `authorized=false` 或账户授权失败时，引导用户在 AI Cloud 登录并自行开通扣费。若有待补款，提示先充值。服务未开放或取价失败时停止新建，禁止自行指定价格或启动容器。单笔、北京时间当日累计提醒和余额不足只提示用户，均不停止已接收订单。

## 提交和领取

- 已明确要求执行且已预授权时调用 `start`，沿用报价的 `request_id` 和完全相同的 `job`，增加 `confirm:true`。无需逐次弹窗。保存请求编号和 `order_id`。超时或回执丢失时仅按原编号和原参数重试。切换账户后先核对归属。
- 用 `{"action":"status","arguments":{"order_id":"订单编号","after":0}}` 领取每页最多 25 项。Host 将结果保存在工作区 `downloads/<订单编号>/`，按项目名保留 JSON 和服务端图表。仅报告 `downloads` 返回的已验证路径。同名且摘要一致的文件自动跳过。遇到文件冲突保留原件。查询进度但无需下载时传 `download:false`。
- 每页成功下载后才记录 `next_cursor`。继续用该值作为 `after`，直到 `has_more=false`。网络失败只重试当前页。重启后用原订单和上次成功游标恢复，游标丢失可从 0 开始。长任务按合理间隔轮询，报告 `processed/total`、已确认金额、运行中估费和提醒。不要因暂未出现新文件而重发任务。
- 收到 `ORDER_ALERT`、`DAILY_ALERT`、`LOW_BALANCE`、`RECHARGE_REQUIRED` 时分别说明原因，每次跨过阈值提醒一次。余额不足时说明原批次继续、可正常下载、充值优先补款。遇到 `SETTLEMENT_PENDING` 标为待结算，保留订单号继续跟踪。

## 控制和结算

用 `control`，传 `order_id`、`confirm:true` 和内层 `action`。仅按用户要求执行。暂停 `pause` 停止派发新任务，在途任务继续归档。恢复 `resume` 使用原订单，跳过已完成项。取消 `cancel` 只收已实际运行的部分。平台失败部分免收，自动补跑只计最终有效执行。截断交付按实计费并单列。

主动重算产生新费用。仅在用户明确要求后，以 `retry`、新 `request_id` 和 `items` 中选定的失败或截断项创建关联订单。已完成项主动重算要重新报价并使用新请求编号。重新下载、恢复和查账均免费。

订单 `closed` 后取完所有页。若 `artifacts_pending=true`，稍后用同一游标继续领取图表。用 `billing` 和原订单号核对 `billing.prices`、应收 `amount`、已付 `paid`、冻结 `held`、待补款 `outstanding`、可用余额 `balance`。有未上报项时不能宣称结清。按用户的费用摘要设置汇报，注明模拟或实际扣款、失败和截断项，以及已验证的本地路径。
