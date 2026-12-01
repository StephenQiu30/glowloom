import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { useState, type ComponentProps } from "react";

import { afterEach, beforeEach, expect, it, jest } from "@jest/globals";

import { mockFn } from "../../../../test-mocks";

const api = (() => ({
  create: mockFn(),
  detail: mockFn(),
  list: mockFn(),
  preview: mockFn(),
  project: mockFn(),
  read: mockFn(),
  reconcile: mockFn(),
}))();

jest.doMock("@/api/media", () => ({
  createMediaTransfer: api.create,
  getMediaLibraryItem: api.detail,
  getMediaPreview: api.preview,
  getMediaTransfer: api.read,
  listMediaLibrary: api.list,
  reconcileMediaTransfer: api.reconcile,
}));

jest.doMock("@/api/projects", () => ({ getProject: api.project }));

jest.doMock("@/components/subjects/unified-voice-job", () => ({
  ...jest.requireActual<
    typeof import("@/components/subjects/unified-voice-job")
  >("@/components/subjects/unified-voice-job"),
  useSubjectVoiceJob: ({
    recovery,
  }: {
    recovery: { operation: { job: object } | null };
  }) => {
    const [job, setJob] = useState(() => recovery.operation?.job);
    return {
      active: false,
      phase: job ? "ready" : "idle",
      job,
      begin: () => {
        const next = {
          name: "生成音色",
          result: {
            asset_id: sourceAsset,
            asset_revision: 2,
            kind: "audio",
            library_item_id: sourceItem,
          },
        };
        recovery.operation = { job: next };
        setJob(next);
      },
      pause: () => {},
    };
  },
}));

jest.doMock("@/components/feedback/feedback-toast", () => ({
  FeedbackToast: ({ message }: { message: string }) => (
    <p role="alert">{message}</p>
  ),
}));

const { createSubjectNodeVoiceRecovery, SubjectNodeVoice } =
  require("@/components/canvas-editor/subject/subject-node-voice") as typeof import("@/components/canvas-editor/subject/subject-node-voice");
const { getRequestContext, setCreationScope } =
  require("@/lib/request") as typeof import("@/lib/request");

const actor = "11111111-1111-4111-8111-111111111111";
const scope = "22222222-2222-4222-8222-222222222222";
const project = "33333333-3333-4333-8333-333333333333";
const sourceItem = "44444444-4444-4444-8444-444444444444";
const sourceAsset = "55555555-5555-4555-8555-555555555555";
const transfer = "66666666-6666-4666-8666-666666666666";
const targetItem = "77777777-7777-4777-8777-777777777777";
const targetAsset = "88888888-8888-4888-8888-888888888888";

const succeeded = {
  id: transfer,
  revision: 1,
  current_actor_id: actor,
  source: { kind: "personal" },
  target: { kind: "project", project_id: project },
  status: "succeeded",
  items: [
    {
      index: 0,
      source_item_id: sourceItem,
      status: "succeeded",
      target_item_id: targetItem,
      target_asset_id: targetAsset,
    },
  ],
};

beforeEach(() => {
  setCreationScope(scope);
  api.list.mockImplementation(async ({ scope: kind }: { scope: string }) => ({
    current_actor_id: actor,
    revision: 1,
    scope: kind === "project" ? { kind, project_id: project } : { kind },
  }));
  api.detail.mockResolvedValue({
    id: sourceItem,
    revision: 3,
    asset_id: sourceAsset,
    kind: "audio",
    media: { id: sourceAsset, revision: 2 },
  });
  api.project.mockResolvedValue({ id: project, revision: 4 });
  api.preview.mockResolvedValue({
    asset: { id: targetAsset, kind: "audio", revision: 1, project_id: project },
  });
});

afterEach(() => {
  cleanup();
  setCreationScope(null);
  for (const mock of Object.values(api)) mock.mockReset();
});

function start(overrides?: Partial<ComponentProps<typeof SubjectNodeVoice>>) {
  const onReady = mockFn();
  const props = {
    actorID: actor,
    context: getRequestContext(),
    scopeID: scope,
    projectID: project,
    disabled: false,
    canAdopt: () => true,
    recovery: createSubjectNodeVoiceRecovery(),
    subscribeCanvas: () => () => {},
    onReady,
    ...overrides,
  };
  const view = render(<SubjectNodeVoice {...props} />);
  fireEvent.click(screen.getByRole("button", { name: "智能配音" }));
  fireEvent.click(screen.getByRole("button", { name: "使用生成音色" }));
  return {
    ...view,
    onReady,
    update: (propsUpdate: Partial<ComponentProps<typeof SubjectNodeVoice>>) =>
      view.rerender(<SubjectNodeVoice {...props} {...propsUpdate} />),
    reopen: (onReady: typeof props.onReady) =>
      render(<SubjectNodeVoice {...props} onReady={onReady} />),
  };
}

it("空间退休同步停止音色转存等待，忽略旧回执", async () => {
  const reply = Promise.withResolvers<typeof succeeded>();
  api.create.mockReturnValueOnce(reply.promise);
  const { onReady } = start();
  await waitFor(() => expect(api.create).toHaveBeenCalledTimes(1));
  const signal = api.create.mock.calls[0][1].signal;
  await act(async () => {
    setCreationScope(null);
    expect(signal.aborted).toBe(true);
    reply.resolve(succeeded);
  });
  expect(api.read).not.toHaveBeenCalled();
  expect(api.preview).not.toHaveBeenCalled();
  expect(onReady).not.toHaveBeenCalled();
  expect(screen.queryByRole("alert")).toBeNull();
});

