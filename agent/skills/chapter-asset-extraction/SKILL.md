---
name: chapter-asset-extraction
description: 从指定章节或分场梳理角色、场景和道具候选，并附剧本出处。适用于制作资产清单、核对别名与检查缺项。
allowed-tools: search_project_evidence read_project_evidence
---

# 章节资产提取

1. 确定当前章节、场次和剧本版本。先用 `search_project_evidence` 定位，用 `read_project_evidence` 核实原文。同一句有多个可能对象时列为待确认。
2. 按角色、场景、道具整理候选，与当前项目中可读的同类记录比对。合并有依据的别名，已有正式身份时返回其引用。写清每项首次出现和关键状态。
3. 按[候选整理规范](references/candidate-review.md)检查遗漏、误判与引用。产出可编辑的候选清单，供创作者确认或合并。
4. 只在原文支持时填写视觉特征。保留缺图和待确认项，让创作者继续编写分镜或另行选择要生成的素材。
