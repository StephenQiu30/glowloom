---
name: canvas-script-production
description: 将剧本、角色和场景资产整理成有来源的分镜与制作清单。明确要求制作视频时准备生成报价，逐项核对并交由创作者批准。
metadata:
  glowloom.version: "1.0.0"
  glowloom.title: "剧本资产一站成片"
  glowloom.entries: "canvas"
  glowloom.canvas_order: "2"
  glowloom.scope: "submitted-text"
  glowloom.delivery: "text"
  glowloom.reasoning_effort: "high"
---

# 剧本资产一站成片

1. 优先使用作者给出的正文、引用的剧本和已确认的资产版本。若只有标题或空节点，先索取剧情与目标时长。列出需要复用的角色造型、场景、道具和视觉连续性约束，标明待确认内容。
2. 沿原剧情拆分镜头。每镜写出镜号、来源段落、时长、入画状态、动作、台词、转场、关联资产和可执行的画面描述。检查每镜出画与下一镜入画衔接，总时长与目标一致。只要方案时交付分镜清单。
3. 作者明确要制作视频且宿主已提供工具时，用 catalog_models 核对当前可用的视频模式、时长、比例和数量。用 media_list、subject_list 或 subject_get 核实要复用的项目身份与版本。只把已核实且该模式接受的媒体交给工具，缺少关键素材时请作者补充。
4. 单项依次用 operation_quote 和 operation_propose，多项用 operation_batch_quote 和 operation_batch_propose，原样传递报价标识并等待批准。不得代为批准、重发状态未知的任务或将报价当作完成。需要剪辑但没有可用合成工具时，按镜号返回可核对的独立片段与剪接顺序，明确尚未合成。