it("关闭设置会结束正在读取的转存预览", async () => {
  const preview = Promise.withResolvers<unknown>();
  api.create.mockResolvedValueOnce(succeeded);
  api.preview.mockReturnValueOnce(preview.promise);
  const view = start();
  await waitFor(() => expect(api.preview).toHaveBeenCalledTimes(1));
  const signal = api.preview.mock.calls[0][1].signal;
  await act(async () => {
    view.unmount();
    expect(signal.aborted).toBe(true);
    preview.resolve({
      asset: {
        id: targetAsset,
        kind: "audio",
        revision: 1,
        project_id: project,
      },
    });
  });
  expect(view.onReady).not.toHaveBeenCalled();
  const latest = mockFn();
  api.read.mockResolvedValueOnce(succeeded);
  view.reopen(latest);
  expect(api.read).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "恢复读取原音频转移" }));
  await waitFor(() => expect(latest).toHaveBeenCalledTimes(1));
  expect(api.read).toHaveBeenCalledWith(
    { job_id: transfer },
    expect.anything(),
  );
  expect(api.create).toHaveBeenCalledTimes(1);
});

it("画布在转存回执到达前失去写权限，跳过预览和回写", async () => {
  const reply = Promise.withResolvers<typeof succeeded>();
  api.create.mockReturnValueOnce(reply.promise);
  let writable = true;
  const view = start({ canAdopt: () => writable });
  await waitFor(() => expect(api.create).toHaveBeenCalledTimes(1));
  await act(async () => {
    writable = false;
    reply.resolve(succeeded);
  });
  expect(api.preview).not.toHaveBeenCalled();
  expect(view.onReady).not.toHaveBeenCalled();
});

it("画布发布失权时立即取消仍在等待的转存", async () => {
  const reply = Promise.withResolvers<typeof succeeded>();
  api.create.mockReturnValueOnce(reply.promise);
  const listeners = new Set<() => void>();
  let writable = true;
  const view = start({
    canAdopt: () => writable,
    subscribeCanvas: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  });
  await waitFor(() => expect(api.create).toHaveBeenCalledTimes(1));
  const signal = api.create.mock.calls[0][1].signal;
  await act(async () => {
    writable = false;
    for (const listener of listeners) listener();
    expect(signal.aborted).toBe(true);
    expect(listeners.size).toBe(0);
    reply.resolve(succeeded);
  });
  expect(view.onReady).not.toHaveBeenCalled();
});

it("转存预览返回时使用当前设置的接收回调", async () => {
  const preview = Promise.withResolvers<unknown>();
  api.create.mockResolvedValueOnce(succeeded);
  api.preview.mockReturnValueOnce(preview.promise);
  const view = start();
  await waitFor(() => expect(api.preview).toHaveBeenCalledTimes(1));
  const latest = mockFn();
  view.update({ onReady: latest });
  await act(async () => {
    preview.resolve({
      asset: {
        id: targetAsset,
        kind: "audio",
        revision: 1,
        project_id: project,
      },
    });
  });
  expect(view.onReady).not.toHaveBeenCalled();
  expect(latest).toHaveBeenCalledWith("生成音色", {
    asset_id: targetAsset,
    asset_revision: 1,
    kind: "audio",
  });
});

it("转存受理结果未知后使用同一请求体和永久键恢复", async () => {
  api.create
    .mockRejectedValueOnce(new Error("模拟转存受理结果未知"))
    .mockResolvedValueOnce(succeeded);
  const view = start();
  await screen.findByRole("alert");
  view.unmount();
  const onReady = mockFn();
  view.reopen(onReady);
  expect(api.create).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole("button", { name: "恢复读取原音频转移" }));
  await waitFor(() =>
    expect(onReady).toHaveBeenCalledWith("生成音色", {
      asset_id: targetAsset,
      asset_revision: 1,
      kind: "audio",
    }),
  );
  expect(api.create).toHaveBeenCalledTimes(2);
  expect(api.create.mock.calls[0][0]).toEqual(api.create.mock.calls[1][0]);
  expect(api.create.mock.calls[0][1].headers).toEqual(
    api.create.mock.calls[1][1].headers,
  );
  expect(api.list).toHaveBeenCalledTimes(2);
});

it("转存核验受理中关闭设置后，以原控制命令和版本恢复", async () => {
  api.create.mockResolvedValueOnce({
    ...succeeded,
    status: "needs_reconciliation",
  });
  const reply = Promise.withResolvers<typeof succeeded>();
  api.reconcile
    .mockReturnValueOnce(reply.promise)
    .mockResolvedValueOnce({ ...succeeded, revision: 2 });
  const view = start();
  fireEvent.click(await screen.findByRole("button", { name: "核验音频转移" }));
  await waitFor(() => expect(api.reconcile).toHaveBeenCalledTimes(1));
  view.unmount();
  expect(api.reconcile.mock.calls[0][2].signal.aborted).toBe(true);
  const onReady = mockFn();
  view.reopen(onReady);
  await act(async () => reply.resolve({ ...succeeded, revision: 2 }));
  expect(view.onReady).not.toHaveBeenCalled();
  expect(onReady).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "恢复读取原音频转移" }));
  await waitFor(() => expect(onReady).toHaveBeenCalledTimes(1));
  expect(api.reconcile).toHaveBeenCalledTimes(2);
  const [first, second] = api.reconcile.mock.calls;
  expect(first.slice(0, 2)).toEqual([{ job_id: transfer }, { revision: 1 }]);
  expect(second.slice(0, 2)).toEqual(first.slice(0, 2));
  expect(second[2].headers).toEqual(first[2].headers);
  expect(api.create).toHaveBeenCalledTimes(1);
  expect(api.read).not.toHaveBeenCalled();
});
