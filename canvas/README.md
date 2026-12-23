# 织光画布协作核心

提供 Yjs 业务文档、Tiptap 绑定、增量接受、个人撤销、本地恢复日志、重连查证和历史恢复。

Compose 的 `canvas` 镜像同时运行 Go Canvas 和 Node 协作服务。Go 负责鉴权、持久化、事件投递和 MCP，通过内部 `grpc://127.0.0.1:4402` 调用候选计算。前端从 `@glowloom/canvas` 的共享子路径使用同一数据合同。

本地 Backend 的 api、worker、relay、all 角色启动时必须配置 `GLOWLOOM_CANVAS_LIFECYCLE_ORIGIN` 和独立服务凭据。Compose 已配置服务地址。

在本目录执行 `pnpm install --frozen-lockfile` 和 `pnpm build`，再安装前端本地依赖或运行 Go 协作集成测试。`pnpm test` 会先编译，再对产物运行测试。

服务不直连业务库。Yjs 在隔离文档中计算候选，Go 鉴权并持久化接受的修改。在线光标、拖动预览和选区使用临时消息，不进入文档或历史。

最初导入的 JavaScript 基线及逐文件摘要见 `source-manifest.json`；第三方许可见前端公开许可声明。

## NestJS 运行时开发

Canvas 使用 Nest CLI Standard mode 并按 `agent/` 同款分层组织。`src/main.ts` 启动应用，`AppModule` 装配 `ConfigModule`、`HealthModule` 和 `RuntimeModule`。`src/config/` 校验配置，`src/common/` 维护守卫与错误分类。`src/modules/runtime/grpc/` 中的 Controller 通过 `RuntimeService` 调用 `engine/` 中的无状态 Yjs 候选计算。`src/modules/health/` 提供 HTTP 健康探针。前后端共享的文档、会话及编解码分别位于 `src/document/`、`src/collaboration/`、`src/protocol/`。规范见 [项目工程规范](../workspace/PROJECT.md#nestjs-服务)。

在 `canvas/` 设置 `GLOWLOOM_COLLAB_RUNTIME_TOKEN` 后运行 `pnpm dev`。新增功能用 `pnpm exec nest generate module modules/<feature>`，再按需生成 Controller 或 Service。RPC 定义使用 `pnpm proto:generate` 生成 TypeScript 绑定。运行 `pnpm lint`、`pnpm format:check`、`pnpm typecheck` 和 `pnpm test` 验证改动。

## 浏览器编辑器与应用宿主

[浏览器编辑器 SDK](#浏览器编辑器-sdk) 从 [Infinite Canvas 1.1.0 的源码](https://github.com/basketikun/infinite-canvas/tree/1eff1c64671eeb46873b4ae859f7dcc17b028899) 抽取通用能力。上游的 shared、workbench、plugin-sdk 都是私有工作区包，涉及上游的本地文件、模型、媒体和插件运行环境。织光直接复用其图操作、分组、索引、选区、对齐、裁剪和插件作用域等代码，保留原有 DOM 视口的触控与拖动处理。逐文件版本、适配范围、SHA-256 与 MIT 声明见[源码对照](./canvas-sources.md#canvas-sdk-源码对照)。

如需复核上游，准备包含表中两个提交的 Infinite Canvas Git 仓库，在织光仓库根目录运行 `node canvas/scripts/verify-infinite-canvas.mjs /path/to/infinite-canvas`。该检查比对上游原始文件与许可，确认本地适配文件存在。适配行为由编辑器和协作测试验证。

正式 `/canvas` 由前端的 [YjsCanvasWorkspace](../frontend/src/components/canvas/yjs-workspace.tsx) 装配。前端 [canvas-editor](../frontend/src/components/canvas-editor/) 维护产品界面、节点、交互策略及业务接入。[宿主适配器](../frontend/src/components/canvas-editor/hooks/use-canvas-sdk.ts) 把当前图、视口、选择和个人历史提供给 SDK。节点、连线和协作者轮廓共享同一局部预览。业务 Yjs 会话仍是持久位置的来源。

升级时先切换到使用 Yjs 协议的前端，确认旧连接退出后再移除旧服务。回退时先恢复兼容服务，再恢复旧前端。保留原有数据库、历史和文档。

React、Tiptap、ProseMirror、Yjs 的实例一致性由前端包边界测试检查。服务 Dockerfile 使用协作运行时代码与私有 RPC 合同；前端 UI 由 Next.js 编译。来源清单记录最初导入的历史路径，许可见前端声明。

验证命令：

- Canvas 与前端构建及验证见 [CI 工作流](../.github/workflows/ci.yml)。
- 独立交互夹具：在 frontend 执行 `pnpm canvas:browser`，打开 `/tests/browser/canvas.html`。夹具使用合成数据，不代表真实身份、供应商或生产接受。

存储评估见[SQLite 调研](../workspace/content/research/58-2026-11-16-画布存储压力与SQLite适配评估.md)，实际验证见[计划13](../workspace/content/plan/13-画布编辑与素材实施计划.md)。

## 独立 Canvas MCP 本地联调

用两个空白隔离库联调。Backend 库加载 `backend/db/schema.sql` 和 `backend/db/data.sql`，Canvas 库加载 `backend/db/canvas.sql`。为 Go Canvas 配置一个仅继承 `glowloom_canvas` 的专用登录。启动会校验独立 schema 和实际登录角色。 [数据库规范](../backend/AGENTS.md) · [Canvas 空库入口](../backend/db/canvas.sql)

| 进程                                     | 本地配置                                                                                                                                                                                                                                                                                             |
| ---------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Backend API、Relay、Media 和 Flow Worker | Backend 启用 Access 会话协议、`GLOWLOOM_AGENT_BUSINESS_GRPC_ADDR` 和 `GLOWLOOM_CANVAS_AUTHORITY_TOKEN`。跨库流程联调另设 `GLOWLOOM_CANVAS_LIFECYCLE_ORIGIN=grpc://127.0.0.1:4411` 和专用 `GLOWLOOM_CANVAS_SERVICE_TOKEN`                                                                             |
| Go Canvas                                | 在 `backend` 运行 `go run ./cmd/glowloom --role=canvas`。配置独立 `GLOWLOOM_CANVAS_DB_DSN`、两个方向与 Backend 匹配的令牌、`GLOWLOOM_CANVAS_AUTHORITY_ORIGIN`、同源前台 `GLOWLOOM_PUBLIC_ORIGIN` 及 Node Yjs 地址和令牌。HTTP/MCP 默认监听 `127.0.0.1:4410`，生命周期 gRPC 默认监听 `127.0.0.1:4411` |
| Agent                                    | 启动时设置 `GLOWLOOM_AGENT_CANVAS_MCP_ORIGIN=http://127.0.0.1:4410`，从绑定了明确画布的会话发起运行                                                                                                                                                                                                  |
| 前端                                     | 启动开发服务器前设置 `GLOWLOOM_CANVAS_LIVE_ORIGIN=http://127.0.0.1:4410`，浏览器继续通过原同源 WebSocket 地址连接                                                                                                                                                                                    |

也可按[仓库本地部署说明](../README.md)启动基础设施并准备独立库、Access 会话和令牌，再从仓库根目录执行 `docker compose up -d --build --wait`。Compose 接入 `canvas:4410` 的 MCP 与同源实时代理、`canvas:4411` 的生命周期 RPC 和 `backend:4403` 的鉴权 RPC。

在 `backend` 运行 `go test -race ./tests/canvas -run '^TestIndependentCanvas' -count=1 -v`。设置 `GLOWLOOM_TEST_CANVAS_DB_DSN`、`GLOWLOOM_TEST_CANVAS_SERVICE_DB_DSN`、`GLOWLOOM_TEST_CANVAS_AUTHORITY_DB_DSN`、`GLOWLOOM_TEST_CANVAS_REDIS_URL` 和隔离的测试存储配置，Canvas 测试库名为 `canvas_service_test`。浏览器验收时在 `frontend` 启动 `pnpm canvas:browser`，设置 `GLOWLOOM_TEST_CANVAS_BROWSER_VITE=http://127.0.0.1:5198` 和 `GLOWLOOM_TEST_CANVAS_BROWSER_EXE` 指向 Chrome。设置 `GLOWLOOM_TEST_CANVAS_KAFKA_BROKERS` 可验收创建和撤权事件的真实 Kafka 重放。实际 Pi 工具循环使用脚本化模型，执行前需安装 Canvas、Agent 与前端依赖，并编译 Node Yjs 运行时。

这些配置用于隔离验收。Canvas 可用 `GLOWLOOM_KAFKA_BROKERS` 发布自身的事务 outbox，Backend Relay 消费主画布内容更新并更新项目最近活动。已入库素材通过 Backend 的版本化事实校验，再由 Canvas 在提交事务中校验回收屏障。资产写入、项目复制和到期清理、生成绑定及分镜卡片经生命周期 RPC 提交。项目复制修复命令也需要生命周期地址和令牌。 [独立 Canvas 切换设计](../workspace/content/design/59-独立Canvas服务架构设计.md)

## 存量画布离线搬迁

从停写后的 Backend 备份或受保护的源库执行。先确认项目复制、素材回收和画布工具调用均已收敛，且源库的画布 outbox 已投递。目标数据库使用 `backend/db/canvas.sql` 初始化。操作凭据须能锁定源表和写入空目标库。运行服务仍使用各自的受限登录。

设置 `GLOWLOOM_CANVAS_CUTOVER_SOURCE_DSN` 和 `GLOWLOOM_CANVAS_CUTOVER_TARGET_DSN`，在 `backend` 执行 `go run ./cmd/glowloom canvas-cutover` 做回滚验证。确认输出的行数和 SHA-256，保持源库停写，再用 `-commit` 提交，并比对同一组校验值。工具复制主画布绑定、图、协作状态及历史、未过期的画布管理回执和可重放的 MCP 回执，并初始化已完成素材回收的屏障。提交前校验目标外键和每张表的内容摘要，目标库已有业务数据时退出。

### 独立库回归

后端 CI 使用专用的 `canvas_cutover_source` 和 `canvas_cutover_target`。产品回归只接受这两个库名以及合成账号。测试会临时将源库的 `canvas` 改名为 `archived_cutover_canvas`，测试结束时恢复，禁止指向共享库。运行入口见 [CI](../.github/workflows/ci.yml) 的独立 Canvas 浏览器作业。

存量迁移须先停写、备份并完成真实事件投递，保留源库用于回滚核验。离线命令会检查活动连线端点、输入版本、协作头、主画布登记及目标库外键。既有独立库的运维升级需核对 [Canvas 权限](../backend/db/canvas.sql) 中到期清理所需的列更新和历史清理权限。空库初始化脚本不能直接用于升级。

切换后，Backend 的 API、任务执行器和事件消费者都必须配置 Canvas 生命周期服务。服务不可达时请求失败或进入待确认状态，禁止恢复本地读写。单库路由只由 `backend/tests/routerfixture` 装配。执行 `go test ./tests/boundaries -run TestCanvasSQLStaysWithOwner` 可检查跨模块 SQL。

现有库切换前核对项目创建回执、邀请链接、授权失效触发器、生成输出序号和回收围栏。切换时解除项目主画布指向旧库的外键，归档旧 schema 并撤销应用账号访问权。恢复写入之后，不可直接切回归档库，必须先对账新增写入。Kafka 应按当前生产者的完整 topic 名建置并检查消费者积压。

## 浏览器编辑器 SDK

### 安装到独立项目

在织光仓库根目录运行 `pnpm --dir canvas pack:sdk`，得到 `canvas/artifacts/glowloom-canvas-0.1.0.tgz`。独立包只公开 `/editor`、`/react`、`/sync`、`/sync/react` 四个入口。业务字段、表单联动和请求由前端页面处理。同步内部复用现有 Yjs 文档模型。压缩包提供 ESM 与类型声明，包含 Infinite Canvas 的许可和源码对照。独立应用可直接从本地文件安装，无需启动 NestJS。

```sh
pnpm add ./glowloom-canvas-0.1.0.tgz react@19.2.8 react-dom@19.2.8 yjs@13.6.33
# 使用下方 Awareness 示例时安装
pnpm add y-protocols@1.0.7
```

### 挂载 React 画布

容器需要有明确尺寸。最简用法是 `<Canvas />`。可从 `@glowloom/canvas/editor` 单独导入 `createEditor`、图操作和类型，React 组件与 Hook 从 `@glowloom/canvas/react` 导入。浏览器宿主需要同一份 React 和 React DOM 19.2。

```tsx
'use client';
import {
  Canvas,
  definePlugin,
  useEditor,
  useValue,
} from '@glowloom/canvas/react';

const notes = definePlugin({
  id: 'notes',
  nodes: [
    {
      type: 'note',
      defaultSize: {width: 200, height: 120},
      getDefaultProps: () => ({text: '分镜草稿'}),
      component: ({shape}) => <article>{String(shape.props.text)}</article>,
    },
  ],
  commands: [
    {
      id: 'notes.add',
      title: '添加便签',
      locations: ['canvas.toolbar', 'canvas.contextMenu'],
      enabled: editor => !editor.getState().readOnly,
      run(editor) {
        const id = crypto.randomUUID();
        const {x, y} = editor.getViewportCenter();
        editor
          .createShape({type: 'note', id, x: x - 100, y: y - 60})
          .select(id);
      },
    },
  ],
});

function Selection() {
  const editor = useEditor();
  const count = useValue(e => e.getSelectedIds().length);
  return count ? (
    <button
      style={{position: 'absolute', bottom: 8, left: 8}}
      onClick={() => editor.zoomToSelection()}
    >
      定位选中的 {count} 个节点
    </button>
  ) : null;
}

export function Board() {
  return (
    <div style={{height: '75vh'}}>
      <Canvas
        plugins={[notes]}
        components={{InFrontOfCanvas: Selection}}
        onMount={editor => {
          if (!editor.getShape('first')) {
            editor.createShape({id: 'first', type: 'note', x: 80, y: 100});
          }
        }}
      />
    </div>
  );
}
```

- `editor` 和 `store` 二选一，均省略时创建本地编辑器。外部实例需要在 React 重渲染间保持稳定。非 React 宿主可以从 `/react` 导入 `mountCanvas(container, editor, renderers)`，卸载时调用返回值的 `dispose()`。
- `shapeUtils` 可以单独注册节点渲染器。`components` 可替换 `Toolbar`、`ContextMenu`，在世界坐标的 `OnTheCanvas` 或屏幕坐标的 `InFrontOfCanvas` 加界面。`hideUi` 隐藏默认工具栏和右键菜单。`screenToPage` 使用容器内坐标，处理浏览器事件时先减去容器左上角。
- 在独立画布为节点定义 `minSize` 限制最小尺寸，`keepAspectRatio: shape => true` 锁定当前宽高比，`canResize: false` 隐藏手柄。聚焦手柄后可用方向键调整，按住 Shift 每次移动 10 个画布单位。
- `onMount` 可以返回清理函数。React Strict Mode 会重放挂载。插件定义应保持稳定，`setup` 中用 `listen` 订阅状态、`on` 和 `emit` 处理实例内事件、`onCleanup` 回收资源。异步逻辑在写操作前检查 `signal.aborted`。插件与宿主同权运行，仅传入可信代码。
- `editor.plugins.run(id, ...args)` 执行命令，`canRun` 查询可用性。`input` 校验第一个参数，`output` 校验返回值。可见命令需要 `title`，同一实例内插件 ID、命令 ID 和节点类型分别唯一。自定义工具栏用 `useCommands('canvas.toolbar')` 订阅。
- `editor.transact(ops, options)` 把一组合法操作写成一个历史步骤。`getSnapshot()` 可序列化文档，节点 `props` 用 JSON 值。`loadSnapshot` 用于替换本地文档。工具、选区和视口只属于当前编辑器。`editor.listen((current, previous) => …)` 返回取消函数，比较 `nodes` 和 `connections` 引用即可过滤纯视图变化。
- 选中画布后，V 选择，H 或按住空格平移，Shift 多选，Shift + 1 / 2 适应全部或选区。Ctrl 或 Command 配合 G 编组、Shift + G 解组、C / V 在同一画布内复制粘贴、D 创建副本、Z 撤销、Shift + Z 重做。快捷键保留输入框、输入法和弹层的按键处理。

### 独立应用的多人协作

React 可以直接使用 `useSync` 管理生命周期。宿主的 `connect` 在鉴权和首次同步完成后返回 `{doc, awareness?, dispose?}`。组件重渲染会复用会话，房间、账号或写权限改变时会取消旧请求并重新连接。异步连接应监听 `signal` 并为当前请求独占的资源提供清理函数。晚到的连接会直接释放。

```tsx
'use client';
import {Canvas} from '@glowloom/canvas/react';
import {useSync, type SyncOptions} from '@glowloom/canvas/sync/react';

export function SharedBoard(options: SyncOptions) {
  const sync = useSync(options);
  return <Canvas store={sync} />;
}
```

直接传入同步状态时，Canvas 等待首次同步，失败显示重连按钮，成功后自动绑定 store 和在线成员。需要自定义加载和失败界面时，可按下例读取状态。非 React 应用可以从 `@glowloom/canvas/sync` 调用 `createSyncSession(options)`，先订阅 `subscribe`，调用 `start()` 打开，使用 `getSnapshot()` 读取状态，离开时取消订阅并 `stop()`。

已有标准 [y-websocket](https://github.com/yjs/y-websocket) 房间时，安装 `pnpm add y-websocket@3.1.0`，传入官方类和基础地址。连接器只负责接入客户端。房间 ID 编码为一个路径段，地址中不放令牌。生产部署使用 WSS，在服务端验证登录凭证、Origin、房间及写权限。`actorId` 用于显示，`writable` 只限制当前客户端。织光正式画布有独立的鉴权和回执协议，不能将它的地址交给标准 Yjs provider。

```tsx
'use client';
import {Canvas} from '@glowloom/canvas/react';
import {useSync} from '@glowloom/canvas/sync/react';
import {createWebSocketConnector} from '@glowloom/canvas/sync';
import {WebsocketProvider} from 'y-websocket';

const connect = createWebSocketConnector(
  WebsocketProvider,
  'wss://example.com/boards',
);

export function Room(props: {
  roomId: string;
  actorId: string;
  writable: boolean;
}) {
  const sync = useSync({...props, connect});
  if (sync.status === 'loading') return <span role="status">正在同步</span>;
  if (sync.status === 'error')
    return <button onClick={sync.retry}>重新连接</button>;
  return (
    <div style={{height: '75vh'}}>
      {sync.connectionStatus === 'reconnecting' && (
        <span role="status">正在重连</span>
      )}
      <Canvas store={sync.store} presence={sync.presence} />
    </div>
  );
}
```

#### 同一页面连接多个房间

每个房间挂载一个调用 `useSync` 的组件，多个组件可以共用一个连接器。若房间分布在不同实例，传入宿主的 `resolve`，它负责按房间选择地址和刷新登录凭据。下面的 `lookup` 由使用端实现，返回不含房间 ID 的 WebSocket 基础地址。相同租户和房间的所有地址必须指向同一份文档。

```tsx
import {WebsocketProvider} from 'y-websocket';
import {
  createWebSocketConnector,
  type CanvasConnectionRequest,
} from '@glowloom/canvas/sync';

export function roomConnector(
  scope: string,
  lookup: (request: CanvasConnectionRequest) => Promise<string>,
) {
  return createWebSocketConnector(WebsocketProvider, {
    key: scope,
    resolve: lookup,
  });
}
```

- `key` 标识租户或路由范围，不能放凭据。相同房间 ID 切换租户时必须换 key。独立会话各自持有文档、在线状态、历史和取消信号。
- 首次接入、断线重拨和页面缓存恢复都重新执行动态解析。宿主可根据 `roomId` 与 `actorId` 调用业务接口，并将 `signal` 交给请求。每次解析和每次握手默认分别限时 15 秒。取消后晚到结果无效。默认将 fetch 的 TypeError 和超时视为临时故障，使用端可传 shouldRetry(error) 区分服务不可用和权限拒绝。首次解析最多额外重试 3 次，已接入的房间遇到临时故障会保留文档并持续退避重试。权限拒绝请抛出普通 Error 或让 shouldRetry 返回 false。服务端永久关闭也不会自动重试。
- 地址解析不能替代服务端鉴权。访问被撤销时，宿主服务须终止已有连接并拒绝后续写入。需要自定义握手、签名参数或不同协议时，直接传入宿主实现的 `connect`，由宿主管理传输。

#### 高频同步与重连

标准连接器立即发送首笔编辑，连续编辑约每 33 毫秒用 Y.mergeUpdates 合并发送。积累到 64 条或 64 KiB 时提前发送。握手和控制消息直发。主动关闭时尝试发送剩余更新，异常断线时依赖同一份内存文档在重连后补齐差异。关闭页面前仍应等待宿主的持久化确认。

光标和拖动预览只发送最新状态。自定义传输可从 `@glowloom/canvas/sync` 导入 `createPresenceScheduler(send)`，用 `schedule(delayMs)` 合并通知、`cancel()` 取消待发送状态。持久变更不能用此方式丢弃中间操作。`reconnectDelay(failures, baseMs, capMs)` 提供带抖动的指数退避，宿主保留原有的认证、额度、业务回执和重试判断。

#### 文档初始化与恢复

服务端先用下方种子初始化房间。连接器关闭跨标签页广播，首次同步默认等 15 秒。短暂掉线保留同一文档，provider 重连后继续同步。永久关闭会释放文档，未送达的修改没有持久保证。正常离页时主动通知离开，强制断线后的在线标记由房间服务移除，可能延迟至 Awareness 过期。在线状态不代表已持久化。自定义传输可通过 `connect.key` 区分同名房间的不同端点，也可返回 `connection.status()` 和 `connection.subscribe()` 报告状态。

以下是同一套底层接口的使用方式，适用于自行管理实例生命周期的宿主。新文档只在可信端初始化一次。把 `Y.encodeStateAsUpdate(createYjsDocument())` 的结果保存为种子，每个客户端在首次同步完成后用同一份状态创建 store。网络传输、重连、房间鉴权和持久化由接入方的 Yjs provider 负责。以下函数用于已收到初始二进制数据的客户端，传输层还需双向同步后续 Yjs update 和 Awareness。

```ts
import * as Y from 'yjs';
import {Awareness} from 'y-protocols/awareness';
import {createYjsStore, createAwarenessPresence} from '@glowloom/canvas/sync';

export function openBoard(
  initial: Uint8Array,
  actorId: string,
  writable: boolean,
) {
  const doc = new Y.Doc();
  Y.applyUpdate(doc, initial);
  const awareness = new Awareness(doc);
  const store = createYjsStore(doc, {
    readOnly: !writable,
    onError: console.error,
  });
  const presence = createAwarenessPresence(awareness, {actorId, writable});
  return {
    doc,
    awareness,
    store,
    presence,
    dispose() {
      presence.dispose();
      store.dispose();
      awareness.destroy();
      doc.destroy();
    },
  };
}
```

将 `store`、`presence` 传给 `<Canvas store={store} presence={presence} />`。已有 provider 时复用它的 doc 和 awareness，并由其所有者管理销毁。组件卸载后释放当前会话资源。`usePeers()` 订阅在线协作者。光标、选区和拖动预览只走临时通道，不能据此授权。个人撤销只跟踪本实例的修改。无效远端更新会保留最后的有效画面并暂停写入，收到完整有效状态后恢复。

独立文档使用 `infinite-canvas/1` 标记，拒绝整图覆盖和织光业务文档。普通 `props.text` 按属性合并，同时修改同一字段不保证逐字符合并。织光业务富文本继续使用已有的 Tiptap / Yjs 绑定。

### 复用已有协作会话

已有房间服务可以实现 `SyncSession<T>`。只需提供 `start()`、`stop()`、`subscribe(notify)` 和 `getSnapshot()`。快照变化时替换引用并通知订阅者。使用 `const view = useSync({session})` 读取原类型的快照。每个房间实例只挂载一次这个 Hook，子组件使用同一个会话。按账号、空间和房间确定实例，重渲染保持引用稳定，切换时创建新实例。构造期间不要连接网络。组件卸载时 Hook 关闭会话。

`usePresence(source)` 可供画布外的成员列表和画布内的光标层共用。数据源提供稳定的 `subscribePresence` 和 `getPresence`，可选 `getLocalActivity`。Hook 保留扩展成员字段。在线信息独立更新，不触发文档提交。宿主仍负责服务端鉴权和持久化确认。

### 为织光现有画布加功能

织光的正式画布和短剧场景封面使用 frontend 的 `createCanvasSession` 统一读取 CSRF 和校验续期账号。它们各自创建会话，权限、素材、任务等业务逻辑保留在使用端。

在客户端组件中向 `ServiceCanvasWorkspace` 或 `YjsCanvasWorkspace` 传入 `plugins` 和 `onEditorMount`。例如下面的命令同时出现在“更多画布操作”和右键菜单里。

```ts
import {definePlugin} from '@glowloom/canvas/react';

export const insertText = definePlugin({
  id: 'storyboard',
  commands: [
    {
      id: 'storyboard.insertText',
      title: '插入文本节点',
      locations: ['canvas.toolbar', 'canvas.contextMenu'],
      enabled: e => !e.getState().readOnly,
      run: e => e.plugins.run('glowloom.create', 'text', e.getViewportCenter()),
    },
  ],
});
```

- 业务节点可以通过 `nodes` 替换已知类型的显示。新增可持久化的业务类型需要相应的数据合同和准入支持。注册一个 React 组件不会扩展服务端白名单。
- 移动、单独改标题、删除、解组、选择、视口、撤销和重做走宿主能力。业务创建、分组、连接及定位使用 `glowloom.create(type, position?)`、`glowloom.group()`、`glowloom.connect(from, to)`、`glowloom.focus(id)`。这些是传给 `editor.plugins.run` 的命令名和参数。宿主每次只接受一个受支持的文档操作，批量移动可使用 `moveShapes`。整图替换、任意属性覆盖等请求会被拒绝。
- 正式画布通过 `useSync({session: client})` 托管已有的 `CanvasYjsLiveSession`。页面保留保存提示、权限变化、业务节点及冲突恢复，继续使用现有的 WebSocket 会话、Go Canvas 鉴权与持久化、Node 候选计算和个人历史。编辑器状态在宿主提交 React 更新后发布，服务端确认以现有协作会话为准。账号或画布变化时重新绑定编辑器，原插件失效。

### 本地验证

在仓库根目录使用 Node 24 和项目指定版本的 pnpm。

```sh
pnpm --dir canvas install --frozen-lockfile
pnpm --dir canvas test
pnpm --dir frontend install --frozen-lockfile
pnpm --dir frontend canvas:browser
```

打开[双人分镜板](http://127.0.0.1:5198/tests/browser/canvas-sdk.html)，另开终端运行 `node frontend/tests/browser/check-canvas-sdk.mjs`。这个[示例](../frontend/tests/browser/canvas-sdk.tsx)在内存中传输两个 Y.Doc 的二进制更新，不连接业务服务。修改 SDK 后重新构建 canvas，再刷新 frontend 的 `file:../canvas` 依赖并重启 Vite。

需要离线演示时，在仓库根目录运行 `node frontend/tests/browser/build-canvas-sdk-demo.mjs`，再用浏览器打开 `canvas/artifacts/canvas-sdk.html`。演示只在当前页面运行，刷新重置。运行 `node frontend/tests/browser/check-canvas-sdk.mjs --offline` 可以断网验证同一套操作。

正式组件的双账号测试见 [check-yjs-plugins.mjs](../frontend/tests/browser/check-yjs-plugins.mjs)。使用 [TestYjsBrowserFixture](../backend/tests/canvas/yjs_browserqa_test.go) 和 `browserqa` 构建标签准备独立的合成测试库与浏览器夹具后，执行 `node frontend/tests/browser/check-yjs-plugins.mjs <browser-fixture.json 的路径>`。该测试会修改测试画布。
