import { afterEach, expect, it, jest } from "@jest/globals";
import { CanvasSceneSync } from "@/components/canvas-editor/tldraw/sync";
import {
  nodeShapeId,
  sceneRecords,
} from "@/components/canvas-editor/tldraw/scene";
import type { CanvasNodeData } from "@/components/canvas-editor/types/canvas";

const rooms = new Set<CanvasSceneSync>();
afterEach(() => {
  for (const room of rooms) room.stop();
  rooms.clear();
  jest.useRealTimers();
});

function transport(
  room = new CanvasSceneSync(),
  epoch = "epoch",
  destinations?: Map<string, { x: number; y: number }>,
) {
  rooms.add(room);
  const sent: {
    type: string;
    body: {
      type: string;
      clientClock?: number;
      diff?: Record<string, unknown>;
      connectRequestId?: string;
      roomId?: string;
      lastServerClock?: number;
    };
    scene?: { clientClock: number };
  }[] = [];
  const socket = {
    readyState: WebSocket.OPEN,
    send: (data: string) => sent.push(JSON.parse(data)),
    close: jest.fn(),
  } as unknown as WebSocket;
  room.attach(
    socket,
    "actor",
    "client",
    epoch,
    () => {},
    () => destinations,
  );
  expect(sent[0]?.body.type).toBe("connect");
  const accept = (readOnly = false) => {
    const shape = sceneRecords({
      nodes: [
        {
          id: "a",
          type: "text",
          width: 320,
          height: 180,
          position: { x: 24, y: 8 },
        } as CanvasNodeData,
      ],
      connections: [],
    })[0];
    room.receive(
      {
        type: "connect",
        connectRequestId: sent[0].body.connectRequestId,
        serverClock: 7,
        isReadonly: readOnly,
        hydrationType: "wipe_all",
        diff: { [shape.id]: ["put", shape] },
      },
      epoch,
    );
    expect(room.hydrated).toBe(true);
    room.receive(
      { type: "custom", data: { type: "scene_room", id: "incarnation" } },
      epoch,
    );
  };
  return { room, sent, socket, accept };
}
const move = (clientClock: number, coords: Record<string, number>) => ({
  type: "push",
  clientClock,
  diff: {
    "shape:a": [
      "patch",
      Object.fromEntries(
        Object.entries(coords).map(([k, v]) => [k, ["put", v]]),
      ),
    ],
  },
});

it("仅完全覆盖横纵坐标的后续移动可提前结算旧时钟，最新移动随持久提交发送", async () => {
  const { room, sent, socket } = transport();
  room.settle(true);
  room.sendMessage(move(1, { x: 1, y: 2 }));
  room.sendMessage(move(2, { x: 2 }));
  expect(sent).toHaveLength(1);
  room.sendMessage(move(3, { x: 4, y: 0 }));
  expect(sent.slice(1).map((e) => e.body.clientClock)).toEqual([1, 2]);
  await room.submit(socket, { epoch: "epoch", updateId: "write" });
  expect(sent[3]).toMatchObject({
    type: "tldraw_commit",
    op_id: "write",
    scene: { clientClock: 3 },
  });
  room.settle(false);
  expect(sent).toHaveLength(4);
});

it("按 UTF-8 字节限制附带场景，超大变更只结算原时钟，保留服务端下发的记录", async () => {
  const { room, sent, socket } = transport();
  room.settle(true);
  const push = (clientClock: number, length: number) => ({
    type: "push",
    clientClock,
    diff: { "shape:a": ["put", { id: "shape:a", label: "图".repeat(length) }] },
  });
  room.sendMessage(push(1, 300_000));
  await room.submit(socket, { epoch: "epoch", updateId: "large" });
  expect(sent[1].scene === undefined).toBe(true);
  room.settle(false);
  expect(sent[2].body.clientClock).toBe(1);
  expect(JSON.stringify(sent[2].body)).toContain("图");
  room.sendMessage(push(2, 750_000));
  expect(sent[3].body.clientClock).toBe(2);
  expect(sent[3].body.diff).toEqual({});
  expect(socket.close).not.toHaveBeenCalled();
});

