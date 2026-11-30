# 回执与结论核对表

| 原任务证据 | 镜头交付状态 |
| --- | --- |
| `completed`、`billing_outcome.delivery_state = ready`，且所需输出带有归档的 `media_asset_id` | 已归档，待审片 |
| `confirmed`、`submitting`、`submitted`、`succeeded` 或 `ingesting` | 按回执标为已受理、执行中或归档中 |
| `unknown`、`reconciling`、`manual`，或回执标记待对账 | 原任务待核对。若素材已归档，同时保留可用候选和待核对状态 |
| `failed`、`cancelled` 或 `expired` | 按原状态说明，给出已有的失败原因和允许的后续动作 |
| `draft` 或 `quoted` | 待发起或待确认 |
| 回执缺少目标、输出或含互相矛盾的信息 | 证据不足，列出待核对字段 |

先对照 `source.canvas_id`、`source.node_id`、`source.shot_id`、`source.shot_revision` 或明确的业务目标，再比对 `inputs` 里的引用用途和素材 ID。项目设定应带上可打开的来源定位。仅凭任务状态、提示词或抽查到的项目设定，画面、动作和声音仍需核看。
