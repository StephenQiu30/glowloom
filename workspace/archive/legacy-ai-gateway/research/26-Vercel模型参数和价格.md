# Vercel模型参数和价格

2026-12-21 · 21 份档案（含待核项） · [移出清单](27-模型下线与渠道缺口.md)。[全部档案](07-官方模型预设与统一计价核验调研.md#model-register) · [字段定义](../design/07-AI平台接入市场调研与架构设计.md#catalog-storage) · [计价](../design/40-模型号池与路由设计.md#rate-fields)

按上游 ID 查找。公开资料和本地候选分开读。SQL 取包含该 ID 的最高供应商预设版本，仅代表候选；Go 读取静态声明。未列不等于不支持、免费或不限。账号、实付合同、平台销售价与端到端结果未核实。

[供应商公开目录](https://ai-gateway.vercel.sh/v1/models) 当日按 ID 精确命中 21 / 25。仅将文本基础 Token 费从美元/Token 换为美元/百万 Token；其余保留目录的原始字段与单位，不能把搜索、图像、地区和阶梯条件套成统一分母。工具可用性及具体下游端点限制需逐线路核实。

## vercel · anthropic/claude-haiku-5.5

**公开目录**　text、image、pdf → text。上下文 1000000，最大输出 128000。

渠道限制与标记　`{"regions":["au","eu","jp","us"],"supported_specifications":["v2","v3","v4"],"tags":["explicit-caching","file-input","reasoning","tool-use","vision","web-search","structured-output"]}`

支持参数　max_tokens、stop、tools、tool_choice、reasoning、include_reasoning、response_format、structured_outputs

温度　`false`

思考选项　`[{"type":"toggle"},{"type":"effort","values":["none","low","medium","high","xhigh","max"]}]`

美元 / 百万 Token 基准　输入 0.1，输出 0.5，缓存读 0.01，缓存写 0.125

目录原始费项（原单位）

- `input` `"0.0000001"`
- `input_tiers` `[{"cost":"0.0000001","min":0,"max":100001},{"cost":"0.0000005","min":100001}]`
- `output` `"0.0000005"`
- `output_tiers` `[{"cost":"0.0000005","min":0,"max":100001},{"cost":"0.0000025","min":100001}]`
- `input_cache_read` `"0.00000001"`
- `input_cache_read_tiers` `[{"cost":"0.00000001","min":0,"max":100001},{"cost":"0.00000005","min":100001}]`
- `input_cache_write` `"0.000000125"`
- `input_cache_write_tiers` `[{"cost":"0.000000125","min":0,"max":100001},{"cost":"0.000000625","min":100001}]`
- `web_search` `"10"`
- `regional` `{"au":{"input":"0.00000011","input_tiers":[{"cost":"0.00000011","min":0,"max":100001},{"cost":"0.00000055","min":100001}],"output":"0.00000055","output_tiers":[{"cost":"0.00000055","min":0,"max":100001},{"cost":"0.00000275","min":100001}],"input_cache_read":"0.000000011","input_cache_read_tiers":[{"cost":"0.000000011","min":0,"max":100001},{"cost":"0.000000055","min":100001}],"input_cache_write":"0.0000001375","input_cache_write_tiers":[{"cost":"0.0000001375","min":0,"max":100001},{"cost":"0.0000006875","min":100001}]},"eu":{"input":"0.00000011","input_tiers":[{"cost":"0.00000011","min":0,"max":100001},{"cost":"0.00000055","min":100001}],"output":"0.00000055","output_tiers":[{"cost":"0.00000055","min":0,"max":100001},{"cost":"0.00000275","min":100001}],"input_cache_read":"0.000000011","input_cache_read_tiers":[{"cost":"0.000000011","min":0,"max":100001},{"cost":"0.000000055","min":100001}],"input_cache_write":"0.0000001375","input_cache_write_tiers":[{"cost":"0.0000001375","min":0,"max":100001},{"cost":"0.0000006875","min":100001}]},"jp":{"input":"0.00000011","input_tiers":[{"cost":"0.00000011","min":0,"max":100001},{"cost":"0.00000055","min":100001}],"output":"0.00000055","output_tiers":[{"cost":"0.00000055","min":0,"max":100001},{"cost":"0.00000275","min":100001}],"input_cache_read":"0.000000011","input_cache_read_tiers":[{"cost":"0.000000011","min":0,"max":100001},{"cost":"0.000000055","min":100001}],"input_cache_write":"0.0000001375","input_cache_write_tiers":[{"cost":"0.0000001375","min":0,"max":100001},{"cost":"0.0000006875","min":100001}]},"us":{"input":"0.00000011","input_tiers":[{"cost":"0.00000011","min":0,"max":100001},{"cost":"0.00000055","min":100001}],"output":"0.00000055","output_tiers":[{"cost":"0.00000055","min":0,"max":100001},{"cost":"0.00000275","min":100001}],"input_cache_read":"0.000000011","input_cache_read_tiers":[{"cost":"0.000000011","min":0,"max":100001},{"cost":"0.000000055","min":100001}],"input_cache_write":"0.0000001375","input_cache_write_tiers":[{"cost":"0.0000001375","min":0,"max":100001},{"cost":"0.0000006875","min":100001}]}}`

**SQL 预设 v2**　`vercel-claude-haiku-5-5` · active · text.generate · text_to_text · [种子所引资料](https://vercel.com/docs/ai/ai-gateway)（2026-11-02）。

输出至多 1，任务查询未声明支持，预计最长 120000 ms。计量策略 `token_io_v1`。

| 参数                        | 类型 / 控件     | 可选值或范围 | 默认   | 模式限定 |
| --------------------------- | --------------- | ------------ | ------ | -------- |
| 最大输出 Token `max_tokens` | integer / input | 1～32768     | `4096` | 未列     |

**仓库参考价**　USD · 2026-11-27 · [原始出处](https://ai-gateway.vercel.sh/v1/models)。官方目录每百万 Token 基准：输入 $0.1、输出 $0.5。

种子价目字段　`{"input":"0.0000001","output":"0.0000005","regional":{"au":{"input":"0.00000011","output":"0.00000055","input_tiers":[{"max":100001,"min":0,"cost":"0.00000011"},{"min":100001,"cost":"0.00000055"}],"output_tiers":[{"max":100001,"min":0,"cost":"0.00000055"},{"min":100001,"cost":"0.00000275"}],"input_cache_read":"0.000000011","input_cache_write":"0.0000001375","input_cache_read_tiers":[{"max":100001,"min":0,"cost":"0.000000011"},{"min":100001,"cost":"0.000000055"}],"input_cache_write_tiers":[{"max":100001,"min":0,"cost":"0.0000001375"},{"min":100001,"cost":"0.0000006875"}]},"eu":{"input":"0.00000011","output":"0.00000055","input_tiers":[{"max":100001,"min":0,"cost":"0.00000011"},{"min":100001,"cost":"0.00000055"}],"output_tiers":[{"max":100001,"min":0,"cost":"0.00000055"},{"min":100001,"cost":"0.00000275"}],"input_cache_read":"0.000000011","input_cache_write":"0.0000001375","input_cache_read_tiers":[{"max":100001,"min":0,"cost":"0.000000011"},{"min":100001,"cost":"0.000000055"}],"input_cache_write_tiers":[{"max":100001,"min":0,"cost":"0.0000001375"},{"min":100001,"cost":"0.0000006875"}]},"jp":{"input":"0.00000011","output":"0.00000055","input_tiers":[{"max":100001,"min":0,"cost":"0.00000011"},{"min":100001,"cost":"0.00000055"}],"output_tiers":[{"max":100001,"min":0,"cost":"0.00000055"},{"min":100001,"cost":"0.00000275"}],"input_cache_read":"0.000000011","input_cache_write":"0.0000001375","input_cache_read_tiers":[{"max":100001,"min":0,"cost":"0.000000011"},{"min":100001,"cost":"0.000000055"}],"input_cache_write_tiers":[{"max":100001,"min":0,"cost":"0.0000001375"},{"min":100001,"cost":"0.0000006875"}]},"us":{"input":"0.00000011","output":"0.00000055","input_tiers":[{"max":100001,"min":0,"cost":"0.00000011"},{"min":100001,"cost":"0.00000055"}],"output_tiers":[{"max":100001,"min":0,"cost":"0.00000055"},{"min":100001,"cost":"0.00000275"}],"input_cache_read":"0.000000011","input_cache_write":"0.0000001375","input_cache_read_tiers":[{"max":100001,"min":0,"cost":"0.000000011"},{"min":100001,"cost":"0.000000055"}],"input_cache_write_tiers":[{"max":100001,"min":0,"cost":"0.0000001375"},{"min":100001,"cost":"0.0000006875"}]}},"web_search":"10","input_tiers":[{"max":100001,"min":0,"cost":"0.0000001"},{"min":100001,"cost":"0.0000005"}],"output_tiers":[{"max":100001,"min":0,"cost":"0.0000005"},{"min":100001,"cost":"0.0000025"}],"input_cache_read":"0.00000001","input_cache_write":"0.000000125","input_cache_read_tiers":[{"max":100001,"min":0,"cost":"0.00000001"},{"min":100001,"cost":"0.00000005"}],"input_cache_write_tiers":[{"max":100001,"min":0,"cost":"0.000000125"},{"min":100001,"cost":"0.000000625"}]}`

## vercel · anthropic/claude-opus-4.6

**公开目录**　text、image、pdf → text。上下文 1000000，最大输出 128000。

渠道限制与标记　`{"regions":["eu","us"],"supported_specifications":["v2","v3","v4"],"tags":["tool-use","reasoning","vision","file-input","explicit-caching","web-search","structured-output"]}`

支持参数　max_tokens、temperature、stop、tools、tool_choice、reasoning、include_reasoning、response_format、structured_outputs

温度　`true`

思考选项　`[{"type":"toggle"},{"type":"effort","values":["none","low","medium","high","max"]},{"type":"budget_tokens"}]`

美元 / 百万 Token 基准　输入 5，输出 25，缓存读 0.5，缓存写 6.25

目录原始费项（原单位）

- `input` `"0.000005"`
- `output` `"0.000025"`
- `input_cache_read` `"0.0000005"`
- `input_cache_write` `"0.00000625"`
- `web_search` `"10"`
- `regional` `{"eu":{"input":"0.0000055","output":"0.0000275","input_cache_read":"0.00000055","input_cache_write":"0.000006875"},"us":{"input":"0.0000055","output":"0.0000275","input_cache_read":"0.00000055","input_cache_write":"0.000006875"}}`

**SQL 预设 v2**　`vercel-claude-opus-4-6` · active · text.generate · text_to_text · [种子所引资料](https://vercel.com/docs/ai/ai-gateway)（2026-11-02）。

输出至多 1，任务查询未声明支持，预计最长 120000 ms。计量策略 `token_io_v1`。

| 参数                        | 类型 / 控件     | 可选值或范围 | 默认   | 模式限定 |
| --------------------------- | --------------- | ------------ | ------ | -------- |
| 最大输出 Token `max_tokens` | integer / input | 1～32768     | `4096` | 未列     |

**仓库参考价**　USD · 2026-11-27 · [原始出处](https://ai-gateway.vercel.sh/v1/models)。官方目录每百万 Token 基准：输入 $5、输出 $25。

种子价目字段　`{"input":"0.000005","output":"0.000025","regional":{"eu":{"input":"0.0000055","output":"0.0000275","input_cache_read":"0.00000055","input_cache_write":"0.000006875"},"us":{"input":"0.0000055","output":"0.0000275","input_cache_read":"0.00000055","input_cache_write":"0.000006875"}},"web_search":"10","input_cache_read":"0.0000005","input_cache_write":"0.00000625"}`

## vercel · anthropic/claude-opus-5.5

**公开目录**　text、image、pdf → text。上下文 1000000，最大输出 128000。

渠道限制与标记　`{"regions":["au","eu","jp","us"],"supported_specifications":["v2","v3","v4"],"tags":["explicit-caching","fast","file-input","reasoning","tool-use","vision","web-search","structured-output"]}`

支持参数　max_tokens、stop、tools、tool_choice、reasoning、include_reasoning、response_format、structured_outputs

温度　`false`

思考选项　`[{"type":"effort","values":["low","medium","high","xhigh","max"]}]`

美元 / 百万 Token 基准　输入 4，输出 20，缓存读 0.2，缓存写 5

目录原始费项（原单位）

- `input` `"0.000004"`
- `output` `"0.00002"`
- `input_cache_read` `"0.0000002"`
- `input_cache_write` `"0.000005"`
- `web_search` `"10"`
- `fast` `{"input":"0.000008","output":"0.00004","input_cache_read":"0.0000004","input_cache_write":"0.00001"}`
- `regional` `{"au":{"input":"0.0000044","output":"0.000022","input_cache_read":"0.00000022","input_cache_write":"0.0000055"},"eu":{"input":"0.0000044","output":"0.000022","input_cache_read":"0.00000022","input_cache_write":"0.0000055"},"jp":{"input":"0.0000044","output":"0.000022","input_cache_read":"0.00000022","input_cache_write":"0.0000055"},"us":{"input":"0.0000044","output":"0.000022","input_cache_read":"0.00000022","input_cache_write":"0.0000055","fast":{"input":"0.0000088","output":"0.000044","input_cache_read":"0.00000044","input_cache_write":"0.000011"}}}`

**SQL 预设 v2**　`vercel-claude-opus-5-5` · active · text.generate · text_to_text · [种子所引资料](https://vercel.com/docs/ai/ai-gateway)（2026-11-02）。

输出至多 1，任务查询未声明支持，预计最长 120000 ms。计量策略 `token_io_v1`。

| 参数                        | 类型 / 控件     | 可选值或范围 | 默认   | 模式限定 |
| --------------------------- | --------------- | ------------ | ------ | -------- |
| 最大输出 Token `max_tokens` | integer / input | 1～32768     | `4096` | 未列     |

**仓库参考价**　USD · 2026-11-27 · [原始出处](https://ai-gateway.vercel.sh/v1/models)。官方目录每百万 Token 基准：输入 $4、输出 $20。

种子价目字段　`{"fast":{"input":"0.000008","output":"0.00004","input_cache_read":"0.0000004","input_cache_write":"0.00001"},"input":"0.000004","output":"0.00002","regional":{"au":{"input":"0.0000044","output":"0.000022","input_cache_read":"0.00000022","input_cache_write":"0.0000055"},"eu":{"input":"0.0000044","output":"0.000022","input_cache_read":"0.00000022","input_cache_write":"0.0000055"},"jp":{"input":"0.0000044","output":"0.000022","input_cache_read":"0.00000022","input_cache_write":"0.0000055"},"us":{"fast":{"input":"0.0000088","output":"0.000044","input_cache_read":"0.00000044","input_cache_write":"0.000011"},"input":"0.0000044","output":"0.000022","input_cache_read":"0.00000022","input_cache_write":"0.0000055"}},"web_search":"10","input_cache_read":"0.0000002","input_cache_write":"0.000005"}`

## vercel · anthropic/claude-sonnet-4.6

**公开目录**　text、image、pdf → text。上下文 1000000，最大输出 128000。

渠道限制与标记　`{"regions":["eu","us"],"supported_specifications":["v2","v3","v4"],"tags":["file-input","reasoning","tool-use","vision","explicit-caching","web-search","structured-output"]}`

支持参数　max_tokens、temperature、stop、tools、tool_choice、reasoning、include_reasoning、response_format、structured_outputs

温度　`true`

思考选项　`[{"type":"toggle"},{"type":"effort","values":["none","low","medium","high","max"]},{"type":"budget_tokens"}]`

美元 / 百万 Token 基准　输入 3，输出 15，缓存读 0.3，缓存写 3.75

目录原始费项（原单位）

- `input` `"0.000003"`
- `output` `"0.000015"`
- `input_cache_read` `"0.0000003"`
- `input_cache_write` `"0.00000375"`
- `web_search` `"10"`
- `regional` `{"eu":{"input":"0.0000033","output":"0.0000165","input_cache_read":"0.00000033","input_cache_write":"0.000004125"},"us":{"input":"0.0000033","output":"0.0000165","input_cache_read":"0.00000033","input_cache_write":"0.000004125"}}`

**SQL 预设 v2**　`vercel-claude-sonnet-4-6` · active · text.generate · text_to_text · [种子所引资料](https://vercel.com/docs/ai/ai-gateway)（2026-11-02）。

输出至多 1，任务查询未声明支持，预计最长 120000 ms。计量策略 `token_io_v1`。

| 参数                        | 类型 / 控件     | 可选值或范围 | 默认   | 模式限定 |
| --------------------------- | --------------- | ------------ | ------ | -------- |
| 最大输出 Token `max_tokens` | integer / input | 1～32768     | `4096` | 未列     |

**仓库参考价**　USD · 2026-11-27 · [原始出处](https://ai-gateway.vercel.sh/v1/models)。官方目录每百万 Token 基准：输入 $3、输出 $15。

种子价目字段　`{"input":"0.000003","output":"0.000015","regional":{"eu":{"input":"0.0000033","output":"0.0000165","input_cache_read":"0.00000033","input_cache_write":"0.000004125"},"us":{"input":"0.0000033","output":"0.0000165","input_cache_read":"0.00000033","input_cache_write":"0.000004125"}},"web_search":"10","input_cache_read":"0.0000003","input_cache_write":"0.00000375"}`

## vercel · anthropic/claude-sonnet-5.5

**公开目录**　text、image、pdf → text。上下文 1000000，最大输出 128000。

渠道限制与标记　`{"regions":["au","eu","us"],"supported_specifications":["v2","v3","v4"],"tags":["explicit-caching","file-input","reasoning","tool-use","vision","web-search","structured-output"]}`

支持参数　max_tokens、stop、tools、tool_choice、reasoning、include_reasoning、response_format、structured_outputs

温度　`false`

思考选项　`[{"type":"effort","values":["low","medium","high","xhigh","max"]}]`

美元 / 百万 Token 基准　输入 2，输出 10，缓存读 0.1，缓存写 2.5

目录原始费项（原单位）

- `input` `"0.000002"`
- `output` `"0.00001"`
- `input_cache_read` `"0.0000001"`
- `input_cache_write` `"0.0000025"`
- `web_search` `"10"`
- `regional` `{"au":{"input":"0.0000022","output":"0.000011","input_cache_read":"0.00000011","input_cache_write":"0.00000275"},"eu":{"input":"0.0000022","output":"0.000011","input_cache_read":"0.00000011","input_cache_write":"0.00000275"},"us":{"input":"0.0000022","output":"0.000011","input_cache_read":"0.00000011","input_cache_write":"0.00000275"}}`

**SQL 预设 v2**　`vercel-claude-sonnet-5-5` · active · text.generate · text_to_text · [种子所引资料](https://vercel.com/docs/ai/ai-gateway)（2026-11-02）。

输出至多 1，任务查询未声明支持，预计最长 120000 ms。计量策略 `token_io_v1`。

| 参数                        | 类型 / 控件     | 可选值或范围 | 默认   | 模式限定 |
| --------------------------- | --------------- | ------------ | ------ | -------- |
| 最大输出 Token `max_tokens` | integer / input | 1～32768     | `4096` | 未列     |

**仓库参考价**　USD · 2026-11-27 · [原始出处](https://ai-gateway.vercel.sh/v1/models)。官方目录每百万 Token 基准：输入 $2、输出 $10。

种子价目字段　`{"input":"0.000002","output":"0.00001","regional":{"au":{"input":"0.0000022","output":"0.000011","input_cache_read":"0.00000011","input_cache_write":"0.00000275"},"eu":{"input":"0.0000022","output":"0.000011","input_cache_read":"0.00000011","input_cache_write":"0.00000275"},"us":{"input":"0.0000022","output":"0.000011","input_cache_read":"0.00000011","input_cache_write":"0.00000275"}},"web_search":"10","input_cache_read":"0.0000001","input_cache_write":"0.0000025"}`

## vercel · google/gemini-2.5-flash

**公开目录**　text、image、pdf → text。上下文 1000000，最大输出 65535。

渠道限制与标记　`{"regions":["eu","us"],"supported_specifications":["v2","v3","v4"],"tags":["file-input","reasoning","tool-use","vision","web-search","implicit-caching","structured-output"]}`

支持参数　max_tokens、temperature、stop、tools、tool_choice、reasoning、include_reasoning、response_format、structured_outputs

温度　`true`

思考选项　`[{"type":"toggle"},{"type":"effort","values":["none","low","medium","high"]},{"type":"budget_tokens"}]`

美元 / 百万 Token 基准　输入 0.3，输出 2.5，缓存读 0.03

目录原始费项（原单位）

- `input` `"0.0000003"`
- `output` `"0.0000025"`
- `input_cache_read` `"0.00000003"`
- `web_search` `"35"`
- `maps_search` `"25"`
- `audio_input_token_cost` `"0.000001"`
- `service_tiers` `{"priority":{"input":"0.00000054","output":"0.0000045","input_cache_read":"0.000000054"},"flex":{"input":"0.00000015","output":"0.00000125"}}`
- `regional` `{"eu":{"input":"0.0000003","output":"0.0000025","input_cache_read":"0.00000003"},"us":{"input":"0.0000003","output":"0.0000025","input_cache_read":"0.00000003"}}`

**SQL 预设 v2**　`vercel-gemini-2-5-flash` · active · text.generate · text_to_text · [种子所引资料](https://vercel.com/docs/ai/ai-gateway)（2026-11-02）。

输出至多 1，任务查询未声明支持，预计最长 120000 ms。计量策略 `token_io_v1`。

| 参数                        | 类型 / 控件     | 可选值或范围 | 默认   | 模式限定 |
| --------------------------- | --------------- | ------------ | ------ | -------- |
| 最大输出 Token `max_tokens` | integer / input | 1～32768     | `4096` | 未列     |

**仓库参考价**　USD · 2026-11-27 · [原始出处](https://ai-gateway.vercel.sh/v1/models)。官方目录每百万 Token 基准：输入 $0.3、输出 $2.5。

种子价目字段　`{"input":"0.0000003","output":"0.0000025","regional":{"eu":{"input":"0.0000003","output":"0.0000025","input_cache_read":"0.00000003"},"us":{"input":"0.0000003","output":"0.0000025","input_cache_read":"0.00000003"}},"web_search":"35","maps_search":"25","service_tiers":{"flex":{"input":"0.00000015","output":"0.00000125"},"priority":{"input":"0.00000054","output":"0.0000045","input_cache_read":"0.000000054"}},"input_cache_read":"0.00000003","audio_input_token_cost":"0.000001"}`

## vercel · google/gemini-2.5-pro

**公开目录**　text、image、pdf → text。上下文 1048576，最大输出 65535。

渠道限制与标记　`{"regions":["eu","us"],"supported_specifications":["v2","v3","v4"],"tags":["file-input","reasoning","tool-use","vision","web-search","implicit-caching","structured-output"]}`

支持参数　max_tokens、temperature、stop、tools、tool_choice、reasoning、include_reasoning、response_format、structured_outputs

温度　`true`

思考选项　`[{"type":"effort","values":["low","medium","high"]},{"type":"budget_tokens","min":128}]`

美元 / 百万 Token 基准　输入 1.25，输出 10，缓存读 0.125

目录原始费项（原单位）

- `input` `"0.00000125"`
- `input_tiers` `[{"cost":"0.00000125","min":0,"max":200001},{"cost":"0.0000025","min":200001}]`
- `output` `"0.00001"`
- `output_tiers` `[{"cost":"0.00001","min":0,"max":200001},{"cost":"0.000015","min":200001}]`
- `input_cache_read` `"0.000000125"`
- `input_cache_read_tiers` `[{"cost":"0.000000125","min":0,"max":200001},{"cost":"0.00000025","min":200001}]`
- `web_search` `"35"`
- `maps_search` `"25"`
- `service_tiers` `{"priority":{"input":"0.00000225","output":"0.000018","input_cache_read":"0.000000225","long_context":{"threshold":200001,"input":"0.0000045","output":"0.000027","input_cache_read":"0.00000045"}},"flex":{"input":"0.000000625","output":"0.000005","long_context":{"threshold":200001,"input":"0.00000125","output":"0.0000075"}}}`
- `regional` `{"eu":{"input":"0.00000125","input_tiers":[{"cost":"0.00000125","min":0,"max":200001},{"cost":"0.0000025","min":200001}],"output":"0.00001","output_tiers":[{"cost":"0.00001","min":0,"max":200001},{"cost":"0.000015","min":200001}],"input_cache_read":"0.000000125","input_cache_read_tiers":[{"cost":"0.000000125","min":0,"max":200001},{"cost":"0.00000025","min":200001}]},"us":{"input":"0.00000125","input_tiers":[{"cost":"0.00000125","min":0,"max":200001},{"cost":"0.0000025","min":200001}],"output":"0.00001","output_tiers":[{"cost":"0.00001","min":0,"max":200001},{"cost":"0.000015","min":200001}],"input_cache_read":"0.000000125","input_cache_read_tiers":[{"cost":"0.000000125","min":0,"max":200001},{"cost":"0.00000025","min":200001}]}}`

**SQL 预设 v2**　`vercel-gemini-2-5-pro` · active · text.generate · text_to_text · [种子所引资料](https://vercel.com/docs/ai/ai-gateway)（2026-11-02）。

输出至多 1，任务查询未声明支持，预计最长 120000 ms。计量策略 `token_io_v1`。

| 参数                        | 类型 / 控件     | 可选值或范围 | 默认   | 模式限定 |
| --------------------------- | --------------- | ------------ | ------ | -------- |
| 最大输出 Token `max_tokens` | integer / input | 1～32768     | `4096` | 未列     |

**仓库参考价**　USD · 2026-11-27 · [原始出处](https://ai-gateway.vercel.sh/v1/models)。官方目录每百万 Token 基准：输入 $1.25、输出 $10。

种子价目字段　`{"input":"0.00000125","output":"0.00001","regional":{"eu":{"input":"0.00000125","output":"0.00001","input_tiers":[{"max":200001,"min":0,"cost":"0.00000125"},{"min":200001,"cost":"0.0000025"}],"output_tiers":[{"max":200001,"min":0,"cost":"0.00001"},{"min":200001,"cost":"0.000015"}],"input_cache_read":"0.000000125","input_cache_read_tiers":[{"max":200001,"min":0,"cost":"0.000000125"},{"min":200001,"cost":"0.00000025"}]},"us":{"input":"0.00000125","output":"0.00001","input_tiers":[{"max":200001,"min":0,"cost":"0.00000125"},{"min":200001,"cost":"0.0000025"}],"output_tiers":[{"max":200001,"min":0,"cost":"0.00001"},{"min":200001,"cost":"0.000015"}],"input_cache_read":"0.000000125","input_cache_read_tiers":[{"max":200001,"min":0,"cost":"0.000000125"},{"min":200001,"cost":"0.00000025"}]}},"web_search":"35","input_tiers":[{"max":200001,"min":0,"cost":"0.00000125"},{"min":200001,"cost":"0.0000025"}],"maps_search":"25","output_tiers":[{"max":200001,"min":0,"cost":"0.00001"},{"min":200001,"cost":"0.000015"}],"service_tiers":{"flex":{"input":"0.000000625","output":"0.000005","long_context":{"input":"0.00000125","output":"0.0000075","threshold":200001}},"priority":{"input":"0.00000225","output":"0.000018","long_context":{"input":"0.0000045","output":"0.000027","threshold":200001,"input_cache_read":"0.00000045"},"input_cache_read":"0.000000225"}},"input_cache_read":"0.000000125","input_cache_read_tiers":[{"max":200001,"min":0,"cost":"0.000000125"},{"min":200001,"cost":"0.00000025"}]}`

## vercel · google/gemini-3.1-flash-image

**公开目录**　text、image → text、image。上下文 131072，最大输出 32768。

渠道限制与标记　`{"regions":["eu","us"],"supported_specifications":["v2","v3","v4"],"tags":["image-generation","implicit-caching","reasoning","vision","web-search","structured-output"]}`

支持参数　max_tokens、temperature、stop、reasoning、include_reasoning、response_format、structured_outputs

温度　`true`

思考选项　`[{"type":"toggle"},{"type":"effort","values":["minimal","high"]}]`

目录原始费项（原单位）

- `input` `"0.0000005"`
- `output` `"0.000003"`
- `input_cache_read` `"0.00000005"`
- `image_dimension_quality_pricing` `[{"size":"512","cost":"0.045"},{"size":"1K","cost":"0.067"},{"size":"2K","cost":"0.101"},{"size":"4K","cost":"0.151"},{"size":"default","cost":"0.067"}]`
- `web_search` `"14"`
- `maps_search` `"14"`
- `regional` `{"eu":{"input":"0.00000055","output":"0.0000033","input_cache_read":"0.000000055"},"us":{"input":"0.00000055","output":"0.0000033","input_cache_read":"0.000000055"}}`

**SQL 预设 v2**　`vercel-gemini-image` · active · image.generate · text2image · [种子所引资料](https://vercel.com/docs/ai/ai-gateway)（2026-11-02）。

输出至多 1，任务查询未声明支持，预计最长 120000 ms。计量策略 `image_token_buckets_v1`。

版本 1 的模式或参数存在差异，旧任务须按原版本恢复。

预设未列可调参数，需核对上游必填项与驱动固定值。

**仓库参考价**　USD · 2026-11-27 · [原始出处](https://vercel.com/ai-gateway/models/google/gemini-3.1-flash-image)。图像规格 512 / 1K / 2K / 4K：$0.045 / $0.067 / $0.101 / $0.151，按 AI Gateway 原生成账单结算。。

种子价目字段　`{"input":"0.0000005","output":"0.000003","regional":{"eu":{"input":"0.00000055","output":"0.0000033","input_cache_read":"0.000000055"},"us":{"input":"0.00000055","output":"0.0000033","input_cache_read":"0.000000055"}},"web_search":"14","maps_search":"14","input_cache_read":"0.00000005","image_estimate_micros":{"":{"":67200},"1024x1024":{"":67200},"1024x1536":{"":67200},"1536x1024":{"":67200}},"image_dimension_quality_pricing":[{"cost":"0.045","size":"512"},{"cost":"0.067","size":"1K"},{"cost":"0.101","size":"2K"},{"cost":"0.151","size":"4K"},{"cost":"0.067","size":"default"}]}`

## vercel · google/gemini-3.7-flash

**公开目录**　text、image、pdf、video → text。上下文 1000000，最大输出 65535。

渠道限制与标记　`{"regions":["eu","us"],"supported_specifications":["v2","v3","v4"],"tags":["reasoning","file-input","vision","tool-use","web-search","implicit-caching","video-input","structured-output"]}`

支持参数　max_tokens、temperature、stop、tools、tool_choice、reasoning、include_reasoning、response_format、structured_outputs

温度　`true`

思考选项　`[{"type":"effort","values":["low","medium","high"]}]`

弃用　`1801112700000`

美元 / 百万 Token 基准　输入 0.75，输出 3.75，缓存读 0.075

目录原始费项（原单位）

- `input` `"0.00000075"`
- `output` `"0.00000375"`
- `input_cache_read` `"0.000000075"`
- `web_search` `"14"`
- `maps_search` `"14"`
- `service_tiers` `{"flex":{"input":"0.000000375","output":"0.000001875","input_cache_read":"0.0000000375"},"priority":{"input":"0.00000135","output":"0.00000675","input_cache_read":"0.000000135"}}`
- `regional` `{"eu":{"input":"0.000000825","output":"0.000004125","input_cache_read":"0.0000000825"},"us":{"input":"0.000000825","output":"0.000004125","input_cache_read":"0.0000000825"}}`

**SQL 预设 v2**　`vercel-gemini-3-7-flash` · active · text.generate · text_to_text · [种子所引资料](https://vercel.com/docs/ai/ai-gateway)（2026-11-02）。

输出至多 1，任务查询未声明支持，预计最长 120000 ms。计量策略 `token_io_v1`。

| 参数                        | 类型 / 控件     | 可选值或范围 | 默认   | 模式限定 |
| --------------------------- | --------------- | ------------ | ------ | -------- |
| 最大输出 Token `max_tokens` | integer / input | 1～32768     | `4096` | 未列     |

**仓库参考价**　USD · 2026-11-27 · [原始出处](https://ai-gateway.vercel.sh/v1/models)。官方目录每百万 Token 基准：输入 $0.75、输出 $3.75。

种子价目字段　`{"input":"0.00000075","output":"0.00000375","regional":{"eu":{"input":"0.000000825","output":"0.000004125","input_cache_read":"0.0000000825"},"us":{"input":"0.000000825","output":"0.000004125","input_cache_read":"0.0000000825"}},"web_search":"14","maps_search":"14","service_tiers":{"flex":{"input":"0.000000375","output":"0.000001875","input_cache_read":"0.0000000375"},"priority":{"input":"0.00000135","output":"0.00000675","input_cache_read":"0.000000135"}},"input_cache_read":"0.000000075"}`

## vercel · google/gemini-3.8-flash

**公开目录**　text、image、pdf、video → text。上下文 1000000，最大输出 65535。

渠道限制与标记　`{"regions":["eu","us"],"supported_specifications":["v2","v3","v4"],"tags":["reasoning","file-input","vision","tool-use","web-search","implicit-caching","video-input","structured-output"]}`

支持参数　max_tokens、temperature、stop、tools、tool_choice、reasoning、include_reasoning、response_format、structured_outputs

温度　`true`

思考选项　`[{"type":"effort","values":["low","medium","high"]}]`

美元 / 百万 Token 基准　输入 0.75，输出 3.75，缓存读 0.075

目录原始费项（原单位）

- `input` `"0.00000075"`
- `output` `"0.00000375"`
- `input_cache_read` `"0.000000075"`
- `web_search` `"14"`
- `maps_search` `"14"`
- `service_tiers` `{"flex":{"input":"0.000000375","output":"0.000001875","input_cache_read":"0.0000000375"},"priority":{"input":"0.00000135","output":"0.00000675","input_cache_read":"0.000000135"}}`
- `regional` `{"eu":{"input":"0.000000825","output":"0.000004125","input_cache_read":"0.0000000825"},"us":{"input":"0.000000825","output":"0.000004125","input_cache_read":"0.0000000825"}}`

**SQL 预设 v2**　`vercel-gemini-3-8-flash` · active · text.generate · text_to_text · [种子所引资料](https://vercel.com/docs/ai/ai-gateway)（2026-11-02）。

输出至多 1，任务查询未声明支持，预计最长 120000 ms。计量策略 `token_io_v1`。

| 参数                        | 类型 / 控件     | 可选值或范围 | 默认   | 模式限定 |
| --------------------------- | --------------- | ------------ | ------ | -------- |
| 最大输出 Token `max_tokens` | integer / input | 1～32768     | `4096` | 未列     |

**仓库参考价**　USD · 2026-11-27 · [原始出处](https://ai-gateway.vercel.sh/v1/models)。官方目录每百万 Token 基准：输入 $0.75、输出 $3.75。

种子价目字段　`{"input":"0.00000075","output":"0.00000375","regional":{"eu":{"input":"0.000000825","output":"0.000004125","input_cache_read":"0.0000000825"},"us":{"input":"0.000000825","output":"0.000004125","input_cache_read":"0.0000000825"}},"web_search":"14","maps_search":"14","service_tiers":{"flex":{"input":"0.000000375","output":"0.000001875","input_cache_read":"0.0000000375"},"priority":{"input":"0.00000135","output":"0.00000675","input_cache_read":"0.000000135"}},"input_cache_read":"0.000000075"}`

## vercel · google/gemini-4-argon

**公开目录**　text、image、pdf、video → text。上下文 1000000，最大输出 1000000。

渠道限制与标记　`{"regions":["eu","us"],"supported_specifications":["v2","v3","v4"],"tags":["reasoning","file-input","vision","tool-use","web-search","implicit-caching","video-input","structured-output"]}`

支持参数　max_tokens、temperature、stop、tools、tool_choice、reasoning、include_reasoning、response_format、structured_outputs

温度　`true`

思考选项　`[{"type":"effort","values":["low","medium","high"]}]`

美元 / 百万 Token 基准　输入 4，输出 20，缓存读 0.2

目录原始费项（原单位）

- `input` `"0.000004"`
- `output` `"0.00002"`
- `input_cache_read` `"0.0000002"`
- `web_search` `"14"`
- `maps_search` `"14"`
- `service_tiers` `{"priority":{"input":"0.0000072","output":"0.000036","input_cache_read":"0.00000036"}}`
- `regional` `{"eu":{"input":"0.0000044","output":"0.000022","input_cache_read":"0.00000022"},"us":{"input":"0.0000044","output":"0.000022","input_cache_read":"0.00000022"}}`

**SQL 预设 v2**　`vercel-gemini-4-argon` · active · text.generate · text_to_text · [种子所引资料](https://vercel.com/docs/ai/ai-gateway)（2026-11-02）。

输出至多 1，任务查询未声明支持，预计最长 120000 ms。计量策略 `token_io_v1`。

| 参数                        | 类型 / 控件     | 可选值或范围 | 默认   | 模式限定 |
| --------------------------- | --------------- | ------------ | ------ | -------- |
| 最大输出 Token `max_tokens` | integer / input | 1～32768     | `4096` | 未列     |

**仓库参考价**　USD · 2026-11-27 · [原始出处](https://ai-gateway.vercel.sh/v1/models)。官方目录每百万 Token 基准：输入 $2、输出 $10。

种子价目字段　`{"input":"0.000002","output":"0.00001","regional":{"eu":{"input":"0.0000022","output":"0.000011","input_cache_read":"0.00000011"},"us":{"input":"0.0000022","output":"0.000011","input_cache_read":"0.00000011"}},"web_search":"14","maps_search":"14","service_tiers":{"priority":{"input":"0.0000036","output":"0.000018","input_cache_read":"0.00000018"}},"input_cache_read":"0.0000001"}`

## vercel · openai/gpt-4o

**公开目录**　text、image、pdf → text。上下文 128000，最大输出 16384。

渠道限制与标记　`{"regions":["eu","us"],"supported_specifications":["v2","v3","v4"],"tags":["file-input","implicit-caching","tool-use","vision","web-search","structured-output","fast"]}`

支持参数　max_tokens、temperature、stop、tools、tool_choice、response_format、structured_outputs

温度　`true`

美元 / 百万 Token 基准　输入 2.5，输出 10，缓存读 1.25

目录原始费项（原单位）

- `input` `"0.0000025"`
- `output` `"0.00001"`
- `input_cache_read` `"0.00000125"`
- `web_search` `"10"`
- `service_tiers` `{"priority":{"input":"0.00000425","output":"0.000017","input_cache_read":"0.000002125"}}`
- `fast` `{"input":"0.00000425","output":"0.000017","input_cache_read":"0.000002125"}`
- `regional` `{"eu":{"input":"0.0000025","output":"0.00001","input_cache_read":"0.00000125"},"us":{"input":"0.0000025","output":"0.00001","input_cache_read":"0.00000125"}}`

**Go 候选**　`Protocol: OpenAIChat`，`ContextWindow: 128000`，`MaxOutputTokens: 16384`，`InputModalities: {"text", "image"}`，`SupportsTools: true`，`SupportsStreaming: true`。

**SQL 预设 v2**　`vercel-gpt-4o` · active · text.generate · text_to_text · [种子所引资料](https://vercel.com/docs/ai/ai-gateway)（2026-11-02）。

输出至多 1，任务查询未声明支持，预计最长 120000 ms。计量策略 `token_io_v1`。

| 参数                        | 类型 / 控件     | 可选值或范围 | 默认   | 模式限定 |
| --------------------------- | --------------- | ------------ | ------ | -------- |
| 最大输出 Token `max_tokens` | integer / input | 1～32768     | `4096` | 未列     |

**仓库参考价**　USD · 2026-11-27 · [原始出处](https://ai-gateway.vercel.sh/v1/models)。官方目录每百万 Token 基准：输入 $2.5、输出 $10。

种子价目字段　`{"fast":{"input":"0.00000425","output":"0.000017","input_cache_read":"0.000002125"},"input":"0.0000025","output":"0.00001","regional":{"eu":{"input":"0.0000025","output":"0.00001","input_cache_read":"0.00000125"},"us":{"input":"0.0000025","output":"0.00001","input_cache_read":"0.00000125"}},"web_search":"10","service_tiers":{"priority":{"input":"0.00000425","output":"0.000017","input_cache_read":"0.000002125"}},"input_cache_read":"0.00000125"}`

## vercel · openai/gpt-5.4

**公开目录**　text、image、pdf → text。上下文 1050000，最大输出 128000。

渠道限制与标记　`{"regions":["us"],"supported_specifications":["v2","v3","v4"],"tags":["file-input","implicit-caching","reasoning","tool-use","vision","web-search","structured-output","websocket-realtime","fast"]}`

支持参数　max_tokens、temperature、stop、tools、tool_choice、reasoning、include_reasoning、response_format、structured_outputs

温度　`true`

思考选项　`[{"type":"toggle"},{"type":"effort","values":["none","low","medium","high","xhigh"]}]`

美元 / 百万 Token 基准　输入 2.5，输出 15，缓存读 0.25

目录原始费项（原单位）

- `input` `"0.0000025"`
- `input_tiers` `[{"cost":"0.0000025","min":0,"max":272000},{"cost":"0.000005","min":272000}]`
- `output` `"0.000015"`
- `output_tiers` `[{"cost":"0.000015","min":0,"max":272000},{"cost":"0.0000225","min":272000}]`
- `input_cache_read` `"0.00000025"`
- `input_cache_read_tiers` `[{"cost":"0.00000025","min":0,"max":272000},{"cost":"0.0000005","min":272000}]`
- `web_search` `"10"`
- `service_tiers` `{"priority":{"input":"0.000005","output":"0.00003","input_cache_read":"0.0000005"},"flex":{"input":"0.00000125","output":"0.0000075","input_cache_read":"0.00000013","long_context":{"threshold":272000,"input":"0.0000025","output":"0.00001125","input_cache_read":"0.00000025"}}}`
- `fast` `{"input":"0.000005","output":"0.00003","input_cache_read":"0.0000005"}`
- `regional` `{"us":{"input":"0.00000275","input_tiers":[{"cost":"0.00000275","min":0,"max":272000},{"cost":"0.0000055","min":272000}],"output":"0.0000165","output_tiers":[{"cost":"0.0000165","min":0,"max":272000},{"cost":"0.00002475","min":272000}],"input_cache_read":"0.000000275","input_cache_read_tiers":[{"cost":"0.000000275","min":0,"max":272000},{"cost":"0.00000055","min":272000}],"fast":{"input":"0.0000055","output":"0.000033","input_cache_read":"0.00000055"}}}`

**SQL 预设 v2**　`vercel-gpt-5-4` · active · text.generate · text_to_text · [种子所引资料](https://vercel.com/docs/ai/ai-gateway)（2026-11-02）。

输出至多 1，任务查询未声明支持，预计最长 120000 ms。计量策略 `token_io_v1`。

| 参数                        | 类型 / 控件     | 可选值或范围 | 默认   | 模式限定 |
| --------------------------- | --------------- | ------------ | ------ | -------- |
| 最大输出 Token `max_tokens` | integer / input | 1～32768     | `4096` | 未列     |

**仓库参考价**　USD · 2026-11-27 · [原始出处](https://ai-gateway.vercel.sh/v1/models)。官方目录每百万 Token 基准：输入 $2.5、输出 $15。

种子价目字段　`{"fast":{"input":"0.000005","output":"0.00003","input_cache_read":"0.0000005"},"input":"0.0000025","output":"0.000015","regional":{"us":{"fast":{"input":"0.0000055","output":"0.000033","input_cache_read":"0.00000055"},"input":"0.00000275","output":"0.0000165","input_tiers":[{"max":272000,"min":0,"cost":"0.00000275"},{"min":272000,"cost":"0.0000055"}],"output_tiers":[{"max":272000,"min":0,"cost":"0.0000165"},{"min":272000,"cost":"0.00002475"}],"input_cache_read":"0.000000275","input_cache_read_tiers":[{"max":272000,"min":0,"cost":"0.000000275"},{"min":272000,"cost":"0.00000055"}]}},"web_search":"10","input_tiers":[{"max":272000,"min":0,"cost":"0.0000025"},{"min":272000,"cost":"0.000005"}],"output_tiers":[{"max":272000,"min":0,"cost":"0.000015"},{"min":272000,"cost":"0.0000225"}],"service_tiers":{"flex":{"input":"0.00000125","output":"0.0000075","long_context":{"input":"0.0000025","output":"0.00001125","threshold":272000,"input_cache_read":"0.00000025"},"input_cache_read":"0.00000013"},"priority":{"input":"0.000005","output":"0.00003","input_cache_read":"0.0000005"}},"input_cache_read":"0.00000025","input_cache_read_tiers":[{"max":272000,"min":0,"cost":"0.00000025"},{"min":272000,"cost":"0.0000005"}]}`

## vercel · openai/gpt-6.1-sol

**公开目录**　text、image、pdf → text。上下文 1050000，最大输出 128000。

渠道限制与标记　`{"regions":["eu","us"],"supported_specifications":["v2","v3","v4"],"tags":["explicit-caching","file-input","implicit-caching","reasoning","structured-output","tool-use","vision","web-search","fast"]}`

支持参数　max_tokens、temperature、stop、tools、tool_choice、reasoning、include_reasoning、response_format、structured_outputs

温度　`true`

思考选项　`[{"type":"effort","values":["low","medium","high","xhigh","max"]}]`

美元 / 百万 Token 基准　输入 2，输出 10，缓存读 0.1，缓存写 2.5

目录原始费项（原单位）

- `input` `"0.000002"`
- `input_tiers` `[{"cost":"0.000002","min":0,"max":272001},{"cost":"0.000004","min":272001}]`
- `output` `"0.00001"`
- `output_tiers` `[{"cost":"0.00001","min":0,"max":272001},{"cost":"0.000015","min":272001}]`
- `input_cache_read` `"0.0000001"`
- `input_cache_read_tiers` `[{"cost":"0.0000001","min":0,"max":272001},{"cost":"0.0000002","min":272001}]`
- `input_cache_write` `"0.0000025"`
- `input_cache_write_tiers` `[{"cost":"0.0000025","min":0,"max":272001},{"cost":"0.000005","min":272001}]`
- `web_search` `"10"`
- `service_tiers` `{"flex":{"input":"0.000001","output":"0.000005","input_cache_read":"0.00000005","long_context":{"threshold":272001,"input":"0.000002","output":"0.0000075","input_cache_read":"0.0000001"}},"priority":{"input":"0.000004","output":"0.00002","input_cache_read":"0.0000002","long_context":{"threshold":272001,"input":"0.000008","output":"0.00003","input_cache_read":"0.0000004"}},"ultrafast":{"input":"0.000012","output":"0.00006","input_cache_read":"0.0000006","long_context":{"threshold":272001,"input":"0.000024","output":"0.00009","input_cache_read":"0.0000012"}}}`
- `fast` `{"input":"0.000004","input_tiers":[{"cost":"0.000004","min":0,"max":272001},{"cost":"0.000008","min":272001}],"output":"0.00002","output_tiers":[{"cost":"0.00002","min":0,"max":272001},{"cost":"0.00003","min":272001}],"input_cache_read":"0.0000002","input_cache_read_tiers":[{"cost":"0.0000002","min":0,"max":272001},{"cost":"0.0000004","min":272001}],"input_cache_write":"0.000005","input_cache_write_tiers":[{"cost":"0.000005","min":0,"max":272001},{"cost":"0.00001","min":272001}]}`
- `regional` `{"eu":{"input":"0.0000022","input_tiers":[{"cost":"0.0000022","min":0,"max":272001},{"cost":"0.0000044","min":272001}],"output":"0.000011","output_tiers":[{"cost":"0.000011","min":0,"max":272001},{"cost":"0.0000165","min":272001}],"input_cache_read":"0.00000011","input_cache_read_tiers":[{"cost":"0.00000011","min":0,"max":272001},{"cost":"0.00000022","min":272001}],"input_cache_write":"0.00000275","input_cache_write_tiers":[{"cost":"0.00000275","min":0,"max":272001},{"cost":"0.0000055","min":272001}],"fast":{"input":"0.0000044","input_tiers":[{"cost":"0.0000044","min":0,"max":272001},{"cost":"0.0000088","min":272001}],"output":"0.000022","output_tiers":[{"cost":"0.000022","min":0,"max":272001},{"cost":"0.000033","min":272001}],"input_cache_read":"0.00000022","input_cache_read_tiers":[{"cost":"0.00000022","min":0,"max":272001},{"cost":"0.00000044","min":272001}],"input_cache_write":"0.0000055","input_cache_write_tiers":[{"cost":"0.0000055","min":0,"max":272001},{"cost":"0.000011","min":272001}]}},"us":{"input":"0.0000022","input_tiers":[{"cost":"0.0000022","min":0,"max":272001},{"cost":"0.0000044","min":272001}],"output":"0.000011","output_tiers":[{"cost":"0.000011","min":0,"max":272001},{"cost":"0.0000165","min":272001}],"input_cache_read":"0.00000011","input_cache_read_tiers":[{"cost":"0.00000011","min":0,"max":272001},{"cost":"0.00000022","min":272001}],"input_cache_write":"0.00000275","input_cache_write_tiers":[{"cost":"0.00000275","min":0,"max":272001},{"cost":"0.0000055","min":272001}],"fast":{"input":"0.0000044","input_tiers":[{"cost":"0.0000044","min":0,"max":272001},{"cost":"0.0000088","min":272001}],"output":"0.000022","output_tiers":[{"cost":"0.000022","min":0,"max":272001},{"cost":"0.000033","min":272001}],"input_cache_read":"0.00000022","input_cache_read_tiers":[{"cost":"0.00000022","min":0,"max":272001},{"cost":"0.00000044","min":272001}],"input_cache_write":"0.0000055","input_cache_write_tiers":[{"cost":"0.0000055","min":0,"max":272001},{"cost":"0.000011","min":272001}]}}}`

**SQL 预设 v2**　`vercel-gpt-6-1-sol` · active · text.generate · text_to_text · [种子所引资料](https://vercel.com/docs/ai/ai-gateway)（2026-11-02）。

输出至多 1，任务查询未声明支持，预计最长 120000 ms。计量策略 `token_io_v1`。

| 参数                        | 类型 / 控件     | 可选值或范围 | 默认   | 模式限定 |
| --------------------------- | --------------- | ------------ | ------ | -------- |
| 最大输出 Token `max_tokens` | integer / input | 1～32768     | `4096` | 未列     |

**仓库参考价**　USD · 2026-11-27 · [原始出处](https://ai-gateway.vercel.sh/v1/models)。官方目录每百万 Token 基准：输入 $2、输出 $10。

种子价目字段　`{"fast":{"input":"0.000004","output":"0.00002","input_tiers":[{"max":272001,"min":0,"cost":"0.000004"},{"min":272001,"cost":"0.000008"}],"output_tiers":[{"max":272001,"min":0,"cost":"0.00002"},{"min":272001,"cost":"0.00003"}],"input_cache_read":"0.0000002","input_cache_write":"0.000005","input_cache_read_tiers":[{"max":272001,"min":0,"cost":"0.0000002"},{"min":272001,"cost":"0.0000004"}],"input_cache_write_tiers":[{"max":272001,"min":0,"cost":"0.000005"},{"min":272001,"cost":"0.00001"}]},"input":"0.000002","output":"0.00001","regional":{"eu":{"input":"0.0000022","output":"0.000011","input_tiers":[{"max":272001,"min":0,"cost":"0.0000022"},{"min":272001,"cost":"0.0000044"}],"output_tiers":[{"max":272001,"min":0,"cost":"0.000011"},{"min":272001,"cost":"0.0000165"}],"input_cache_read":"0.00000011","input_cache_write":"0.00000275","input_cache_read_tiers":[{"max":272001,"min":0,"cost":"0.00000011"},{"min":272001,"cost":"0.00000022"}],"input_cache_write_tiers":[{"max":272001,"min":0,"cost":"0.00000275"},{"min":272001,"cost":"0.0000055"}]},"us":{"fast":{"input":"0.0000044","output":"0.000022","input_tiers":[{"max":272001,"min":0,"cost":"0.0000044"},{"min":272001,"cost":"0.0000088"}],"output_tiers":[{"max":272001,"min":0,"cost":"0.000022"},{"min":272001,"cost":"0.000033"}],"input_cache_read":"0.00000022","input_cache_write":"0.0000055","input_cache_read_tiers":[{"max":272001,"min":0,"cost":"0.00000022"},{"min":272001,"cost":"0.00000044"}],"input_cache_write_tiers":[{"max":272001,"min":0,"cost":"0.0000055"},{"min":272001,"cost":"0.000011"}]},"input":"0.0000022","output":"0.000011","input_tiers":[{"max":272001,"min":0,"cost":"0.0000022"},{"min":272001,"cost":"0.0000044"}],"output_tiers":[{"max":272001,"min":0,"cost":"0.000011"},{"min":272001,"cost":"0.0000165"}],"input_cache_read":"0.00000011","input_cache_write":"0.00000275","input_cache_read_tiers":[{"max":272001,"min":0,"cost":"0.00000011"},{"min":272001,"cost":"0.00000022"}],"input_cache_write_tiers":[{"max":272001,"min":0,"cost":"0.00000275"},{"min":272001,"cost":"0.0000055"}]}},"web_search":"10","input_tiers":[{"max":272001,"min":0,"cost":"0.000002"},{"min":272001,"cost":"0.000004"}],"output_tiers":[{"max":272001,"min":0,"cost":"0.00001"},{"min":272001,"cost":"0.000015"}],"service_tiers":{"flex":{"input":"0.000001","output":"0.000005","long_context":{"input":"0.000002","output":"0.0000075","threshold":272001,"input_cache_read":"0.0000001"},"input_cache_read":"0.00000005"},"priority":{"input":"0.000004","output":"0.00002","long_context":{"input":"0.000008","output":"0.00003","threshold":272001,"input_cache_read":"0.0000004"},"input_cache_read":"0.0000002"},"ultrafast":{"input":"0.000012","output":"0.00006","long_context":{"input":"0.000024","output":"0.00009","threshold":272001,"input_cache_read":"0.0000012"},"input_cache_read":"0.0000006"}},"input_cache_read":"0.0000001","input_cache_write":"0.0000025","input_cache_read_tiers":[{"max":272001,"min":0,"cost":"0.0000001"},{"min":272001,"cost":"0.0000002"}],"input_cache_write_tiers":[{"max":272001,"min":0,"cost":"0.0000025"},{"min":272001,"cost":"0.000005"}]}`

## vercel · openai/gpt-6.1-terra

**公开目录**　text、image、pdf → text。上下文 1050000，最大输出 128000。

渠道限制与标记　`{"regions":["eu","us"],"supported_specifications":["v2","v3","v4"],"tags":["explicit-caching","file-input","implicit-caching","reasoning","structured-output","tool-use","vision","web-search","fast"]}`

支持参数　max_tokens、temperature、stop、tools、tool_choice、reasoning、include_reasoning、response_format、structured_outputs

温度　`true`

思考选项　`[{"type":"toggle"},{"type":"effort","values":["none","low","medium","high","xhigh","max"]}]`

美元 / 百万 Token 基准　输入 1，输出 5，缓存读 0.05，缓存写 1.25

目录原始费项（原单位）

- `input` `"0.000001"`
- `input_tiers` `[{"cost":"0.000001","min":0,"max":272001},{"cost":"0.000002","min":272001}]`
- `output` `"0.000005"`
- `output_tiers` `[{"cost":"0.000005","min":0,"max":272001},{"cost":"0.0000075","min":272001}]`
- `input_cache_read` `"0.00000005"`
- `input_cache_read_tiers` `[{"cost":"0.00000005","min":0,"max":272001},{"cost":"0.0000001","min":272001}]`
- `input_cache_write` `"0.00000125"`
- `input_cache_write_tiers` `[{"cost":"0.00000125","min":0,"max":272001},{"cost":"0.0000025","min":272001}]`
- `web_search` `"10"`
- `service_tiers` `{"flex":{"input":"0.0000005","output":"0.0000025","input_cache_read":"0.000000025","long_context":{"threshold":272001,"input":"0.000001","output":"0.00000375","input_cache_read":"0.00000005"}},"priority":{"input":"0.000002","output":"0.00001","input_cache_read":"0.0000001","long_context":{"threshold":272001,"input":"0.000004","output":"0.000015","input_cache_read":"0.0000002"}}}`
- `fast` `{"input":"0.000002","input_tiers":[{"cost":"0.000002","min":0,"max":272001},{"cost":"0.000004","min":272001}],"output":"0.00001","output_tiers":[{"cost":"0.00001","min":0,"max":272001},{"cost":"0.000015","min":272001}],"input_cache_read":"0.0000001","input_cache_read_tiers":[{"cost":"0.0000001","min":0,"max":272001},{"cost":"0.0000002","min":272001}],"input_cache_write":"0.0000025","input_cache_write_tiers":[{"cost":"0.0000025","min":0,"max":272001},{"cost":"0.000005","min":272001}]}`
- `regional` `{"eu":{"input":"0.0000011","input_tiers":[{"cost":"0.0000011","min":0,"max":272001},{"cost":"0.0000022","min":272001}],"output":"0.0000055","output_tiers":[{"cost":"0.0000055","min":0,"max":272001},{"cost":"0.00000825","min":272001}],"input_cache_read":"0.000000055","input_cache_read_tiers":[{"cost":"0.000000055","min":0,"max":272001},{"cost":"0.00000011","min":272001}],"input_cache_write":"0.000001375","input_cache_write_tiers":[{"cost":"0.000001375","min":0,"max":272001},{"cost":"0.00000275","min":272001}],"fast":{"input":"0.0000022","input_tiers":[{"cost":"0.0000022","min":0,"max":272001},{"cost":"0.0000044","min":272001}],"output":"0.000011","output_tiers":[{"cost":"0.000011","min":0,"max":272001},{"cost":"0.0000165","min":272001}],"input_cache_read":"0.00000011","input_cache_read_tiers":[{"cost":"0.00000011","min":0,"max":272001},{"cost":"0.00000022","min":272001}],"input_cache_write":"0.00000275","input_cache_write_tiers":[{"cost":"0.00000275","min":0,"max":272001},{"cost":"0.0000055","min":272001}]}},"us":{"input":"0.0000011","input_tiers":[{"cost":"0.0000011","min":0,"max":272001},{"cost":"0.0000022","min":272001}],"output":"0.0000055","output_tiers":[{"cost":"0.0000055","min":0,"max":272001},{"cost":"0.00000825","min":272001}],"input_cache_read":"0.000000055","input_cache_read_tiers":[{"cost":"0.000000055","min":0,"max":272001},{"cost":"0.00000011","min":272001}],"input_cache_write":"0.000001375","input_cache_write_tiers":[{"cost":"0.000001375","min":0,"max":272001},{"cost":"0.00000275","min":272001}],"fast":{"input":"0.0000022","input_tiers":[{"cost":"0.0000022","min":0,"max":272001},{"cost":"0.0000044","min":272001}],"output":"0.000011","output_tiers":[{"cost":"0.000011","min":0,"max":272001},{"cost":"0.0000165","min":272001}],"input_cache_read":"0.00000011","input_cache_read_tiers":[{"cost":"0.00000011","min":0,"max":272001},{"cost":"0.00000022","min":272001}],"input_cache_write":"0.00000275","input_cache_write_tiers":[{"cost":"0.00000275","min":0,"max":272001},{"cost":"0.0000055","min":272001}]}}}`

**SQL 预设 v2**　`vercel-gpt-6-1-terra` · active · text.generate · text_to_text · [种子所引资料](https://vercel.com/docs/ai/ai-gateway)（2026-11-02）。

输出至多 1，任务查询未声明支持，预计最长 120000 ms。计量策略 `token_io_v1`。

| 参数                        | 类型 / 控件     | 可选值或范围 | 默认   | 模式限定 |
| --------------------------- | --------------- | ------------ | ------ | -------- |
| 最大输出 Token `max_tokens` | integer / input | 1～32768     | `4096` | 未列     |

**仓库参考价**　USD · 2026-11-27 · [原始出处](https://ai-gateway.vercel.sh/v1/models)。官方目录每百万 Token 基准：输入 $1、输出 $5。

种子价目字段　`{"fast":{"input":"0.000002","output":"0.00001","input_tiers":[{"max":272001,"min":0,"cost":"0.000002"},{"min":272001,"cost":"0.000004"}],"output_tiers":[{"max":272001,"min":0,"cost":"0.00001"},{"min":272001,"cost":"0.000015"}],"input_cache_read":"0.0000001","input_cache_write":"0.0000025","input_cache_read_tiers":[{"max":272001,"min":0,"cost":"0.0000001"},{"min":272001,"cost":"0.0000002"}],"input_cache_write_tiers":[{"max":272001,"min":0,"cost":"0.0000025"},{"min":272001,"cost":"0.000005"}]},"input":"0.000001","output":"0.000005","regional":{"eu":{"fast":{"input":"0.0000022","output":"0.000011","input_tiers":[{"max":272001,"min":0,"cost":"0.0000022"},{"min":272001,"cost":"0.0000044"}],"output_tiers":[{"max":272001,"min":0,"cost":"0.000011"},{"min":272001,"cost":"0.0000165"}],"input_cache_read":"0.00000011","input_cache_write":"0.00000275","input_cache_read_tiers":[{"max":272001,"min":0,"cost":"0.00000011"},{"min":272001,"cost":"0.00000022"}],"input_cache_write_tiers":[{"max":272001,"min":0,"cost":"0.00000275"},{"min":272001,"cost":"0.0000055"}]},"input":"0.0000011","output":"0.0000055","input_tiers":[{"max":272001,"min":0,"cost":"0.0000011"},{"min":272001,"cost":"0.0000022"}],"output_tiers":[{"max":272001,"min":0,"cost":"0.0000055"},{"min":272001,"cost":"0.00000825"}],"input_cache_read":"0.000000055","input_cache_write":"0.000001375","input_cache_read_tiers":[{"max":272001,"min":0,"cost":"0.000000055"},{"min":272001,"cost":"0.00000011"}],"input_cache_write_tiers":[{"max":272001,"min":0,"cost":"0.000001375"},{"min":272001,"cost":"0.00000275"}]},"us":{"fast":{"input":"0.0000022","output":"0.000011","input_tiers":[{"max":272001,"min":0,"cost":"0.0000022"},{"min":272001,"cost":"0.0000044"}],"output_tiers":[{"max":272001,"min":0,"cost":"0.000011"},{"min":272001,"cost":"0.0000165"}],"input_cache_read":"0.00000011","input_cache_write":"0.00000275","input_cache_read_tiers":[{"max":272001,"min":0,"cost":"0.00000011"},{"min":272001,"cost":"0.00000022"}],"input_cache_write_tiers":[{"max":272001,"min":0,"cost":"0.00000275"},{"min":272001,"cost":"0.0000055"}]},"input":"0.0000011","output":"0.0000055","input_tiers":[{"max":272001,"min":0,"cost":"0.0000011"},{"min":272001,"cost":"0.0000022"}],"output_tiers":[{"max":272001,"min":0,"cost":"0.0000055"},{"min":272001,"cost":"0.00000825"}],"input_cache_read":"0.000000055","input_cache_write":"0.000001375","input_cache_read_tiers":[{"max":272001,"min":0,"cost":"0.000000055"},{"min":272001,"cost":"0.00000011"}],"input_cache_write_tiers":[{"max":272001,"min":0,"cost":"0.000001375"},{"min":272001,"cost":"0.00000275"}]}},"web_search":"10","input_tiers":[{"max":272001,"min":0,"cost":"0.000001"},{"min":272001,"cost":"0.000002"}],"output_tiers":[{"max":272001,"min":0,"cost":"0.000005"},{"min":272001,"cost":"0.0000075"}],"service_tiers":{"flex":{"input":"0.0000005","output":"0.0000025","long_context":{"input":"0.000001","output":"0.00000375","threshold":272001,"input_cache_read":"0.00000005"},"input_cache_read":"0.000000025"},"priority":{"input":"0.000002","output":"0.00001","long_context":{"input":"0.000004","output":"0.000015","threshold":272001,"input_cache_read":"0.0000002"},"input_cache_read":"0.0000001"}},"input_cache_read":"0.00000005","input_cache_write":"0.00000125","input_cache_read_tiers":[{"max":272001,"min":0,"cost":"0.00000005"},{"min":272001,"cost":"0.0000001"}],"input_cache_write_tiers":[{"max":272001,"min":0,"cost":"0.00000125"},{"min":272001,"cost":"0.0000025"}]}`

## vercel · openai/gpt-image-2.5-sunburst

**公开目录**　text → image。上下文 未列，最大输出 未列。

渠道限制与标记　`{"supported_specifications":["v2","v3","v4"],"tags":["image-generation","implicit-caching"]}`

目录原始费项（原单位）

- `input` `"0.000005"`
- `output` `"0.00003"`
- `input_cache_read` `"0.00000125"`

**SQL 预设 v2**　`vercel-gpt-image` · active · image.generate · text2image · [种子所引资料](https://vercel.com/docs/ai/ai-gateway)（2026-11-02）。

输出至多 1，任务查询未声明支持，预计最长 120000 ms。计量策略 `image_token_buckets_v1`。

| 参数            | 类型 / 控件     | 可选值或范围                    | 默认          | 模式限定 |
| --------------- | --------------- | ------------------------------- | ------------- | -------- |
| 图像尺寸 `size` | string / select | 1024x1024、1536x1024、1024x1536 | `"1024x1024"` | 未列     |
| 画质 `quality`  | string / select | low、medium、high               | `"medium"`    | 未列     |

**仓库参考价**　USD · 2026-11-27 · [原始出处](https://vercel.com/ai-gateway/models/openai/gpt-image-2.5-sunburst)。每百万 Token，文本输入 $5、输出 $30，按 AI Gateway 原生成账单结算。。

种子价目字段　`{"input":"0.000005","output":"0.00003","input_cache_read":"0.00000125","image_estimate_micros":{"1024x1024":{"low":5880,"high":52680,"medium":13170},"1024x1536":{"low":4740,"high":41160,"medium":10290},"1536x1024":{"low":4740,"high":41160,"medium":10290}}}`

## vercel · spacexai/grok-4.20-reasoning

**公开目录**　text、image、pdf → text。上下文 2000000，最大输出 2000000。

渠道限制与标记　`{"supported_specifications":["v2","v3","v4"],"tags":["reasoning","tool-use","implicit-caching","vision","file-input","structured-output","web-search"]}`

支持参数　max_tokens、temperature、stop、tools、tool_choice、reasoning、include_reasoning、response_format、structured_outputs

温度　`true`

美元 / 百万 Token 基准　输入 1.25，输出 2.5，缓存读 0.2

目录原始费项（原单位）

- `input` `"0.00000125"`
- `input_tiers` `[{"cost":"0.00000125","min":0,"max":200001},{"cost":"0.0000025","min":200001}]`
- `output` `"0.0000025"`
- `output_tiers` `[{"cost":"0.0000025","min":0,"max":200001},{"cost":"0.000005","min":200001}]`
- `input_cache_read` `"0.0000002"`
- `input_cache_read_tiers` `[{"cost":"0.0000002","min":0,"max":200001},{"cost":"0.0000004","min":200001}]`
- `web_search` `"5"`
- `service_tiers` `{"priority":{"input":"0.0000025","output":"0.000005","input_cache_read":"0.0000004","long_context":{"threshold":200001,"input":"0.000005","output":"0.00001","input_cache_read":"0.0000008"}}}`
- `varies_by_provider` `true`

**SQL 预设 v2**　`vercel-grok-4-20` · active · text.generate · text_to_text · [种子所引资料](https://vercel.com/docs/ai/ai-gateway)（2026-11-02）。

输出至多 1，任务查询未声明支持，预计最长 120000 ms。计量策略 `token_io_v1`。

| 参数                        | 类型 / 控件     | 可选值或范围 | 默认   | 模式限定 |
| --------------------------- | --------------- | ------------ | ------ | -------- |
| 最大输出 Token `max_tokens` | integer / input | 1～32768     | `4096` | 未列     |

**仓库参考价**　USD · 2026-11-27 · [原始出处](https://ai-gateway.vercel.sh/v1/models)。官方目录每百万 Token 基准：输入 $1.25、输出 $2.5。

种子价目字段　`{"input":"0.00000125","output":"0.0000025","web_search":"5","input_tiers":[{"max":200001,"min":0,"cost":"0.00000125"},{"min":200001,"cost":"0.0000025"}],"output_tiers":[{"max":200001,"min":0,"cost":"0.0000025"},{"min":200001,"cost":"0.000005"}],"service_tiers":{"priority":{"input":"0.0000025","output":"0.000005","long_context":{"input":"0.000005","output":"0.00001","threshold":200001,"input_cache_read":"0.0000008"},"input_cache_read":"0.0000004"}},"input_cache_read":"0.0000002","varies_by_provider":true,"input_cache_read_tiers":[{"max":200001,"min":0,"cost":"0.0000002"},{"min":200001,"cost":"0.0000004"}]}`

## vercel · spacexai/grok-4.3

**公开目录**　text、image、pdf → text。上下文 1000000，最大输出 1000000。

渠道限制与标记　`{"supported_specifications":["v2","v3","v4"],"tags":["reasoning","tool-use","implicit-caching","file-input","vision","structured-output","web-search"]}`

支持参数　max_tokens、temperature、stop、tools、tool_choice、reasoning、include_reasoning、response_format、structured_outputs

温度　`true`

思考选项　`[{"type":"effort","values":["low","medium","high"]}]`

美元 / 百万 Token 基准　输入 1.25，输出 2.5，缓存读 0.2

目录原始费项（原单位）

- `input` `"0.00000125"`
- `input_tiers` `[{"cost":"0.00000125","min":0,"max":200001},{"cost":"0.0000025","min":200001}]`
- `output` `"0.0000025"`
- `output_tiers` `[{"cost":"0.0000025","min":0,"max":200001},{"cost":"0.000005","min":200001}]`
- `input_cache_read` `"0.0000002"`
- `input_cache_read_tiers` `[{"cost":"0.0000002","min":0,"max":200001},{"cost":"0.0000004","min":200001}]`
- `web_search` `"5"`
- `service_tiers` `{"priority":{"input":"0.0000025","output":"0.000005","input_cache_read":"0.0000004","long_context":{"threshold":200001,"input":"0.000005","output":"0.00001","input_cache_read":"0.0000008"}}}`

**SQL 预设 v2**　`vercel-grok-4-3` · active · text.generate · text_to_text · [种子所引资料](https://vercel.com/docs/ai/ai-gateway)（2026-11-02）。

输出至多 1，任务查询未声明支持，预计最长 120000 ms。计量策略 `token_io_v1`。

| 参数                        | 类型 / 控件     | 可选值或范围 | 默认   | 模式限定 |
| --------------------------- | --------------- | ------------ | ------ | -------- |
| 最大输出 Token `max_tokens` | integer / input | 1～32768     | `4096` | 未列     |

**仓库参考价**　USD · 2026-11-27 · [原始出处](https://ai-gateway.vercel.sh/v1/models)。官方目录每百万 Token 基准：输入 $1.25、输出 $2.5。

种子价目字段　`{"input":"0.00000125","output":"0.0000025","web_search":"5","input_tiers":[{"max":200001,"min":0,"cost":"0.00000125"},{"min":200001,"cost":"0.0000025"}],"output_tiers":[{"max":200001,"min":0,"cost":"0.0000025"},{"min":200001,"cost":"0.000005"}],"service_tiers":{"priority":{"input":"0.0000025","output":"0.000005","long_context":{"input":"0.000005","output":"0.00001","threshold":200001,"input_cache_read":"0.0000008"},"input_cache_read":"0.0000004"}},"input_cache_read":"0.0000002","input_cache_read_tiers":[{"max":200001,"min":0,"cost":"0.0000002"},{"min":200001,"cost":"0.0000004"}]}`

## vercel · spacexai/grok-4.5

**公开目录**　text、image、pdf → text。上下文 500000，最大输出 500000。

渠道限制与标记　`{"supported_specifications":["v2","v3","v4"],"tags":["reasoning","tool-use","implicit-caching","file-input","vision","web-search","structured-output"]}`

支持参数　max_tokens、temperature、stop、tools、tool_choice、reasoning、include_reasoning、response_format、structured_outputs

温度　`true`

思考选项　`[{"type":"effort","values":["low","medium","high"]}]`

美元 / 百万 Token 基准　输入 2，输出 6，缓存读 0.3

目录原始费项（原单位）

- `input` `"0.000002"`
- `input_tiers` `[{"cost":"0.000002","min":0,"max":200001},{"cost":"0.000004","min":200001}]`
- `output` `"0.000006"`
- `output_tiers` `[{"cost":"0.000006","min":0,"max":200001},{"cost":"0.000012","min":200001}]`
- `input_cache_read` `"0.0000003"`
- `input_cache_read_tiers` `[{"cost":"0.0000003","min":0,"max":200001},{"cost":"0.0000006","min":200001}]`
- `web_search` `"5"`
- `service_tiers` `{"priority":{"input":"0.000004","output":"0.000012","input_cache_read":"0.0000006","long_context":{"threshold":200001,"input":"0.000008","output":"0.000024","input_cache_read":"0.0000012"}}}`

**SQL 预设 v2**　`vercel-grok-4-5` · active · text.generate · text_to_text · [种子所引资料](https://vercel.com/docs/ai/ai-gateway)（2026-11-02）。

输出至多 1，任务查询未声明支持，预计最长 120000 ms。计量策略 `token_io_v1`。

| 参数                        | 类型 / 控件     | 可选值或范围 | 默认   | 模式限定 |
| --------------------------- | --------------- | ------------ | ------ | -------- |
| 最大输出 Token `max_tokens` | integer / input | 1～32768     | `4096` | 未列     |

**仓库参考价**　USD · 2026-11-27 · [原始出处](https://ai-gateway.vercel.sh/v1/models)。官方目录每百万 Token 基准：输入 $2、输出 $6。

种子价目字段　`{"input":"0.000002","output":"0.000006","web_search":"5","input_tiers":[{"max":200001,"min":0,"cost":"0.000002"},{"min":200001,"cost":"0.000004"}],"output_tiers":[{"max":200001,"min":0,"cost":"0.000006"},{"min":200001,"cost":"0.000012"}],"service_tiers":{"priority":{"input":"0.000004","output":"0.000012","long_context":{"input":"0.000008","output":"0.000024","threshold":200001,"input_cache_read":"0.0000012"},"input_cache_read":"0.0000006"}},"input_cache_read":"0.0000003","input_cache_read_tiers":[{"max":200001,"min":0,"cost":"0.0000003"},{"min":200001,"cost":"0.0000006"}]}`

## vercel · spacexai/grok-4.6

**公开目录**　text、image → text。上下文 500000，最大输出 500000。

渠道限制与标记　`{"regions":["us"],"supported_specifications":["v2","v3","v4"],"tags":["implicit-caching","reasoning","structured-output","tool-use","vision","web-search"]}`

支持参数　max_tokens、temperature、stop、tools、tool_choice、reasoning、include_reasoning、response_format、structured_outputs

温度　`true`

思考选项　`[{"type":"effort","values":["low","medium","high","xhigh"]}]`

美元 / 百万 Token 基准　输入 2，输出 6，缓存读 0.5

目录原始费项（原单位）

- `input` `"0.000002"`
- `input_tiers` `[{"cost":"0.000002","min":0,"max":200001},{"cost":"0.000004","min":200001}]`
- `output` `"0.000006"`
- `output_tiers` `[{"cost":"0.000006","min":0,"max":200001},{"cost":"0.000012","min":200001}]`
- `input_cache_read` `"0.0000005"`
- `input_cache_read_tiers` `[{"cost":"0.0000005","min":0,"max":200001},{"cost":"0.000001","min":200001}]`
- `web_search` `"5"`
- `service_tiers` `{"priority":{"input":"0.000004","output":"0.000012","input_cache_read":"0.000001","long_context":{"threshold":200001,"input":"0.000008","output":"0.000024","input_cache_read":"0.000002"}}}`
- `regional` `{"us":{"input":"0.0000022","input_tiers":[{"cost":"0.0000022","min":0,"max":200001},{"cost":"0.0000044","min":200001}],"output":"0.0000066","output_tiers":[{"cost":"0.0000066","min":0,"max":200001},{"cost":"0.0000132","min":200001}],"input_cache_read":"0.00000055","input_cache_read_tiers":[{"cost":"0.00000055","min":0,"max":200001},{"cost":"0.0000011","min":200001}]}}`

**SQL 预设 v2**　`vercel-grok-4-6` · active · text.generate · text_to_text · [种子所引资料](https://vercel.com/docs/ai/ai-gateway)（2026-11-02）。

输出至多 1，任务查询未声明支持，预计最长 120000 ms。计量策略 `token_io_v1`。

| 参数                        | 类型 / 控件     | 可选值或范围 | 默认   | 模式限定 |
| --------------------------- | --------------- | ------------ | ------ | -------- |
| 最大输出 Token `max_tokens` | integer / input | 1～32768     | `4096` | 未列     |

**仓库参考价**　USD · 2026-11-27 · [原始出处](https://ai-gateway.vercel.sh/v1/models)。官方目录每百万 Token 基准：输入 $2、输出 $6。

种子价目字段　`{"input":"0.000002","output":"0.000006","regional":{"us":{"input":"0.0000022","output":"0.0000066","input_tiers":[{"max":200001,"min":0,"cost":"0.0000022"},{"min":200001,"cost":"0.0000044"}],"output_tiers":[{"max":200001,"min":0,"cost":"0.0000066"},{"min":200001,"cost":"0.0000132"}],"input_cache_read":"0.00000055","input_cache_read_tiers":[{"max":200001,"min":0,"cost":"0.00000055"},{"min":200001,"cost":"0.0000011"}]}},"web_search":"5","input_tiers":[{"max":200001,"min":0,"cost":"0.000002"},{"min":200001,"cost":"0.000004"}],"output_tiers":[{"max":200001,"min":0,"cost":"0.000006"},{"min":200001,"cost":"0.000012"}],"service_tiers":{"priority":{"input":"0.000004","output":"0.000012","long_context":{"input":"0.000008","output":"0.000024","threshold":200001,"input_cache_read":"0.000002"},"input_cache_read":"0.000001"}},"input_cache_read":"0.0000005","input_cache_read_tiers":[{"max":200001,"min":0,"cost":"0.0000005"},{"min":200001,"cost":"0.000001"}]}`

## vercel · spacexai/grok-4.7

**公开目录**　text、image → text。上下文 500000，最大输出 500000。

渠道限制与标记　`{"regions":["us"],"supported_specifications":["v2","v3","v4"],"tags":["implicit-caching","reasoning","structured-output","tool-use","vision","web-search"]}`

支持参数　max_tokens、temperature、stop、tools、tool_choice、reasoning、include_reasoning、response_format、structured_outputs

温度　`true`

思考选项　`[{"type":"effort","values":["low","medium","high","xhigh"]}]`

美元 / 百万 Token 基准　输入 2，输出 6，缓存读 0.5

目录原始费项（原单位）

- `input` `"0.000002"`
- `input_tiers` `[{"cost":"0.000002","min":0,"max":200001},{"cost":"0.000004","min":200001}]`
- `output` `"0.000006"`
- `output_tiers` `[{"cost":"0.000006","min":0,"max":200001},{"cost":"0.000012","min":200001}]`
- `input_cache_read` `"0.0000005"`
- `input_cache_read_tiers` `[{"cost":"0.0000005","min":0,"max":200001},{"cost":"0.000001","min":200001}]`
- `web_search` `"5"`
- `service_tiers` `{"priority":{"input":"0.000004","output":"0.000012","input_cache_read":"0.000001","long_context":{"threshold":200001,"input":"0.000008","output":"0.000024","input_cache_read":"0.000002"}}}`
- `regional` `{"us":{"input":"0.0000022","input_tiers":[{"cost":"0.0000022","min":0,"max":200001},{"cost":"0.0000044","min":200001}],"output":"0.0000066","output_tiers":[{"cost":"0.0000066","min":0,"max":200001},{"cost":"0.0000132","min":200001}],"input_cache_read":"0.00000055","input_cache_read_tiers":[{"cost":"0.00000055","min":0,"max":200001},{"cost":"0.0000011","min":200001}]}}`

**SQL 预设 v2**　`vercel-grok-4-7` · active · text.generate · text_to_text · [种子所引资料](https://vercel.com/docs/ai/ai-gateway)（2026-11-02）。

输出至多 1，任务查询未声明支持，预计最长 120000 ms。计量策略 `token_io_v1`。

| 参数                        | 类型 / 控件     | 可选值或范围 | 默认   | 模式限定 |
| --------------------------- | --------------- | ------------ | ------ | -------- |
| 最大输出 Token `max_tokens` | integer / input | 1～32768     | `4096` | 未列     |

**仓库参考价**　USD · 2026-11-27 · [原始出处](https://ai-gateway.vercel.sh/v1/models)。官方目录每百万 Token 基准：输入 $2、输出 $6。

种子价目字段　`{"input":"0.000002","output":"0.000006","regional":{"us":{"input":"0.0000022","output":"0.0000066","input_tiers":[{"max":200001,"min":0,"cost":"0.0000022"},{"min":200001,"cost":"0.0000044"}],"output_tiers":[{"max":200001,"min":0,"cost":"0.0000066"},{"min":200001,"cost":"0.0000132"}],"input_cache_read":"0.00000055","input_cache_read_tiers":[{"max":200001,"min":0,"cost":"0.00000055"},{"min":200001,"cost":"0.0000011"}]}},"web_search":"5","input_tiers":[{"max":200001,"min":0,"cost":"0.000002"},{"min":200001,"cost":"0.000004"}],"output_tiers":[{"max":200001,"min":0,"cost":"0.000006"},{"min":200001,"cost":"0.000012"}],"service_tiers":{"priority":{"input":"0.000004","output":"0.000012","long_context":{"input":"0.000008","output":"0.000024","threshold":200001,"input_cache_read":"0.000002"},"input_cache_read":"0.000001"}},"input_cache_read":"0.0000005","input_cache_read_tiers":[{"max":200001,"min":0,"cost":"0.0000005"},{"min":200001,"cost":"0.000001"}]}`