it("创建删除和连线保持顺序，待处理帧分批发送，断线清理未发送的旧时钟", async () => {
  jest.useFakeTimers();
  const { room, sent, socket } = transport();
  room.settle(true);
  for (let i = 0; i < 12; i++) {
    const push = {
      type: "push",
      clientClock: i,
      diff: { ["binding:" + i]: ["remove"] },
    };
    room.sendMessage(push);
  }
  expect(sent).toHaveLength(1);
  room.settle(false);
  expect(sent.slice(1).map((e) => e.body.clientClock)).toEqual([0, 1, 2, 3]);
  jest.advanceTimersByTime(16);
  expect(sent.slice(5).map((e) => e.body.clientClock)).toEqual([4, 5, 6, 7]);
  room.close();
  jest.advanceTimersByTime(32);
  expect(sent).toHaveLength(9);
  await expect(
    room.submit(socket, { epoch: "epoch", updateId: "stale" }),
  ).rejects.toThrow("画布会话已切换");
});

it("重连带上同一房间的 SDK 时钟与实例标识，历史恢复新开场景并忽略旧帧", () => {
  const { room, accept } = transport();
  accept();
  const first = room.store;
  room.close();
  const retry = transport(room);
  expect(retry.sent[0].body).toMatchObject({
    lastServerClock: 7,
    roomId: "incarnation",
  });
  expect(room.store).toBe(first);
  room.close();
  const next = transport(room, "restored");
  expect(next.sent[0].body.roomId).toBeUndefined();
  expect(next.sent[0].body.lastServerClock).toBe(-1);
  expect(room.store).not.toBe(first);
  expect(() => room.receive(null, "epoch")).not.toThrow();
  expect(() => room.receive(null, "restored")).toThrow("画布同步消息无效");
});

it.each([true, false])(
  "重连恢复未确认的往返落点，不能写入只读场景或复活删除节点 (只读 %s)",
  (readOnly) => {
    const targets = new Map([
      ["a", { x: 0, y: 0 }],
      ["deleted", { x: 0, y: 0 }],
    ]);
    const { room, accept } = transport(undefined, "epoch", targets);
    room.settle(true);
    accept(readOnly);
    expect(room.store.get(nodeShapeId("a"))).toMatchObject(
      readOnly ? { x: 24, y: 8 } : { x: 0, y: 0 },
    );
    expect(room.store.get(nodeShapeId("deleted"))).toBeUndefined();
  },
);

it("只显示可编辑队友带原始坐标的拖动，离线后立即移除预览", () => {
  const { room } = transport();
  const paint = jest.fn();
  const release = room.trackPreviews(paint);
  const activity = {
    kind: "move" as const,
    nodeIds: ["a"],
    positions: [{ x: 50, y: 10 }],
    origins: [{ x: 20, y: 0 }],
  };
  room.showPreviews([{ activity, writable: false }]);
  expect(paint).toHaveBeenCalledTimes(1);
  room.showPreviews([{ activity, writable: true }]);
  expect(paint).toHaveBeenLastCalledWith(
    new Map([["a", { position: { x: 50, y: 10 }, origin: { x: 20, y: 0 } }]]),
  );
  room.close();
  expect(paint).toHaveBeenLastCalledWith(new Map());
  release();
});

it("握手超时仅重连未响应的房间，销毁和旧连接的计时器不影响新连接", () => {
  jest.useFakeTimers();
  const first = transport();
  expect(first.room.awaitingHandshake).toBe(true);
  jest.advanceTimersByTime(59_000);
  first.room.close();
  const second = transport(first.room);
  jest.advanceTimersByTime(1_000);
  expect(first.socket.close).not.toHaveBeenCalled();
  expect(second.socket.close).not.toHaveBeenCalled();
  second.accept();
  expect(second.room.awaitingHandshake).toBe(false);
  second.room.close();
  const third = transport(second.room);
  jest.advanceTimersByTime(60_000);
  expect(second.socket.close).not.toHaveBeenCalled();
  expect(third.socket.close).toHaveBeenCalledTimes(1);
});

it("席位授予只续接 SDK，沿用原业务连接、房间时钟和卡片", async () => {
  const { room, accept, socket, sent } = transport();
  accept(true);
  const store = room.store;
  room.receive(
    { type: "custom", data: { type: "scene_access", writable: true } },
    "epoch",
  );
  await Promise.resolve();
  expect(socket.close).not.toHaveBeenCalled();
  expect(room.store).toBe(store);
  expect(store.get(nodeShapeId("a"))).toMatchObject({ x: 24, y: 8 });
  const hello = sent.filter(({ body }) => body.type === "connect");
  expect(hello).toHaveLength(2);
  expect(hello[1].body).toMatchObject({
    lastServerClock: 7,
    roomId: "incarnation",
  });
});
