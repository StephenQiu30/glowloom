# OpenRouter模型参数和价格

2026-12-21 · 20 份档案（含待核项） · [移出清单](27-模型下线与渠道缺口.md)。[全部档案](07-官方模型预设与统一计价核验调研.md#model-register) · [字段定义](../design/07-AI平台接入市场调研与架构设计.md#catalog-storage) · [计价](../design/40-模型号池与路由设计.md#rate-fields)

按上游 ID 查找。公开资料和本地候选分开读。SQL 取包含该 ID 的最高供应商预设版本，仅代表候选；Go 读取静态声明。未列不等于不支持、免费或不限。账号、实付合同、平台销售价与端到端结果未核实。

[供应商公开目录](https://openrouter.ai/api/v1/models?output_modalities=all) 当日按 ID 精确命中 20 / 25，默认文本目录只命中 19 个。仅将文本基础 Token 费从美元/Token 换为美元/百万 Token；其余保留目录的原始字段与单位，不能把搜索、图像、地区和阶梯条件套成统一分母。工具可用性及具体下游端点限制需逐线路核实。

## openrouter · anthropic/claude-haiku-5.5

**公开目录**　text、image、file → text。上下文 1000000，最大输出 128000。

支持参数　include_reasoning、max_completion_tokens、max_tokens、reasoning、reasoning_effort、response_format、stop、structured_outputs、tool_choice、tools、verbosity

默认　`{}`

思考　`{"mandatory":false,"supported_efforts":["max","xhigh","high","medium","low","none"],"default_effort":"medium"}`

美元 / 百万 Token 基准　输入 0.1，输出 0.5，缓存读 0.01，缓存写 0.125，写入 1h 0.2

目录原始费项（原单位）

- `prompt` `"0.0000001"`
- `completion` `"0.0000005"`
- `web_search` `"0.01"`
- `input_cache_read` `"0.00000001"`
- `input_cache_write` `"0.000000125"`
- `input_cache_write_1h` `"0.0000002"`
- `overrides` `[{"min_prompt_tokens":100000,"prompt":"0.0000005","completion":"0.0000025","input_cache_read":"0.00000005","input_cache_write":"0.000000625","input_cache_write_1h":"0.000001"}]`

**SQL 预设 v1**　`or-claude-haiku-5-5` · active · text.generate · text_to_text · [种子所引资料](https://openrouter.ai/api/v1/models)（2026-11-02）。

输出至多 1，任务查询未声明支持，预计最长 120000 ms。计量策略 `provider_invoice_v1`。

| 参数                        | 类型 / 控件     | 可选值或范围 | 默认   | 模式限定 |
| --------------------------- | --------------- | ------------ | ------ | -------- |
| 最大输出 Token `max_tokens` | integer / input | 1～32768     | `4096` | 未列     |

**仓库参考价**　USD · 2026-11-27 · [原始出处](https://openrouter.ai/api/v1/models)。官方目录每百万 Token 基准：输入 $0.1、输出 $0.5。

种子价目字段　`{"prompt":"0.0000001","overrides":[{"prompt":"0.0000005","completion":"0.0000025","input_cache_read":"0.00000005","input_cache_write":"0.000000625","min_prompt_tokens":100000,"input_cache_write_1h":"0.000001"}],"completion":"0.0000005","web_search":"0.01","input_cache_read":"0.00000001","input_cache_write":"0.000000125","input_cache_write_1h":"0.0000002"}`

## openrouter · anthropic/claude-opus-4.6

**公开目录**　text、image、file → text。上下文 1000000，最大输出 128000。

支持参数　include_reasoning、max_completion_tokens、max_tokens、reasoning、reasoning_effort、response_format、stop、structured_outputs、temperature、tool_choice、tools、top_k、top_p、verbosity

默认　`{}`

思考　`{"mandatory":false,"default_enabled":false,"supports_max_tokens":true,"supported_efforts":["max","high","medium","low","none"],"default_effort":"high"}`

美元 / 百万 Token 基准　输入 5，输出 25，缓存读 0.5，缓存写 6.25，写入 1h 10

目录原始费项（原单位）

- `prompt` `"0.000005"`
- `completion` `"0.000025"`
- `web_search` `"0.01"`
- `input_cache_read` `"0.0000005"`
- `input_cache_write` `"0.00000625"`
- `input_cache_write_1h` `"0.00001"`

**SQL 预设 v1**　`or-claude-opus-4-6` · active · text.generate · text_to_text · [种子所引资料](https://openrouter.ai/api/v1/models)（2026-11-02）。

输出至多 1，任务查询未声明支持，预计最长 120000 ms。计量策略 `provider_invoice_v1`。

| 参数                        | 类型 / 控件     | 可选值或范围 | 默认   | 模式限定 |
| --------------------------- | --------------- | ------------ | ------ | -------- |
| 最大输出 Token `max_tokens` | integer / input | 1～32768     | `4096` | 未列     |

**仓库参考价**　USD · 2026-11-27 · [原始出处](https://openrouter.ai/api/v1/models)。官方目录每百万 Token 基准：输入 $5、输出 $25。

种子价目字段　`{"prompt":"0.000005","completion":"0.000025","web_search":"0.01","input_cache_read":"0.0000005","input_cache_write":"0.00000625","input_cache_write_1h":"0.00001"}`

## openrouter · anthropic/claude-opus-5.5

**公开目录**　text、image、file → text。上下文 1000000，最大输出 128000。

支持参数　include_reasoning、max_completion_tokens、max_tokens、reasoning、reasoning_effort、response_format、stop、structured_outputs、tool_choice、tools、verbosity

默认　`{}`

思考　`{"mandatory":true,"supported_efforts":["max","xhigh","high","medium","low"],"default_effort":"high"}`

美元 / 百万 Token 基准　输入 4，输出 20，缓存读 0.2，缓存写 5，写入 1h 8

目录原始费项（原单位）

- `prompt` `"0.000004"`
- `completion` `"0.00002"`
- `web_search` `"0.01"`
- `input_cache_read` `"0.0000002"`
- `input_cache_write` `"0.000005"`
- `input_cache_write_1h` `"0.000008"`

**SQL 预设 v1**　`or-claude-opus-5-5` · active · text.generate · text_to_text · [种子所引资料](https://openrouter.ai/api/v1/models)（2026-11-02）。

输出至多 1，任务查询未声明支持，预计最长 120000 ms。计量策略 `provider_invoice_v1`。

| 参数                        | 类型 / 控件     | 可选值或范围 | 默认   | 模式限定 |
| --------------------------- | --------------- | ------------ | ------ | -------- |
| 最大输出 Token `max_tokens` | integer / input | 1～32768     | `4096` | 未列     |

**仓库参考价**　USD · 2026-11-27 · [原始出处](https://openrouter.ai/api/v1/models)。官方目录每百万 Token 基准：输入 $4、输出 $20。

种子价目字段　`{"prompt":"0.000004","completion":"0.00002","web_search":"0.01","input_cache_read":"0.0000002","input_cache_write":"0.000005","input_cache_write_1h":"0.000008"}`

## openrouter · anthropic/claude-sonnet-4.6

**公开目录**　text、image、file → text。上下文 1000000，最大输出 128000。

支持参数　include_reasoning、max_completion_tokens、max_tokens、reasoning、reasoning_effort、response_format、stop、structured_outputs、temperature、tool_choice、tools、top_k、top_p、verbosity

默认　`{}`

思考　`{"mandatory":false,"supported_efforts":["max","high","medium","low","none"],"default_effort":"medium"}`

美元 / 百万 Token 基准　输入 3，输出 15，缓存读 0.3，缓存写 3.75，写入 1h 6

目录原始费项（原单位）

- `prompt` `"0.000003"`
- `completion` `"0.000015"`
- `web_search` `"0.01"`
- `input_cache_read` `"0.0000003"`
- `input_cache_write` `"0.00000375"`
- `input_cache_write_1h` `"0.000006"`

**SQL 预设 v1**　`or-claude-sonnet-4-6` · active · text.generate · text_to_text · [种子所引资料](https://openrouter.ai/api/v1/models)（2026-11-02）。

输出至多 1，任务查询未声明支持，预计最长 120000 ms。计量策略 `provider_invoice_v1`。

| 参数                        | 类型 / 控件     | 可选值或范围 | 默认   | 模式限定 |
| --------------------------- | --------------- | ------------ | ------ | -------- |
| 最大输出 Token `max_tokens` | integer / input | 1～32768     | `4096` | 未列     |

**仓库参考价**　USD · 2026-11-27 · [原始出处](https://openrouter.ai/api/v1/models)。官方目录每百万 Token 基准：输入 $3、输出 $15。

种子价目字段　`{"prompt":"0.000003","completion":"0.000015","web_search":"0.01","input_cache_read":"0.0000003","input_cache_write":"0.00000375","input_cache_write_1h":"0.000006"}`

## openrouter · anthropic/claude-sonnet-5.5

**公开目录**　text、image、file → text。上下文 1000000，最大输出 128000。

支持参数　include_reasoning、max_completion_tokens、max_tokens、reasoning、reasoning_effort、response_format、stop、structured_outputs、tool_choice、tools、verbosity

默认　`{}`

思考　`{"mandatory":true,"supported_efforts":["max","xhigh","high","medium","low"],"default_effort":"high"}`

美元 / 百万 Token 基准　输入 2，输出 10，缓存读 0.1，缓存写 2.5，写入 1h 4

目录原始费项（原单位）

- `prompt` `"0.000002"`
- `completion` `"0.00001"`
- `web_search` `"0.01"`
- `input_cache_read` `"0.0000001"`
- `input_cache_write` `"0.0000025"`
- `input_cache_write_1h` `"0.000004"`

**SQL 预设 v1**　`or-claude-sonnet-5-5` · active · text.generate · text_to_text · [种子所引资料](https://openrouter.ai/api/v1/models)（2026-11-02）。

输出至多 1，任务查询未声明支持，预计最长 120000 ms。计量策略 `provider_invoice_v1`。

| 参数                        | 类型 / 控件     | 可选值或范围 | 默认   | 模式限定 |
| --------------------------- | --------------- | ------------ | ------ | -------- |
| 最大输出 Token `max_tokens` | integer / input | 1～32768     | `4096` | 未列     |

**仓库参考价**　USD · 2026-11-27 · [原始出处](https://openrouter.ai/api/v1/models)。官方目录每百万 Token 基准：输入 $2、输出 $10。

种子价目字段　`{"prompt":"0.000002","completion":"0.00001","web_search":"0.01","input_cache_read":"0.0000001","input_cache_write":"0.0000025","input_cache_write_1h":"0.000004"}`

## openrouter · deepseek/deepseek-chat

**公开目录**　text → text。上下文 163840，最大输出 16000。

支持参数　frequency_penalty、logit_bias、max_tokens、min_p、presence_penalty、repetition_penalty、response_format、seed、stop、structured_outputs、temperature、tool_choice、tools、top_k、top_p

默认　`{}`

美元 / 百万 Token 基准　输入 0.2574，输出 1.0287

目录原始费项（原单位）

- `prompt` `"0.0000002574"`
- `completion` `"0.0000010287"`

**Go 候选**　`Protocol: OpenAIChat`，`ContextWindow: 128000`，`MaxOutputTokens: 8192`，`InputModalities: {"text"}`，`SupportsTools: true`，`SupportsStreaming: true`。

**SQL 规格缺失**。仅有候选或价表，不能据此生成默认表单。

**仓库价表**　无对应行，不能视作免费。

## openrouter · google/gemini-3.1-flash-image

**公开目录**　image、text → image、text。上下文 131072，最大输出 58982。

支持参数　include_reasoning、max_tokens、reasoning、reasoning_effort、response_format、seed、structured_outputs、temperature、top_p

默认　`{}`

思考　`{"mandatory":false,"default_enabled":true,"supported_efforts":["high","minimal","none"],"default_effort":"minimal"}`

目录原始费项（原单位）

- `prompt` `"0.0000005"`
- `completion` `"0.000003"`
- `image_output` `"0.00006"`
- `web_search` `"0.014"`

**SQL 预设 v1**　`or-gemini-image` · active · image.generate · text2image、image2image · [种子所引资料](https://openrouter.ai/api/v1/images/models)（2026-11-02）。

输出至多 1，任务查询未声明支持，预计最长 120000 ms。计量策略 `provider_invoice_v1`。

总量上限　`_total_images` 8。各角色共享同类总量。

| 素材角色          | 媒体  | 最少～最多 | 适用模式    | 其他上限 |
| ----------------- | ----- | ---------- | ----------- | -------- |
| `subject`         | image | 未列～8    | image2image | 未列     |
| `reference_image` | image | 未列～8    | image2image | 未列     |

预设未列可调参数，需核对上游必填项与驱动固定值。

**仓库参考价**　USD · 2026-11-27 · [原始出处](https://openrouter.ai/api/v1/images/models/google/gemini-3.1-flash-image/endpoints)。每百万图像输出 Token，AI Studio / Vertex Global $60、Vertex US $66。以 usage.cost 结算。。

种子价目字段　`{"prompt":"0.0000005","completion":"0.000003","web_search":"0.014","image_output":"0.00006","images_endpoint":{"unit":"per_million_image_output_tokens","google-ai-studio":60,"google-vertex/us":66,"google-vertex/global":60},"image_estimate_micros":{"":{"":67200},"1024x1024":{"":67200},"1024x1536":{"":67200},"1536x1024":{"":67200}}}`

## openrouter · google/gemini-3.7-flash

**公开目录**　text、image、video、file、audio → text。上下文 1048576，最大输出 65536。

渠道限制与标记　`{"expiration_date":"2027-01-28"}` 目录 expiration_date 为 2027-01-28。

支持参数　include_reasoning、max_tokens、reasoning、reasoning_effort、response_format、seed、stop、structured_outputs、temperature、tool_choice、tools、top_p

默认　`{}`

思考　`{"mandatory":true,"default_enabled":true,"supported_efforts":["high","medium","low"],"default_effort":"medium"}`

到期　`"2027-01-28"`

美元 / 百万 Token 基准　输入 0.75，输出 3.75，缓存读 0.075，缓存写 0.0416666666666667

目录原始费项（原单位）

- `prompt` `"0.00000075"`
- `completion` `"0.00000375"`
- `image` `"0.00000075"`
- `audio` `"0.00000075"`
- `input_audio_cache` `"0.000000075"`
- `web_search` `"0.014"`
- `internal_reasoning` `"0.00000375"`
- `input_cache_read` `"0.000000075"`
- `input_cache_write` `"0.0000000416666666666667"`

**SQL 预设 v1**　`or-gemini-3-7-flash` · active · text.generate · text_to_text · [种子所引资料](https://openrouter.ai/api/v1/models)（2026-11-02）。

输出至多 1，任务查询未声明支持，预计最长 120000 ms。计量策略 `provider_invoice_v1`。

| 参数                        | 类型 / 控件     | 可选值或范围 | 默认   | 模式限定 |
| --------------------------- | --------------- | ------------ | ------ | -------- |
| 最大输出 Token `max_tokens` | integer / input | 1～32768     | `4096` | 未列     |

**仓库参考价**　USD · 2026-11-27 · [原始出处](https://openrouter.ai/api/v1/models)。官方目录每百万 Token 基准：输入 $0.75、输出 $3.75。

种子价目字段　`{"audio":"0.00000075","image":"0.00000075","prompt":"0.00000075","completion":"0.00000375","web_search":"0.014","input_cache_read":"0.000000075","input_audio_cache":"0.000000075","input_cache_write":"0.0000000416666666666667","internal_reasoning":"0.00000375"}`

## openrouter · google/gemini-3.8-flash

**公开目录**　text、image、video、file、audio → text。上下文 1048576，最大输出 65536。

支持参数　include_reasoning、max_tokens、reasoning、reasoning_effort、response_format、seed、stop、structured_outputs、temperature、tool_choice、tools、top_p

默认　`{}`

思考　`{"mandatory":true,"default_enabled":true,"supported_efforts":["high","medium","low"],"default_effort":"medium"}`

美元 / 百万 Token 基准　输入 0.825，输出 4.125，缓存读 0.0825，缓存写 0.0416666666666667

目录原始费项（原单位）

- `prompt` `"0.000000825"`
- `completion` `"0.000004125"`
- `image` `"0.000000825"`
- `audio` `"0.000000825"`
- `input_audio_cache` `"0.0000000825"`
- `web_search` `"0.014"`
- `internal_reasoning` `"0.000004125"`
- `input_cache_read` `"0.0000000825"`
- `input_cache_write` `"0.0000000416666666666667"`

**SQL 预设 v1**　`or-gemini-3-8-flash` · active · text.generate · text_to_text · [种子所引资料](https://openrouter.ai/api/v1/models)（2026-11-02）。

输出至多 1，任务查询未声明支持，预计最长 120000 ms。计量策略 `provider_invoice_v1`。

| 参数                        | 类型 / 控件     | 可选值或范围 | 默认   | 模式限定 |
| --------------------------- | --------------- | ------------ | ------ | -------- |
| 最大输出 Token `max_tokens` | integer / input | 1～32768     | `4096` | 未列     |

**仓库参考价**　USD · 2026-11-27 · [原始出处](https://openrouter.ai/api/v1/models)。官方目录每百万 Token 基准：输入 $0.825、输出 $4.125。

种子价目字段　`{"audio":"0.000000825","image":"0.000000825","prompt":"0.000000825","completion":"0.000004125","web_search":"0.014","input_cache_read":"0.0000000825","input_audio_cache":"0.0000000825","input_cache_write":"0.0000000416666666666667","internal_reasoning":"0.000004125"}`

## openrouter · google/gemini-4-argon

**公开目录**　audio、file、image、text、video → text。上下文 1048576，最大输出 943718。

支持参数　include_reasoning、max_tokens、reasoning、reasoning_effort、response_format、seed、stop、structured_outputs、temperature、tool_choice、tools、top_p

默认　`{"temperature":null,"top_p":null,"top_k":null,"frequency_penalty":null,"presence_penalty":null,"repetition_penalty":null}`

思考　`{"mandatory":true,"supported_efforts":["high","medium","low"],"default_effort":"medium"}`

美元 / 百万 Token 基准　输入 4，输出 20，缓存读 0.2

目录原始费项（原单位）

- `prompt` `"0.000004"`
- `completion` `"0.00002"`
- `image` `"0.000004"`
- `audio` `"0.000004"`
- `input_audio_cache` `"0.0000002"`
- `web_search` `"0.014"`
- `internal_reasoning` `"0.00002"`
- `input_cache_read` `"0.0000002"`

**SQL 预设 v1**　`or-gemini-4-argon` · active · text.generate · text_to_text · [种子所引资料](https://openrouter.ai/api/v1/models)（2026-11-02）。

输出至多 1，任务查询未声明支持，预计最长 120000 ms。计量策略 `provider_invoice_v1`。

| 参数                        | 类型 / 控件     | 可选值或范围 | 默认   | 模式限定 |
| --------------------------- | --------------- | ------------ | ------ | -------- |
| 最大输出 Token `max_tokens` | integer / input | 1～32768     | `4096` | 未列     |

**仓库参考价**　USD · 2026-11-27 · [原始出处](https://openrouter.ai/api/v1/models)。官方目录每百万 Token 基准：输入 $2、输出 $10。

种子价目字段　`{"audio":"0.000002","image":"0.000002","prompt":"0.000002","completion":"0.00001","web_search":"0.014","input_cache_read":"0.0000001","input_audio_cache":"0.0000001","input_cache_write":"0.0000001875","internal_reasoning":"0.00001"}`

## openrouter · openai/gpt-4o

**公开目录**　text、image、file → text。上下文 128000，最大输出 16384。

支持参数　frequency_penalty、logit_bias、logprobs、max_completion_tokens、max_tokens、prediction、presence_penalty、response_format、seed、stop、structured_outputs、temperature、tool_choice、tools、top_logprobs、top_p、web_search_options

默认　`{}`

美元 / 百万 Token 基准　输入 2.5，输出 10，缓存读 1.25

目录原始费项（原单位）

- `prompt` `"0.0000025"`
- `completion` `"0.00001"`
- `input_cache_read` `"0.00000125"`

**Go 候选**　`Protocol: OpenAIChat`，`ContextWindow: 128000`，`MaxOutputTokens: 16384`，`InputModalities: {"text", "image"}`，`SupportsTools: true`，`SupportsStreaming: true`。

**SQL 预设 v1**　`or-gpt-4o` · active · text.generate · text_to_text · [种子所引资料](https://openrouter.ai/api/v1/models)（2026-11-02）。

输出至多 1，任务查询未声明支持，预计最长 120000 ms。计量策略 `provider_invoice_v1`。

| 参数                        | 类型 / 控件     | 可选值或范围 | 默认   | 模式限定 |
| --------------------------- | --------------- | ------------ | ------ | -------- |
| 最大输出 Token `max_tokens` | integer / input | 1～32768     | `4096` | 未列     |

**仓库参考价**　USD · 2026-11-27 · [原始出处](https://openrouter.ai/api/v1/models)。官方目录每百万 Token 基准：输入 $2.5、输出 $10。

种子价目字段　`{"prompt":"0.0000025","completion":"0.00001","input_cache_read":"0.00000125"}`

## openrouter · openai/gpt-5.4

**公开目录**　text、image、file → text。上下文 1050000，最大输出 128000。

支持参数　include_reasoning、max_completion_tokens、max_tokens、reasoning、reasoning_effort、response_format、seed、structured_outputs、tool_choice、tools、verbosity

默认　`{"temperature":null,"top_p":null,"top_k":null,"frequency_penalty":null,"presence_penalty":null,"repetition_penalty":null}`

思考　`{"mandatory":false,"default_enabled":false,"supported_efforts":["xhigh","high","medium","low","none"],"default_effort":"medium"}`

美元 / 百万 Token 基准　输入 2.5，输出 15，缓存读 0.25

目录原始费项（原单位）

- `prompt` `"0.0000025"`
- `completion` `"0.000015"`
- `web_search` `"0.01"`
- `input_cache_read` `"0.00000025"`
- `overrides` `[{"min_prompt_tokens":272000,"prompt":"0.000005","completion":"0.0000225","input_cache_read":"0.0000005"}]`

**SQL 预设 v1**　`or-gpt-5-4` · active · text.generate · text_to_text · [种子所引资料](https://openrouter.ai/api/v1/models)（2026-11-02）。

输出至多 1，任务查询未声明支持，预计最长 120000 ms。计量策略 `provider_invoice_v1`。

| 参数                        | 类型 / 控件     | 可选值或范围 | 默认   | 模式限定 |
| --------------------------- | --------------- | ------------ | ------ | -------- |
| 最大输出 Token `max_tokens` | integer / input | 1～32768     | `4096` | 未列     |

**仓库参考价**　USD · 2026-11-27 · [原始出处](https://openrouter.ai/api/v1/models)。官方目录每百万 Token 基准：输入 $2.5、输出 $15。

种子价目字段　`{"prompt":"0.0000025","overrides":[{"prompt":"0.000005","completion":"0.0000225","input_cache_read":"0.0000005","min_prompt_tokens":272000}],"completion":"0.000015","web_search":"0.01","input_cache_read":"0.00000025"}`

## openrouter · openai/gpt-6.1-sol

**公开目录**　file、image、text → text。上下文 1050000，最大输出 128000。

支持参数　include_reasoning、max_completion_tokens、max_tokens、reasoning、reasoning_effort、response_format、seed、structured_outputs、tool_choice、tools、verbosity

默认　`{}`

思考　`{"mandatory":true,"default_enabled":true,"supported_efforts":["max","xhigh","high","medium","low"],"default_effort":"medium"}`

美元 / 百万 Token 基准　输入 2，输出 10，缓存读 0.1，缓存写 2.5

目录原始费项（原单位）

- `prompt` `"0.000002"`
- `completion` `"0.00001"`
- `web_search` `"0.01"`
- `input_cache_read` `"0.0000001"`
- `input_cache_write` `"0.0000025"`
- `overrides` `[{"min_prompt_tokens":272000,"prompt":"0.000004","completion":"0.000015","input_cache_read":"0.0000002","input_cache_write":"0.000005"}]`

**SQL 预设 v1**　`or-gpt-6-1-sol` · active · text.generate · text_to_text · [种子所引资料](https://openrouter.ai/api/v1/models)（2026-11-02）。

输出至多 1，任务查询未声明支持，预计最长 120000 ms。计量策略 `provider_invoice_v1`。

| 参数                        | 类型 / 控件     | 可选值或范围 | 默认   | 模式限定 |
| --------------------------- | --------------- | ------------ | ------ | -------- |
| 最大输出 Token `max_tokens` | integer / input | 1～32768     | `4096` | 未列     |

**仓库参考价**　USD · 2026-11-27 · [原始出处](https://openrouter.ai/api/v1/models)。官方目录每百万 Token 基准：输入 $2、输出 $10。

种子价目字段　`{"prompt":"0.000002","overrides":[{"prompt":"0.000004","completion":"0.000015","input_cache_read":"0.0000002","input_cache_write":"0.000005","min_prompt_tokens":272000}],"completion":"0.00001","web_search":"0.01","input_cache_read":"0.0000001","input_cache_write":"0.0000025"}`

## openrouter · openai/gpt-6.1-terra

**公开目录**　file、image、text → text。上下文 1050000，最大输出 128000。

支持参数　include_reasoning、max_completion_tokens、max_tokens、reasoning、reasoning_effort、response_format、seed、structured_outputs、tool_choice、tools、verbosity

默认　`{}`

思考　`{"mandatory":false,"default_enabled":true,"supported_efforts":["max","xhigh","high","medium","low","none"],"default_effort":"medium"}`

美元 / 百万 Token 基准　输入 1，输出 5，缓存读 0.05，缓存写 1.25

目录原始费项（原单位）

- `prompt` `"0.000001"`
- `completion` `"0.000005"`
- `web_search` `"0.01"`
- `input_cache_read` `"0.00000005"`
- `input_cache_write` `"0.00000125"`
- `overrides` `[{"min_prompt_tokens":272000,"prompt":"0.000002","completion":"0.0000075","input_cache_read":"0.0000001","input_cache_write":"0.0000025"}]`

**SQL 预设 v1**　`or-gpt-6-1-terra` · active · text.generate · text_to_text · [种子所引资料](https://openrouter.ai/api/v1/models)（2026-11-02）。

输出至多 1，任务查询未声明支持，预计最长 120000 ms。计量策略 `provider_invoice_v1`。

| 参数                        | 类型 / 控件     | 可选值或范围 | 默认   | 模式限定 |
| --------------------------- | --------------- | ------------ | ------ | -------- |
| 最大输出 Token `max_tokens` | integer / input | 1～32768     | `4096` | 未列     |

**仓库参考价**　USD · 2026-11-27 · [原始出处](https://openrouter.ai/api/v1/models)。官方目录每百万 Token 基准：输入 $1、输出 $5。

种子价目字段　`{"prompt":"0.000001","overrides":[{"prompt":"0.000002","completion":"0.0000075","input_cache_read":"0.0000001","input_cache_write":"0.0000025","min_prompt_tokens":272000}],"completion":"0.000005","web_search":"0.01","input_cache_read":"0.00000005","input_cache_write":"0.00000125"}`

## openrouter · openai/gpt-image-2

[专用端点](https://openrouter.ai/api/v1/models/openai/gpt-image-2/endpoints) 命中 OpenAI 一条，全模态目录已列，默认参数为空，渠道到期日 2027-02-10。文本和图片输入，图片输出，窗口 400000，最大完成 360000，最大提示未列。参数 seed、max_tokens、response_format、structured_outputs。[渠道型号页](https://openrouter.ai/openai/gpt-image-2)明确专用 Images API 支持生成和编辑，输入 8 美元、图片输出 30 美元 / 百万 Token，缓存读 2 美元 / 百万 Token。端点字段 supports_image_reference=false，不能把专用编辑能力推广到聊天接口，也不能直接套用原厂 16 张上限。端点 discount=0。目录原始美元费项如下，不可按张套价。

- `prompt` `"0.000008"`
- `completion` `"0.000008"`
- `image_output` `"0.00003"`
- `input_cache_read` `"0.000002"`

**SQL 预设 v1**　`or-gpt-image` · active · image.generate · text2image、image2image · [种子所引资料](https://openrouter.ai/api/v1/images/models)（2026-11-02）。

输出至多 1，任务查询未声明支持，预计最长 120000 ms。计量策略 `provider_invoice_v1`。

总量上限　`_total_images` 8。各角色共享同类总量。

| 素材角色          | 媒体  | 最少～最多 | 适用模式    | 其他上限 |
| ----------------- | ----- | ---------- | ----------- | -------- |
| `subject`         | image | 未列～8    | image2image | 未列     |
| `reference_image` | image | 未列～8    | image2image | 未列     |

预设未列可调参数，需核对上游必填项与驱动固定值。

**仓库参考价**　USD · 2026-11-27 · [原始出处](https://openrouter.ai/api/v1/images/models/openai/gpt-image-2/endpoints)。OpenAI 线路每百万 Token，文本输入 $5、图像输入 $8、图像输出 $30。以 usage.cost 结算。。

种子价目字段　`{"prompt":"0.000008","completion":"0.000008","web_search":"0.01","image_output":"0.00003","images_endpoint":{"openai":{"unit":"per_million_tokens","input_text":5,"input_image":8,"output_image":30}},"input_cache_read":"0.000002","image_estimate_micros":{"":{"":52680},"1024x1024":{"low":5880,"high":210720,"medium":52680},"1024x1536":{"low":4740,"high":164640,"medium":41160},"1536x1024":{"low":4740,"high":164640,"medium":41160}}}`

## openrouter · x-ai/grok-4.20

**公开目录**　text、image、file → text。上下文 2000000，最大输出 1800000。

支持参数　include_reasoning、logprobs、max_tokens、reasoning、response_format、seed、structured_outputs、temperature、tool_choice、tools、top_logprobs、top_p

默认　`{"temperature":null,"top_p":null,"top_k":null,"frequency_penalty":null,"presence_penalty":null,"repetition_penalty":null}`

思考　`{"mandatory":false,"default_enabled":false}`

美元 / 百万 Token 基准　输入 1.25，输出 2.5，缓存读 0.2

目录原始费项（原单位）

- `prompt` `"0.00000125"`
- `completion` `"0.0000025"`
- `web_search` `"0.005"`
- `input_cache_read` `"0.0000002"`
- `overrides` `[{"min_prompt_tokens":200000,"prompt":"0.0000025","completion":"0.000005","input_cache_read":"0.0000004"}]`

**SQL 预设 v1**　`or-grok-4-20` · active · text.generate · text_to_text · [种子所引资料](https://openrouter.ai/api/v1/models)（2026-11-02）。

输出至多 1，任务查询未声明支持，预计最长 120000 ms。计量策略 `provider_invoice_v1`。

| 参数                        | 类型 / 控件     | 可选值或范围 | 默认   | 模式限定 |
| --------------------------- | --------------- | ------------ | ------ | -------- |
| 最大输出 Token `max_tokens` | integer / input | 1～32768     | `4096` | 未列     |

**仓库参考价**　USD · 2026-11-27 · [原始出处](https://openrouter.ai/api/v1/models)。官方目录每百万 Token 基准：输入 $1.25、输出 $2.5。

种子价目字段　`{"prompt":"0.00000125","overrides":[{"prompt":"0.0000025","completion":"0.000005","input_cache_read":"0.0000004","min_prompt_tokens":200000}],"completion":"0.0000025","web_search":"0.005","input_cache_read":"0.0000002"}`

## openrouter · x-ai/grok-4.3

**公开目录**　text、image、file → text。上下文 1000000，最大输出 900000。

支持参数　include_reasoning、logprobs、max_tokens、reasoning、reasoning_effort、response_format、seed、structured_outputs、temperature、tool_choice、tools、top_logprobs、top_p

默认　`{"temperature":null,"top_p":null,"top_k":null,"frequency_penalty":null,"presence_penalty":null,"repetition_penalty":null}`

思考　`{"mandatory":false,"default_enabled":true,"supported_efforts":["high","medium","low","none"],"default_effort":"low"}`

美元 / 百万 Token 基准　输入 1.25，输出 2.5，缓存读 0.2

目录原始费项（原单位）

- `prompt` `"0.00000125"`
- `completion` `"0.0000025"`
- `web_search` `"0.005"`
- `input_cache_read` `"0.0000002"`
- `overrides` `[{"min_prompt_tokens":200000,"prompt":"0.0000025","completion":"0.000005","input_cache_read":"0.0000004"}]`

**SQL 预设 v1**　`or-grok-4-3` · active · text.generate · text_to_text · [种子所引资料](https://openrouter.ai/api/v1/models)（2026-11-02）。

输出至多 1，任务查询未声明支持，预计最长 120000 ms。计量策略 `provider_invoice_v1`。

| 参数                        | 类型 / 控件     | 可选值或范围 | 默认   | 模式限定 |
| --------------------------- | --------------- | ------------ | ------ | -------- |
| 最大输出 Token `max_tokens` | integer / input | 1～32768     | `4096` | 未列     |

**仓库参考价**　USD · 2026-11-27 · [原始出处](https://openrouter.ai/api/v1/models)。官方目录每百万 Token 基准：输入 $1.25、输出 $2.5。

种子价目字段　`{"prompt":"0.00000125","overrides":[{"prompt":"0.0000025","completion":"0.000005","input_cache_read":"0.0000004","min_prompt_tokens":200000}],"completion":"0.0000025","web_search":"0.005","input_cache_read":"0.0000002"}`

## openrouter · x-ai/grok-4.5

**公开目录**　text、image、file → text。上下文 500000，最大输出 450000。

支持参数　include_reasoning、logprobs、max_tokens、reasoning、reasoning_effort、response_format、seed、structured_outputs、temperature、tool_choice、tools、top_logprobs、top_p

默认　`{}`

思考　`{"mandatory":true,"default_enabled":true,"supported_efforts":["high","medium","low"],"default_effort":"high"}`

美元 / 百万 Token 基准　输入 2，输出 6，缓存读 0.3

目录原始费项（原单位）

- `prompt` `"0.000002"`
- `completion` `"0.000006"`
- `web_search` `"0.005"`
- `input_cache_read` `"0.0000003"`
- `overrides` `[{"min_prompt_tokens":200000,"prompt":"0.000004","completion":"0.000012","input_cache_read":"0.0000006"}]`

**SQL 预设 v1**　`or-grok-4-5` · active · text.generate · text_to_text · [种子所引资料](https://openrouter.ai/api/v1/models)（2026-11-02）。

输出至多 1，任务查询未声明支持，预计最长 120000 ms。计量策略 `provider_invoice_v1`。

| 参数                        | 类型 / 控件     | 可选值或范围 | 默认   | 模式限定 |
| --------------------------- | --------------- | ------------ | ------ | -------- |
| 最大输出 Token `max_tokens` | integer / input | 1～32768     | `4096` | 未列     |

**仓库参考价**　USD · 2026-11-27 · [原始出处](https://openrouter.ai/api/v1/models)。官方目录每百万 Token 基准：输入 $2、输出 $6。

种子价目字段　`{"prompt":"0.000002","overrides":[{"prompt":"0.000004","completion":"0.000012","input_cache_read":"0.0000006","min_prompt_tokens":200000}],"completion":"0.000006","web_search":"0.005","input_cache_read":"0.0000003"}`

## openrouter · x-ai/grok-4.6

**公开目录**　text、image、file → text。上下文 500000，最大输出 450000。

支持参数　include_reasoning、logprobs、max_tokens、reasoning、reasoning_effort、response_format、seed、stop、structured_outputs、temperature、tool_choice、tools、top_k、top_logprobs、top_p

默认　`{}`

思考　`{"mandatory":true,"default_enabled":true,"supported_efforts":["xhigh","high","medium","low"],"default_effort":"high"}`

美元 / 百万 Token 基准　输入 2，输出 6，缓存读 0.5

目录原始费项（原单位）

- `prompt` `"0.000002"`
- `completion` `"0.000006"`
- `web_search` `"0.005"`
- `input_cache_read` `"0.0000005"`
- `overrides` `[{"min_prompt_tokens":200000,"prompt":"0.000004","completion":"0.000012","input_cache_read":"0.000001"}]`

**SQL 预设 v1**　`or-grok-4-6` · active · text.generate · text_to_text · [种子所引资料](https://openrouter.ai/api/v1/models)（2026-11-02）。

输出至多 1，任务查询未声明支持，预计最长 120000 ms。计量策略 `provider_invoice_v1`。

| 参数                        | 类型 / 控件     | 可选值或范围 | 默认   | 模式限定 |
| --------------------------- | --------------- | ------------ | ------ | -------- |
| 最大输出 Token `max_tokens` | integer / input | 1～32768     | `4096` | 未列     |

**仓库参考价**　USD · 2026-11-27 · [原始出处](https://openrouter.ai/api/v1/models)。官方目录每百万 Token 基准：输入 $2、输出 $6。

种子价目字段　`{"prompt":"0.000002","overrides":[{"prompt":"0.000004","completion":"0.000012","input_cache_read":"0.000001","min_prompt_tokens":200000}],"completion":"0.000006","web_search":"0.005","input_cache_read":"0.0000005"}`

## openrouter · x-ai/grok-4.7

**公开目录**　text、image、file → text。上下文 500000，最大输出 450000。

支持参数　include_reasoning、logprobs、max_tokens、reasoning、reasoning_effort、response_format、seed、stop、structured_outputs、temperature、tool_choice、tools、top_k、top_logprobs、top_p

默认　`{"temperature":0.7,"top_p":0.95}`

思考　`{"mandatory":true,"default_enabled":true,"supported_efforts":["xhigh","high","medium","low"],"default_effort":"high"}`

美元 / 百万 Token 基准　输入 2，输出 6，缓存读 0.5

目录原始费项（原单位）

- `prompt` `"0.000002"`
- `completion` `"0.000006"`
- `web_search` `"0.005"`
- `input_cache_read` `"0.0000005"`
- `overrides` `[{"min_prompt_tokens":200000,"prompt":"0.000004","completion":"0.000012","input_cache_read":"0.000001"}]`

**SQL 预设 v1**　`or-grok-4-7` · active · text.generate · text_to_text · [种子所引资料](https://openrouter.ai/api/v1/models)（2026-11-02）。

输出至多 1，任务查询未声明支持，预计最长 120000 ms。计量策略 `provider_invoice_v1`。

| 参数                        | 类型 / 控件     | 可选值或范围 | 默认   | 模式限定 |
| --------------------------- | --------------- | ------------ | ------ | -------- |
| 最大输出 Token `max_tokens` | integer / input | 1～32768     | `4096` | 未列     |

**仓库参考价**　USD · 2026-11-27 · [原始出处](https://openrouter.ai/api/v1/models)。官方目录每百万 Token 基准：输入 $2、输出 $6。

种子价目字段　`{"prompt":"0.000002","overrides":[{"prompt":"0.000004","completion":"0.000012","input_cache_read":"0.000001","min_prompt_tokens":200000}],"completion":"0.000006","web_search":"0.005","input_cache_read":"0.0000005"}`
