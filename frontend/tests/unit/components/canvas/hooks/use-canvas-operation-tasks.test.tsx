import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { SWRConfig } from "swr";

import { afterEach, beforeEach, expect, it, jest } from "@jest/globals";

import { mockFn } from "../../../../test-mocks";

const api = (() => ({ list: mockFn(), error: mockFn() }))();

jest.doMock("@/api/operations", () => ({ listCanvasOperationNodes: api.list }));

jest.doMock("@/components/feedback/notification", () => ({
  toast: { error: api.error },
}));

const { useCanvasOperationTasks } =
  require("@/components/canvas/hooks/use-canvas-operation-tasks") as typeof import("@/components/canvas/hooks/use-canvas-operation-tasks");

const { RequestError, sessionCancellation } =
  require("@/lib/request") as typeof import("@/lib/request");

const projectID = "11111111-1111-4111-8111-111111111111";
const canvasID = "22222222-2222-4222-8222-222222222222";
const nodeID = "33333333-3333-4333-8333-333333333333";
const operationID = "44444444-4444-4444-8444-444444444444";
const oldOperationID = "55555555-5555-4555-8555-555555555555";
const otherNodeID = "66666666-6666-4666-8666-666666666666";
const props = { projectID, canvasID, identity: "actor/scope" };
const task = (operation_id = operationID, node_id = nodeID) => ({
  node_id,
  operation_id,
});
function wrapper() {
  const cache = new Map();
  return function Wrapper({ children }: { children: ReactNode }) {
    return (
      <SWRConfig value={{ provider: () => cache, dedupingInterval: 0 }}>
        {children}
      </SWRConfig>
    );
  };
}
beforeEach(() => {
  api.list.mockReset().mockResolvedValue({ items: [] });
  api.error.mockReset();
});
afterEach(cleanup);
it.each([true, false])(
  "助手回执必须由画布绑定再次核实，匹配结果为 %s",
  async (matches) => {
    const client = {
      getPresence: () => [],
      subscribePresence: () => () => {},
      notifyOperation: mockFn(),
    };
    api.list.mockImplementation(async (params: { node_id?: string }) => ({
      items: params.node_id
        ? [task(matches ? operationID : oldOperationID)]
        : [],
    }));
    const { result, rerender } = renderHook(
      () =>
        useCanvasOperationTasks({
          ...props,
          client,
          admission: { nodeID, operationID },
        }),
      { wrapper: wrapper() },
    );
    await waitFor(() => expect(api.list).toHaveBeenCalledTimes(2));
    await act(async () => {});
    rerender();
    expect(api.list).toHaveBeenCalledTimes(2);
    expect(result.current.tasks[nodeID]).toBe(
      matches ? operationID : undefined,
    );
    expect(client.notifyOperation).toHaveBeenCalledTimes(matches ? 1 : 0);
  },
);

