---
name: episode-script-analysis
description: 从当前剧本整理分集、场次、动作、对白与已有剧情事实，给出可核对的原文出处。
allowed-tools: script_workspace search_project_evidence read_project_evidence
---

# 剧本解析

1. 先读取本轮选定的剧本原文。需要用项目剧本时，用 `script_workspace` 定位版本，用 `search_project_evidence` 和 `read_project_evidence` 补齐具体场次的原文。找不到正文时，请创作者提供原文或选定已有剧本。
2. 依次整理每集和场次。划分场景、动作、对白及说话人，记录原文明确支持的人物、道具和关系变化。保留否定、回忆、传闻与未定归属。
3. 按集和场次列出可编辑的解析草稿。每个关键事实带有出处，证据不足的字段留待核对。创作者确认后可继续做资产提取或分镜。
