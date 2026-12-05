# 前端工程规范

- 业务权限、计算、分页和最终校验由服务端负责。界面复用既有请求层和生成的 API，负责输入、交互与回执展示。变更私有数据的缓存时核对用户和项目范围。
- 优先复用现有组件、共享令牌及 [项目视觉规范](../DESIGN.md)。页面专用交互与样式由对应路由或组件维护。交互改动核对键盘操作、焦点和窄屏表现。
- 将浏览器 API 与交互所需代码放在客户端边界，核对跨边界数据和副作用清理。涉及运行时行为时用浏览器验证受影响路径，具体 API 以本地安装版本为准。

<!-- BEGIN:nextjs-agent-rules -->

# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->