it("切换身份时丢弃原会话延迟的助手任务回执", async () => {
  let resolve!: (page: unknown) => void;
  const delayed = new Promise((done) => {
    resolve = done;
  });
  api.list.mockImplementation(({ node_id }: { node_id?: string }) =>
    node_id ? delayed : Promise.resolve({ items: [] }),
  );
  const { result, rerender } = renderHook(
    (first: boolean) =>
      useCanvasOperationTasks({
        ...props,
        identity: first ? props.identity : "other",
        admission: first ? { nodeID, operationID } : undefined,
      }),
    { initialProps: true, wrapper: wrapper() },
  );
  await waitFor(() => expect(api.list).toHaveBeenCalledTimes(2));
  rerender(false);
  await act(async () => {
    resolve({ items: [task()] });
    await delayed;
  });
  expect(result.current.tasks).toEqual({});
});
it("只分页读取节点映射，不读取完整任务历史", async () => {
  api.list
    .mockResolvedValueOnce({ items: [task()], next_cursor: "next" })
    .mockResolvedValueOnce({ items: [task(oldOperationID, otherNodeID)] });
  const { result } = renderHook(() => useCanvasOperationTasks(props), {
    wrapper: wrapper(),
  });
  await waitFor(() =>
    expect(result.current.tasks).toEqual({
      [nodeID]: operationID,
      [otherNodeID]: oldOperationID,
    }),
  );
  expect(api.list.mock.calls[1][0]).toMatchObject({
    pid: projectID,
    canvas_id: canvasID,
    cursor: "next",
  });
});
it("新操作先到，迟到的首次读取仍恢复其余节点；旧回执不清除新任务", async () => {
  let reply!: (page: unknown) => void;
  api.list.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        reply = resolve;
      }),
  );
  const { result } = renderHook(() => useCanvasOperationTasks(props), {
    wrapper: wrapper(),
  });
  await waitFor(() => expect(api.list).toHaveBeenCalledTimes(1));
  act(() => result.current.register(nodeID, operationID));
  expect(result.current.tasks[nodeID]).toBe(operationID);
  await act(async () =>
    reply({ items: [task(oldOperationID), task(oldOperationID, otherNodeID)] }),
  );
  await waitFor(() =>
    expect(result.current.tasks).toEqual({
      [nodeID]: operationID,
      [otherNodeID]: oldOperationID,
    }),
  );
  act(() => result.current.complete(nodeID, oldOperationID));
  expect(result.current.tasks[nodeID]).toBe(operationID);
  act(() => result.current.complete(nodeID, operationID));
  expect(result.current.tasks[nodeID]).toBeUndefined();
  expect(api.list).toHaveBeenCalledTimes(1);
});
it("更换身份不带入本地增量或已展示过的任务", async () => {
  api.list.mockResolvedValue({ items: [task()] });
  const { result, rerender } = renderHook(
    (identity: string) => useCanvasOperationTasks({ ...props, identity }),
    { initialProps: props.identity, wrapper: wrapper() },
  );
  await waitFor(() => expect(result.current.tasks[nodeID]).toBe(operationID));
  act(() => {
    result.current.complete(nodeID, operationID);
    result.current.register(otherNodeID, oldOperationID);
  });
  expect(result.current.tasks).toEqual({ [otherNodeID]: oldOperationID });
  rerender("other/scope");
  await waitFor(() =>
    expect(result.current.tasks).toEqual({ [nodeID]: operationID }),
  );
});
it("队友操作只触发一次目标节点核验，光标、只读与重复包不发请求", async () => {
  let receive!: () => void;
  const unsubscribe = mockFn();
  let peer = {
    clientId: "peer",
    writable: false,
    actorId: "alice",
    updatedAt: "1",
    cursor: null,
    operation: { nodeId: nodeID, seq: 1 },
  };
  const client = {
    getPresence: () => [peer],
    subscribePresence: (listen: () => void) => {
      receive = listen;
      return unsubscribe;
    },
    notifyOperation: mockFn(),
  };
  const { result, unmount } = renderHook(
    () => useCanvasOperationTasks({ ...props, client }),
    { wrapper: wrapper() },
  );
  await waitFor(() => expect(api.list).toHaveBeenCalledTimes(1));
  act(() => {
    receive();
    receive();
  });
  await act(async () => {
    await new Promise((r) => setTimeout(r, 170));
  });
  expect(api.list).toHaveBeenCalledTimes(1);
  api.list.mockResolvedValue({ items: [task()] });
  peer = { ...peer, writable: true, updatedAt: "2" };
  act(() => {
    receive();
    receive();
  });
  // Verify the lookup is started synchronously, before waiting for its result.
  expect(api.list).toHaveBeenCalledTimes(2);
  await waitFor(() => expect(result.current.tasks[nodeID]).toBe(operationID));
  expect(client.notifyOperation).not.toHaveBeenCalled();
  expect(api.list.mock.calls[1][0]).toMatchObject({
    pid: projectID,
    canvas_id: canvasID,
    node_id: nodeID,
  });
  act(() => {
    result.current.complete(nodeID, operationID);
    receive();
    result.current.register(otherNodeID, oldOperationID);
  });
  expect(client.notifyOperation).toHaveBeenCalledWith(otherNodeID);
  peer = { ...peer, operation: { nodeId: otherNodeID, seq: 2 } };
  act(() => receive());
  unmount();
  expect(unsubscribe).toHaveBeenCalled();
  await new Promise((r) => setTimeout(r, 170));
  expect(api.list).toHaveBeenCalledTimes(2);
});
it("首个请求进行时合并后续提示，过期序号不会挤掉更新的节点", async () => {
  let receive!: () => void;
  let finish!: (page: unknown) => void;
  const peer = {
    clientId: "peer",
    writable: true,
    actorId: "alice",
    updatedAt: "1",
    cursor: null,
    operation: { nodeId: nodeID, seq: 1 },
  };
  const client = {
    getPresence: () => [peer],
    subscribePresence: (listen: () => void) => {
      receive = listen;
      return mockFn();
    },
    notifyOperation: mockFn(),
  };
  api.list.mockImplementation(({ node_id }) => {
    if (!node_id) return Promise.resolve({ items: [] });
    if (node_id === nodeID)
      return new Promise((resolve) => {
        finish = resolve;
      });
    return Promise.resolve({ items: [task(oldOperationID, otherNodeID)] });
  });
  const { result } = renderHook(
    () => useCanvasOperationTasks({ ...props, client }),
    { wrapper: wrapper() },
  );
  await waitFor(() => expect(api.list).toHaveBeenCalledTimes(2));
  act(() => {
    peer.operation = { nodeId: otherNodeID, seq: 3 };
    receive();
    receive();
    peer.operation = { nodeId: nodeID, seq: 2 };
    receive();
  });
  expect(api.list).toHaveBeenCalledTimes(2);
  await act(async () => finish({ items: [task()] }));
  await waitFor(() =>
    expect(result.current.tasks).toEqual({
      [nodeID]: operationID,
      [otherNodeID]: oldOperationID,
    }),
  );
  expect(api.list).toHaveBeenCalledTimes(3);
});

