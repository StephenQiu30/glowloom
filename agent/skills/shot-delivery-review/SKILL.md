---
name: shot-delivery-review
description: 核对指定镜头的原生成任务、已归档素材和剧本依据，标记可复核的修改建议。适用于单镜头或已明确列出的镜头交付检查。
allowed-tools: operation_task search_project_evidence read_project_evidence
---

# 镜头交付核查

1. 确定要核查的镜头及其原任务。用 `operation_task` 查询提供的任务 ID，核对回执中的画布、节点、镜头和版本。缺少原任务定位或回执无法对应目标时，指出缺项，请创作者选定镜头或任务。
2. 按[回执与结论核对表](references/evidence-check.md)判定交付状态。保留原任务及候选素材引用，未知状态沿用原任务待核对。
3. 用 `search_project_evidence` 查找相关分镜、角色、场景或道具设定，再用 `read_project_evidence` 核实具体来源和版本。比对已冻结的引用与项目依据。遇到版本差异，说明是旧任务引用、当前设定变更，或证据不足。
4. 按镜头给出交付状态、原任务和候选素材、可证实的差异、出处、下一步。能从引用判断的问题提出单镜修改建议。实际画面、动作和声音列为待核看项，保留现有候选供对比。
5. 创作者明确要求重做时，交给制作入口按修改后的镜头范围重新报价，等待确认。
