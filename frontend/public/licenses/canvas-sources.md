## 画布代码来源与许可

The frontend adapts pages and canvas interaction code from
[StephenQiu30/stephen-canvas](https://github.com/StephenQiu30/stephen-canvas)
at commit `c874d06fb77959b3d166ef32f66ec34e30eaf83c`.

The active connection renderer, minimap, drag constants, and helpers for
connection paths, node dragging, and viewport geometry were first imported
from the Lucky editor at commit `33b51b0e718918ada4239835e92a166a303cbafa`.

The source record for connection paths, minimap code, and the local image
pixel-processing routines also includes the
previously maintained variants adapted directly from
[basketikun/infinite-canvas](https://github.com/basketikun/infinite-canvas)
at commit `9f2bd9f`. Copyright (c) 2026 basketikun. See the
[MIT license notice](./infinite-canvas.txt).

## stephen-canvas / infinite-canvas

MIT License

Copyright (c) 2026 StephenQiu30
Copyright (c) 2026 basketikun (original infinite-canvas project)

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

## BeefTV / infinite-canvas

Spatial indexing, wheel classification and the canvas mode menu are adapted from
[glanderness/BeefTV](https://github.com/glanderness/BeefTV)
at commit `a2196d32782be6090beb003590ce11a956a423e1`.
The adapted components use lucky viewport bounds, React state and Radix controls.

MIT License

Copyright (c) 2026 @beefnoode and BeefTV contributors
Copyright (c) 2026 basketikun
Copyright (c) 2026 ddcat

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

## Canvas SDK 源码对照

以下记录来自 [basketikun/infinite-canvas](https://github.com/basketikun/infinite-canvas)，版权归原作者所有，见 [MIT 许可](./infinite-canvas.txt)。表中 SHA-256 对应指定提交的上游原始字节。本地路径相对 `canvas/src/editor/`，包含适配与格式调整。`editor.ts`、`sync.ts`、`presence.ts` 和 React 宿主接口由织光提供，未引入 tldraw 代码。

`viewport.ts`、`projection.ts`、`connection-geometry.ts` 及 React 视口还复用了织光原前端的手势、局部预览和几何逻辑。原有 Lucky、stephen-canvas 和 BeefTV 的来源声明继续适用。升级前先核对提交和许可，再对比涉及的模块，最后运行图操作、插件、协作和浏览器回归。

### [v1.1.0 · 1eff1c64671eeb46873b4ae859f7dcc17b028899](https://github.com/basketikun/infinite-canvas/tree/1eff1c64671eeb46873b4ae859f7dcc17b028899)

| 上游文件                                                             | SDK 文件                               | 复用范围                                              | 上游 SHA-256                                                       |
| -------------------------------------------------------------------- | -------------------------------------- | ----------------------------------------------------- | ------------------------------------------------------------------ |
| `packages/shared/src/canvas/ops/apply.ts`                            | `infinite-canvas/apply.ts`             | 操作校验、原子应用及错误处理，去除生成与文件服务      | `761fbc08d72f86648dff6784bce87261e354dc240732296ceacb3f87b4d16182` |
| `packages/shared/src/canvas/ops/groups.ts`                           | `infinite-canvas/groups.ts`            | 分组、解组、成员位置与边界                            | `b2ae07c2c8e29a9068c02621f97f2fb87aa140608cb6ec3dbb3a95db452d845c` |
| `packages/shared/src/canvas/schema/canvas.ts`                        | `infinite-canvas/schema.ts`            | 抽取图、节点、连线、坐标与可序列化属性                | `59ca32b9acbd0a87465f1e249e5b8e77c4f1fed5277fd1d85dc8ecdc802d30fe` |
| `packages/workbench/src/lib/canvas/graph-index.ts`                   | `infinite-canvas/graph-index.ts`       | 节点与邻接索引缓存                                    | `c387411f0c1d2430b478cf603ffaa284db972c9549d39120250c7bca1c85b730` |
| `packages/workbench/src/lib/canvas/alignment-guides.ts`              | `infinite-canvas/alignment-guides.ts`  | 拖动吸附与对齐参考线                                  | `066cca50f6c4b95714cc59e9656d9da718e5c031b9ba1e629f00aa4d165202bd` |
| `packages/workbench/src/lib/canvas/canvas-session.ts`                | `infinite-canvas/session.ts`           | 会话读写边界，接入本地历史或 Yjs                      | `effa42ccb3e7dbd4949bf46352f5ab11ee2ebd107266de856be47d1c39ff4f6c` |
| `packages/plugin-sdk/src/canvas.ts`                                  | `infinite-canvas/session.ts`           | 事务与视图状态，持久化由宿主决定                      | `38006a0516306db5ea861c4776dd1484fabce5468de4eacfdf93701e553f280b` |
| `packages/workbench/src/lib/canvas/node-actions.ts`                  | `infinite-canvas/node-actions.ts`      | 内置节点命令、解组后选择成员                          | `65376bdcc5929f1bd247a5425e25732cae07f9c584e5c09dbe08eecbe574f78f` |
| `packages/workbench/src/lib/canvas/clipboard.ts`                     | `infinite-canvas/node-actions.ts`      | 每个画布实例的复制与粘贴命令                          | `a4e98ee07ab1612d8ef2dd84aea6f1f15b652583502bf27b9ae050d5873ee44d` |
| `packages/workbench/src/components/canvas/canvas-context-menu.tsx`   | `react/context-menu.tsx`               | 右键菜单生命周期与插件分派                            | `cb5fe6527409b8b4f7f0695a4e214c077858c063d785730dba451d9364fc9d4f` |
| `packages/workbench/src/pages/canvas/project.tsx`                    | `react/shortcuts.ts`                   | 键盘操作、分组与文字选择保护，按实例限定              | `0b0416a228518a56f19a4c5affd7333fdd232dfcf7550212584e6e0b520207be` |
| `packages/workbench/src/lib/canvas/clipboard.ts`                     | `infinite-canvas/clipboard.ts`         | 选区片段、节点和连线 ID 映射，限定内部引用            | `a4e98ee07ab1612d8ef2dd84aea6f1f15b652583502bf27b9ae050d5873ee44d` |
| `packages/workbench/src/pages/canvas/project.tsx`                    | `react/use-selection.ts`               | 选择、框选与拖动，复用织光的局部预览                  | `0b0416a228518a56f19a4c5affd7333fdd232dfcf7550212584e6e0b520207be` |
| `packages/workbench/src/pages/canvas/project.tsx`                    | `infinite-canvas/visible.ts`           | 可见区域、视口外留白及跨屏连线                        | `0b0416a228518a56f19a4c5affd7333fdd232dfcf7550212584e6e0b520207be` |
| `packages/workbench/src/components/canvas/canvas-node.tsx`           | `infinite-canvas/resize.ts`            | 固定对角点、尺寸下限与等比缩放，合并织光的八方向手柄  | `059f0f6f87fbb751575041c4931dfc334a35d126ead5fe4bb5c09f2778d4b134` |
| `packages/workbench/src/components/canvas/canvas-node.tsx`           | `react/resize-handles.tsx`             | 起始几何和 keepAspectRatio 插件策略，复用织光触控区域 | `059f0f6f87fbb751575041c4931dfc334a35d126ead5fe4bb5c09f2778d4b134` |
| `packages/workbench/src/components/canvas/infinite-canvas.tsx`       | `react/infinite-canvas.tsx`            | 视口层、导航边界和滚轮，合并织光既有 DOM 实现         | `4188b7897fc5c3b2326e4b827ea4e2189204de128652a6c034e3436fc8970b67` |
| `packages/workbench/src/components/canvas/builtin-zoom-controls.tsx` | `react/default-ui.tsx`                 | 缩放控件与范围                                        | `1198911a33f39c0ba585e38a2da72da718f381827ca6ce1e4b721f8762b29851` |
| `packages/plugin-sdk/src/readonly-snapshot.ts`                       | `infinite-canvas/readonly-snapshot.ts` | 递归只读快照与结构共享                                | `8b919f695ef82826124d283a9a4d3a8a235edec6f5a4e3a39470727b84c401dc` |
| `packages/plugin-sdk/src/scope.ts`                                   | `infinite-canvas/scope.ts`             | 插件作用域、取消和资源回收                            | `4fd5d0c81c48aac50f07c0dfef5475a735346892a8e2a745088f7fc6e273e82b` |
| `packages/plugin-sdk/src/commands.ts`                                | `infinite-canvas/commands.ts`          | 命令契约、菜单位置及输入输出校验                      | `40c712cdcc1b1b35c9b4afeb6226a686edcfbc98dcc391cb912248a8db4fc23e` |
| `packages/workbench/src/lib/plugins/commands.ts`                     | `infinite-canvas/commands.ts`          | 可用性与命令分派，按编辑器隔离                        | `9cca50e8185ca7cf8ee96efa30842924f7e3a8fa9cad6c0b648f06fbb1166eb4` |

### [v0.20.0 · 9f2bd9f1b27c45fd1b8f5323072b07243f9e0fac](https://github.com/basketikun/infinite-canvas/tree/9f2bd9f1b27c45fd1b8f5323072b07243f9e0fac)

| 上游文件                                        | SDK 文件                           | 复用范围                                 | 上游 SHA-256                                                       |
| ----------------------------------------------- | ---------------------------------- | ---------------------------------------- | ------------------------------------------------------------------ |
| `web/src/lib/canvas/node-registry.ts`           | `infinite-canvas/node-registry.ts` | 节点注册、归属及版本订阅，改为实例级     | `227bfe92a6c6928e047a9decee5197af5e742e119a2811124d02f8cc33c25b52` |
| `web/src/lib/canvas/canvas-event-bus.ts`        | `infinite-canvas/events.ts`        | 事件分发与订阅清理                       | `58c5fa8892ed82743441953357346fed1c098e521fce3047498ad8863311fc7b` |
| `web/src/lib/canvas/plugin-loader.ts`           | `plugins.ts`                       | 注册、卸载和回滚，仅加载宿主传入的插件   | `deae9e1d127bea8ce4972eba49d5905c112822731a49b712f6fe11beb5f42c9d` |
| `plugins/canvas/sdk/src/define-plugin.ts`       | `plugins.ts`                       | 声明式插件定义                           | `0a02fa60daf1c83d64a295599510d65618ba5049469a981b25d903e871ef864d` |
| `web/src/components/canvas/infinite-canvas.tsx` | `react/infinite-canvas.tsx`        | 保留原前端基于此版本适配的指针捕获与平移 | `745d3f5664c8cdf5b460b553a02db77e6c9f47b06cdd88f213f9f1a917f376df` |
