# Workspace 知识库规范

本文件适用于 `workspace/` 及其知识正文，继承[仓库工程规范](../AGENTS.md)。知识库站点设计与验收边界由[设计45](content/design/45-Workspace官方Fumadocs设计.md)维护，正文维护规则由[编写规范](content/templates/05-编写规范.md)维护。

## 项目约定

1. `workspace/` 严格保持官方 `create-fumadocs-app` 目录结构与约定，内容入口通过官方 collection、loader 和页面元数据维护，布局、目录、搜索和 Markdown 协商沿用官方实现。
2. 顶层项目文档为服务根目录的 [ARCHITECTURE](ARCHITECTURE.md) 与 [PROJECT](PROJECT.md)。专题正文在 `workspace/content/`（按 **requirement → design → prd → plan** 分层，辅以 `research`、`operations`、`templates`）。仓库级协作和视觉规范由根 AGENTS 与 DESIGN 维护。
3. 严禁在 `workspace/` 内接入业务数据库、认证会话、任务执行器或脚本沙箱；保持 `/llms.txt`、`/llms-full.txt`、`/llms.mdx/[...path]` 与 `Accept: text/markdown` 协商可用。
4. 在 `workspace/` 执行 `pnpm lint`、`pnpm types:check`、`pnpm format:check` 和 `pnpm build`。文档变动复核受影响的编号、导航、来源与链接。阅读、搜索或导航变动按对应产品场景验证。

## 正文模板与验收

1. 使用[四层模板](content/templates/00-模板导航.md)规定的必备章节和顺序。Requirement 包含问题推导和软件需求规格（SRS），Design 说明对应技术方案，PRD 定义产品交付与验收，Plan 说明实施、验证和记录实际证据。
2. 核对功能需求、非功能需求和适用的生命周期约束是否能追溯到设计、PRD 验收及 Plan 任务和证据。每份 PRD 指定一个主设计，每份 Plan 指定一个主 PRD。共享约束与专项设计用章节链接衔接。
3. 整理存量正文时保留文件编号、来源 ID、有效确认、历史验收证据和可用链接。缺少依据、规格或实测时明确标记。同步检查导航、`meta.json` 和入站锚点。章节字段及规则归[编写规范](content/templates/05-编写规范.md)。

## Fumadocs

This site is built with [Fumadocs](https://fumadocs.dev) on Next.js. The APIs and conventions of Fumadocs may differ from your training data, so check its docs for the task at hand:

- Writing pages: https://fumadocs.dev/docs/next/markdown.md
- Organizing pages and folders: https://fumadocs.dev/docs/next/page-conventions.md
- Customizing the UI: https://fumadocs.dev/docs/next/guides/customize-ui.md
- Changing the theme and colors: https://fumadocs.dev/docs/ui/theme.md
- Upgrading Fumadocs: https://fumadocs.dev/docs/next/upgrade.md
- Other tasks: https://fumadocs.dev/llms.txt lists every docs page.