it.each([
  sessionCancellation(),
  new RequestError("not_found", 404),
  new RequestError("forbidden", 403),
])("切换空间或失去画布权限不提示重试旧任务（%s）", async (error) => {
  api.list.mockRejectedValue(error);
  await act(async () => {
    renderHook(() => useCanvasOperationTasks(props), { wrapper: wrapper() });
  });
  expect(api.list).toHaveBeenCalledTimes(1);
  expect(api.error).not.toHaveBeenCalled();
});

it("节点映射无效时通过统一通知提供重试", async () => {
  api.list.mockResolvedValue({ items: [task("bad")] });
  const { result } = renderHook(() => useCanvasOperationTasks(props), {
    wrapper: wrapper(),
  });
  await waitFor(() => expect(api.error).toHaveBeenCalled());
  expect(result.current.tasks).toEqual({});
  expect(api.error.mock.calls[0][1].action.label).toBe("重试");
});
it("重复分页游标时终止读取", async () => {
  api.list.mockResolvedValue({ items: [task()], next_cursor: "same" });
  renderHook(() => useCanvasOperationTasks(props), { wrapper: wrapper() });
  await waitFor(() => expect(api.error).toHaveBeenCalled());
  expect(api.list).toHaveBeenCalledTimes(2);
});

it("列表和分集阅读不请求画布任务，回到画布才恢复映射", async () => {
  api.list.mockResolvedValue({ items: [task()] });
  const { rerender } = renderHook(
    (enabled: boolean) => useCanvasOperationTasks({ ...props, enabled }),
    { wrapper: wrapper(), initialProps: false },
  );
  await act(async () => {});
  expect(api.list).not.toHaveBeenCalled();
  expect(api.error).not.toHaveBeenCalled();
  rerender(true);
  await waitFor(() => expect(api.list).toHaveBeenCalledTimes(1));
});
