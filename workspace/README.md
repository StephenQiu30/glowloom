# 织光知识库

从[首页](content/index.mdx)选领域，在[领域索引](content/requirement/00-需求导航.md)同一行查需求、设计、验收与实施记录。维护现有专题前核对[编写规范](content/templates/05-编写规范.md)。

## 组织方式

首页、侧栏与模型目录共用八个领域。领域索引以独立锚点和二级标题划分领域，模块内依次展示需求分析、技术设计、产品验收（PRD）、实施计划。共用文档按表格首次出现归类。调研、运维和模板从辅助目录进入。

已合并的旧页及历史执行记录使用 `archived: true`。归档保留原路径，实施状态仍以 BACKLOG 和对应验收证据为准。模型按 `/llms.txt` 定位后读取单篇原文，`/llms-full.txt` 提供未归档全文。

## 本地阅读与验证

在仓库根目录运行 `docker compose up -d --build --wait workspace`，访问 [知识库](http://localhost:1130/docs)。在 workspace 目录开发使用 `pnpm dev`。修改导航后运行以下检查。

```sh
pnpm test
pnpm build
node --test tests/markdown-standalone.test.mjs
```

## 发布范围

[内容加载器](lib/source.ts)发布 [总体架构](ARCHITECTURE.md)、[工程规范](PROJECT.md) 和 content 正文。前两者分别使用 /docs/architecture 与 /docs/project。专题保留 /docs/分类/文件名 路径，追加 .md 可查看原文。归档页从搜索与模型索引排除，旧链接继续访问。

[搜索](app/api/search/route.ts)使用站内索引。独立图解和可编辑源文件放在 public/design 下。[知识库地图](public/design/workspace/guide.html)的[源稿](public/design/workspace/candidate.archify.md)随领域划分更新。

内容检查从仓库读取根目录规范、各服务 AGENTS 和 Go 画布协议版本。在完整 checkout 中运行。历史页保留原 URL，归档规则见[编写规范](content/templates/05-编写规范.md#设计状态与归档)。
