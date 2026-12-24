---
archived: true
---

# Workspace 官方 Fumadocs 执行计划

> 主 PRD：[PRD31](../prd/05-Workspace官方Fumadocs.md)。

## 当前验收

[设计45](../design/05-Workspace官方Fumadocs设计.md)定义站点与应用内搜索。按 AC-FD-01～11 核对受影响的路径，当前进度见 [BACKLOG](../../../../BACKLOG.md)。

| 改动 | 验证 | 保留的证据 |
| --- | --- | --- |
| 导航与正文 | 对照领域索引、编号、来源、章节及旧入口，检查原文和 CSV 链接 | 文件映射、原文哈希、未解决的引用 |
| 归档与合并 | 访问旧地址并跟随链接，在站内搜索和模型索引核对新旧条目 | 查询词、命中页面、旧链接响应 |
| 阅读体验 | 浏览器从根路径进入 /docs，核对侧栏、唯一主标题、原文、品牌图标及桌面和手机深浅主题 | 浏览器版本、视口与实际结果 |

按 [README](../../../README.md) 构建并执行导航与 standalone 测试，同时运行 `pnpm lint`、`pnpm types:check`、`pnpm format:check`。记录本地、CI 和生产各自的结果。变更期间有并行编辑时，保留最新正文重新验证。

## 历史迁移范围

初期隔离候选采用 Next.js、Fumadocs MDX 和 Meilisearch。切换涉及旧站与桥接进程、站外备份、原有搜索数据、COS 运维资料和 Skill 目录。当前站点使用内置 `/api/search`。

2026-11-16 补充范围包括将 `workspace/content/docs/` 移至 `workspace/content/`，同步 collection、GitHub 原文路径与首页引用，保留正文、稳定编号和外部调研来源。旧迁移步骤及当次授权仅适用于该次交付。
