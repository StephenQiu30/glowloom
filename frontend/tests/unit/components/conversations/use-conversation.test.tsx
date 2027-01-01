import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { webcrypto, createHash } from "node:crypto";
import type { ConversationOptions } from "@/components/conversations/use-conversation";

import { afterEach, beforeEach, expect, it, jest } from "@jest/globals";

import {
  resetTestMocks,
  mockFn,
  restoreGlobals,
  stubGlobal,
} from "../../../test-mocks";

const calls = (() => ({
  create: mockFn(),
  start: mockFn(),
  read: mockFn(),
  run: mockFn(),
  history: mockFn(),
  submission: mockFn(),
  current: mockFn(),
  control: mockFn(),
  command: mockFn(),
  events: mockFn(),
  models: mockFn(),
  skills: mockFn(),
  saveDraft: mockFn(),
  changed: mockFn(),
  readSettings: mockFn(),
  saveSettings: mockFn(),
  rememberSceneHandoff: mockFn(),
  rememberTurn: mockFn(),
  readTurn: mockFn(),
  forgetTurn: mockFn(),
  consumeSceneHandoff: mockFn(),
  messages: mockFn(),
  message: mockFn(),
}))();

jest.doMock("@/api/agent", () => ({
  createAgentSession: calls.create,
  createAgentRun: calls.start,
  getAgentSession: calls.read,
  getAgentRun: calls.run,
  listAgentRuns: calls.history,
  getAgentSubmission: calls.submission,
  getCurrentAgentSubmission: calls.current,
  getAgentControlStatus: calls.control,
  commandAgentRun: calls.command,
  subscribeAgentEvents: calls.events,
  listAgentSkills: calls.skills,
  listAgentMessages: calls.messages,
  getAgentMessage: calls.message,
}));

jest.doMock("@/api/models", () => ({ listProjectModels: calls.models }));

jest.doMock("@/components/conversations/conversation-context", () => ({
  useConversationContext: () => ({
    readDraft: () => undefined,
    saveDraft: calls.saveDraft,
    readSettings: calls.readSettings,
    saveSettings: calls.saveSettings,
    changed: calls.changed,
    rememberSceneHandoff: calls.rememberSceneHandoff,
    rememberTurn: calls.rememberTurn,
    readTurn: calls.readTurn,
    forgetTurn: calls.forgetTurn,
    consumeSceneHandoff: calls.consumeSceneHandoff,
  }),
}));

jest.doMock("@/lib/request", () => ({
  ...jest.requireActual<typeof import("@/lib/request")>("@/lib/request"),
  sseAdapter: (handler: unknown) => handler,
}));

const { RequestError, setCreationScope } =
  require("@/lib/request") as typeof import("@/lib/request");
const { emptyPromptDraft } =
  require("@/components/generation/prompt-document") as typeof import("@/components/generation/prompt-document");
const { useConversation } =
  require("@/components/conversations/use-conversation") as typeof import("@/components/conversations/use-conversation");

const pid = "00000000-0000-4000-8000-000000000001",
  sid = "00000000-0000-4000-8000-000000000002",
  rid = "00000000-0000-4000-8000-000000000003";
const model = {
  key: "planner",
  status: "active",
  provider_status: "active",
  credential_present: true,
  available: true,
  mode_availability: [{ mode: "text_to_text", available: true }],
  capability: "text.generate",
  input_roles: ["prompt"],
  current_version: { id: "version", limits: {} },
  current_price: { id: "price" },
};
const receipt = {
  root_run_id: rid,
  session_id: sid,
  submission_id: "submission",
  status: "accepted",
  execution_revision: 1,
};
const snapshot = {
  root_run_id: rid,
  session_id: sid,
  submission_id: "submission",
  goal: "写一个故事",
  manifest: {},
  execution_available: true,
  snapshot_cursor: "1:1",
  events: [],
  messages_page: { items: [], through: "1:1" },
  state: { status: "completed", execution_revision: 2 },
};
function draft() {
  const result = emptyPromptDraft();
  result.document.content[0]!.content = [{ type: "text", text: "写一个故事" }];
  return result;
}
beforeEach(() => {
  resetTestMocks();
  calls.models.mockResolvedValue({ items: [model] });
  calls.skills.mockResolvedValue([]);
  calls.create.mockResolvedValue({
    id: sid,
    project_id: pid,
    canvas_id: "00000000-0000-4000-8000-000000000099",
    title: "写一个故事",
    execution_revision: 0,
  });
  calls.start.mockResolvedValue(receipt);
  calls.run.mockResolvedValue(snapshot);
  calls.history.mockResolvedValue({ items: [] });
  calls.current.mockResolvedValue({});
  calls.control.mockResolvedValue({ authorization_revision: 1 });
  calls.events.mockImplementation(() => new Promise(() => {}));
});
afterEach(() => {
  cleanup();
  setCreationScope(null);
});
it("prefers a tool-capable studio planner until the creator selects a model", async () => {
  const tools = {
    ...model,
    key: "with-tools",
    current_version: { ...model.current_version, supports_pi_tools: true },
  };
  calls.models.mockResolvedValue({ items: [model, tools] });
  const { result } = renderHook(() =>
    useConversation({
      ownerKey: "actor/space",
      projectID: pid,
      enabled: true,
      studioContext: {},
    }),
  );
  await waitFor(() => expect(result.current.model?.key).toBe("with-tools"));
  act(() => result.current.changeSettings({ modelKey: model.key, skills: [] }));
  expect(result.current.model?.key).toBe(model.key);
});

it("offers the eligible models after the first catalog page", async () => {
  const unavailable = { ...model, key: "unavailable", available: false };
  calls.models
    .mockResolvedValueOnce({ items: [unavailable], next_cursor: "next" })
    .mockResolvedValueOnce({ items: [model], next_cursor: null });
  const { result } = renderHook(() =>
    useConversation({ ownerKey: "actor/space", projectID: pid, enabled: true }),
  );
  await waitFor(() => expect(result.current.model?.key).toBe("planner"));
  expect(calls.models).toHaveBeenNthCalledWith(
    2,
    {
      project_id: pid,
      capability: "text.generate",
      mode: "text_to_text",
      limit: 200,
      cursor: "next",
    },
    expect.objectContaining({ signal: expect.any(AbortSignal) }),
  );
});

it("publishes authorized history while the model catalog is waiting for its next page", async () => {
  const secondPage = Promise.withResolvers<API.ModelPage>();
  calls.models
    .mockResolvedValueOnce({ items: [], next_cursor: "next" })
    .mockReturnValueOnce(secondPage.promise);
  calls.read.mockResolvedValue({
    id: sid,
    project_id: pid,
    title: "已授权历史",
    execution_revision: 2,
    run: { ...snapshot, input: { draft: draft() } },
  });
  const { result } = renderHook(() =>
    useConversation({
      ownerKey: "actor/space",
      projectID: pid,
      sessionID: sid,
      enabled: true,
      initialDraft: draft(),
    }),
  );
  await waitFor(() => expect(calls.models).toHaveBeenCalledTimes(2));
  expect(result.current.session?.title).toBe("已授权历史");
  expect(result.current.runs[0]?.snapshot.goal).toBe(snapshot.goal);
  expect(result.current.canSend).toBe(false);
  await act(async () => result.current.retry(rid));
  expect(calls.start).not.toHaveBeenCalled();
  await act(async () =>
    secondPage.resolve({ items: [model], next_cursor: null }),
  );
  expect(result.current.model?.key).toBe("planner");
  expect(result.current.canSend).toBe(true);
});

it("drops a late catalog when scope changes after the rest of the view is ready", async () => {
  setCreationScope("old-scope");
  const catalog = Promise.withResolvers<API.ModelPage>();
  calls.models.mockReturnValue(catalog.promise);
  const { result } = renderHook(() =>
    useConversation({ ownerKey: "actor/space", projectID: pid, enabled: true }),
  );
  await act(async () => {});
  expect(calls.models).toHaveBeenCalledTimes(1);
  expect(result.current.model).toBeUndefined();
  await act(async () => {
    setCreationScope(null);
    catalog.resolve({ items: [model] });
  });
  expect(result.current.model).toBeUndefined();
});

it.each([false, true])(
  "首页只输入快捷符号不能创建会话或提交任务，createCanvas=%s",
  async (createCanvas) => {
    const { result } = renderHook(() =>
      useConversation({
        ownerKey: "actor/space",
        projectID: pid,
        enabled: true,
        independent: true,
        createCanvas,
        initialDraft: draft(),
      }),
    );
    await waitFor(() => expect(result.current.canSend).toBe(true));
    for (const text of [" @ ", "/", "  /"]) {
      const input = draft();
      input.document.content[0]!.content = [{ type: "text", text }];
      act(() => result.current.changeDraft(input));
      expect(result.current.canSend).toBe(false);
      await act(async () => {
        await result.current.send();
      });
    }
    act(() => result.current.changeDraft(draft()));
    expect(result.current.canSend).toBe(true);
    expect(calls.create).not.toHaveBeenCalled();
    expect(calls.start).not.toHaveBeenCalled();
  },
);

it.each([
  new RequestError("dependency_unavailable", 503),
  new RequestError("request_unconfirmed", 0),
])(
  "模型和技能目录遇到一次临时只读中断可恢复，不重复提交或建会话 (%s)",
  async (transient) => {
    calls.models.mockRejectedValueOnce(transient);
    calls.skills.mockRejectedValueOnce(transient);
    const { result } = renderHook(() =>
      useConversation({
        ownerKey: "actor/space",
        projectID: pid,
        enabled: true,
        createCanvas: true,
        independent: true,
        initialDraft: draft(),
      }),
    );
    await waitFor(() => expect(result.current.canSend).toBe(true));
    await waitFor(() => expect(result.current.skillsLoading).toBe(false));
    expect(result.current.skillCatalogError).toBe(false);
    expect(calls.skills).toHaveBeenCalledTimes(2);
    expect(calls.models).toHaveBeenCalledTimes(2);
    expect(calls.create).not.toHaveBeenCalled();
    expect(calls.start).not.toHaveBeenCalled();
  },
);

it("权限拒绝或离开当前空间后不重读创作目录", async () => {
  calls.models.mockRejectedValueOnce(new RequestError("forbidden", 403));
  calls.skills.mockRejectedValueOnce(
    new RequestError("dependency_unavailable", 503),
  );
  const { result, unmount } = renderHook(() =>
    useConversation({ ownerKey: "actor/space", projectID: pid, enabled: true }),
  );
  await waitFor(() => expect(result.current.modelCatalogError).toBeTruthy());
  unmount();
  await new Promise((resolve) => setTimeout(resolve, 350));
  expect(calls.models).toHaveBeenCalledTimes(1);
  expect(calls.skills).toHaveBeenCalledTimes(1);
});

it("retries the model catalog independently of history and skills", async () => {
  const unavailable = new RequestError("dependency_unavailable", 503);
  calls.models
    .mockRejectedValueOnce(unavailable)
    .mockRejectedValueOnce(unavailable);
  calls.read.mockResolvedValue({
    id: sid,
    project_id: pid,
    title: "已读历史",
    execution_revision: 1,
  });
  const { result } = renderHook(() =>
    useConversation({
      ownerKey: "actor/space",
      projectID: pid,
      sessionID: sid,
      enabled: true,
      initialDraft: draft(),
    }),
  );
  await waitFor(() => expect(result.current.modelCatalogError).toBeTruthy());
  expect(result.current.session?.title).toBe("已读历史");
  expect(result.current.canSend).toBe(false);
  act(() => result.current.retryModelCatalog());
  await waitFor(() => expect(result.current.model?.key).toBe("planner"));
  expect(result.current.modelCatalogError).toBe("");
  expect(result.current.canSend).toBe(true);
  expect(calls.models).toHaveBeenCalledTimes(3);
  for (const load of [calls.read, calls.history, calls.current, calls.skills])
    expect(load).toHaveBeenCalledTimes(1);
});

it("retains visible history but blocks new submissions until a failed history refresh is verified", async () => {
  calls.read.mockResolvedValue({
    id: sid,
    project_id: pid,
    title: "既有历史",
    execution_revision: 2,
    run: snapshot,
  });
  const { result } = renderHook(() =>
    useConversation({
      ownerKey: "actor/space",
      projectID: pid,
      sessionID: sid,
      enabled: true,
      initialDraft: draft(),
    }),
  );
  await waitFor(() => expect(result.current.canSend).toBe(true));
  calls.current.mockRejectedValueOnce(
    new RequestError("agent_unavailable", 503),
  );
  act(() => result.current.refresh());
  await waitFor(() => expect(result.current.error).toBeTruthy());
  expect(result.current.session?.title).toBe("既有历史");
  expect(result.current.canSend).toBe(false);
  act(() => result.current.refresh());
  await waitFor(() => expect(result.current.canSend).toBe(true));
  expect(result.current.connection).toBe("connected");
});

it("revokes retained history if an access denial arrives after a transient history failure", async () => {
  calls.read.mockResolvedValue({
    id: sid,
    project_id: pid,
    title: "旧授权历史",
    execution_revision: 2,
    run: snapshot,
  });
  const { result } = renderHook(() =>
    useConversation({
      ownerKey: "actor/space",
      projectID: pid,
      sessionID: sid,
      enabled: true,
    }),
  );
  await waitFor(() => expect(result.current.runs).toHaveLength(1));
  const rejectedSession = Promise.withResolvers<API.SessionView>();
  const pendingControl = Promise.withResolvers<API.ControlStatus>();
  calls.history.mockRejectedValueOnce(
    new RequestError("agent_unavailable", 503),
  );
  calls.read.mockReturnValueOnce(rejectedSession.promise);
  calls.control.mockReturnValueOnce(pendingControl.promise);
  act(() => result.current.refresh());
  await waitFor(() => expect(result.current.error).toBeTruthy());
  await act(async () =>
    rejectedSession.reject(new RequestError("session_not_found", 404)),
  );
  expect(result.current.denied).toBe(true);
  expect(result.current.session).toBeNull();
  expect(result.current.runs).toEqual([]);
  await act(async () => pendingControl.resolve({ authorization_revision: 9 }));
  expect(result.current.control).toBeNull();
});

it("submits a frozen full draft once on double click and clears only after admission", async () => {
  const { result } = renderHook(() =>
    useConversation({
      ownerKey: "actor/space",
      projectID: pid,
      enabled: true,
      initialDraft: draft(),
    }),
  );
  await waitFor(() => expect(result.current.canSend).toBe(true));
  await act(async () => {
    await Promise.all([result.current.send(), result.current.send()]);
  });
  const manifest = calls.start.mock.calls[0]![1].manifest;
  expect(manifest.studio_context).toBeUndefined();
  expect(manifest.media_preferences).toEqual({});
  expect(calls.models.mock.calls.map(([query]) => query.capability)).toEqual([
    "text.generate",
  ]);
  expect(calls.create).toHaveBeenCalledTimes(1);
  expect(calls.start).toHaveBeenCalledTimes(1);
  expect(calls.start.mock.calls[0]![1].input.document).toEqual(
    draft().document,
  );
  expect(result.current.draft.document.content[0]?.content ?? []).toEqual([]);
});
it("三视图只提交一次且无需填写金额", async () => {
  const pins = [sid, rid].map((entry_id) => ({
    entry_id,
    version_id: pid,
    expected_revision: 1,
  }));
  const { result } = renderHook(() =>
    useConversation({
      ownerKey: "actor/space",
      projectID: pid,
      enabled: true,
      characterSheet: pins,
      initialDraft: draft(),
    }),
  );
  await waitFor(() => expect(result.current.canSend).toBe(true));
  await act(async () => {
    await Promise.all([result.current.send(), result.current.send()]);
  });
  expect(calls.start).toHaveBeenCalledTimes(1);
  expect(calls.start.mock.calls[0]![1]).not.toHaveProperty("budget_micros");
  expect(calls.start.mock.calls[0]![1]).toMatchObject({
    manifest: { character_turnaround: pins },
  });
});
it("freezes media preferences independently from the planning model", async () => {
  const { result } = renderHook(() =>
    useConversation({
      ownerKey: "actor/space",
      projectID: pid,
      enabled: true,
      initialDraft: draft(),
    }),
  );
  await waitFor(() => expect(result.current.canSend).toBe(true));
  const preferences = {
    image: {
      model_key: "illustration",
      release_id: sid,
      params: { aspect_ratio: "4:3" },
    },
  };
  act(() =>
    result.current.changeSettings({
      ...result.current.settings,
      mediaPreferences: preferences,
    }),
  );
  await act(() => result.current.send());
  const manifest = calls.start.mock.calls[0]![1].manifest;
  expect(manifest.model_key).toBe("planner");
  expect(manifest.media_preferences).toEqual(preferences);
  expect(manifest.media_preferences).not.toBe(preferences);
});
it("never creates a session or starts a billed run on a status check after the session response is lost", async () => {
  calls.create.mockRejectedValueOnce(new RequestError("network_error"));
  const { result } = renderHook(() =>
    useConversation({
      ownerKey: "actor/space",
      projectID: pid,
      enabled: true,
      initialDraft: draft(),
    }),
  );
  await waitFor(() => expect(result.current.canSend).toBe(true));
  await act(() => result.current.send());
  expect(calls.create).toHaveBeenCalledTimes(1);
  expect(calls.start).not.toHaveBeenCalled();
  expect(result.current.canRetrySubmission).toBe(true);
  await act(async () => result.current.refresh());
  await waitFor(() => expect(result.current.checkingSubmission).toBe(false));
  expect(result.current.phase).toBe("unknown");
  expect(result.current.canRetrySubmission).toBe(true);
  expect(result.current.error).toContain("任务尚未提交");
  expect(result.current.draft).toEqual(draft());
  expect(calls.create).toHaveBeenCalledTimes(1);
  expect(calls.submission).not.toHaveBeenCalled();
  expect(calls.start).not.toHaveBeenCalled();
  await act(() => result.current.send());
  expect(calls.create).toHaveBeenCalledTimes(2);
  expect(calls.create.mock.calls[1]![1]).toEqual(
    calls.create.mock.calls[0]![1],
  );
  expect(calls.start).toHaveBeenCalledTimes(1);
  expect(result.current.activeRunID).toBe(rid);
});

it("finds the original accepted run after a lost response without starting another run", async () => {
  calls.start.mockRejectedValueOnce(new RequestError("network_error"));
  calls.submission.mockResolvedValue(receipt);
  const { result } = renderHook(() =>
    useConversation({
      ownerKey: "actor/space",
      projectID: pid,
      enabled: true,
      initialDraft: draft(),
    }),
  );
  await waitFor(() => expect(result.current.canSend).toBe(true));
  await act(() => result.current.send());
  expect(calls.start).toHaveBeenCalledTimes(1);
  expect(calls.submission).toHaveBeenCalledTimes(1);
  expect(calls.submission.mock.calls[0]![0].requestId).toBe(
    calls.start.mock.calls[0]![1].request_id,
  );
  expect(result.current.activeRunID).toBe(rid);
});
it("accepts a conversation-only receipt without provisioning a canvas", async () => {
  calls.create.mockResolvedValueOnce({
    id: sid,
    project_id: pid,
    execution_revision: 0,
  });
  const { result } = renderHook(() =>
    useConversation({
      ownerKey: "actor/space",
      projectID: pid,
      enabled: true,
      initialDraft: draft(),
    }),
  );
  await waitFor(() => expect(result.current.canSend).toBe(true));
  await act(() => result.current.send());
  expect(calls.create.mock.calls[0]![1]).not.toHaveProperty(
    "create_private_canvas",
  );
  expect(calls.start).toHaveBeenCalledTimes(1);
  expect(calls.start.mock.calls[0]![1]).not.toHaveProperty("canvas_id");
});
it.each([
  { requestedCanvas: undefined, returnedCanvas: undefined },
  {
    requestedCanvas: "00000000-0000-4000-8000-000000000099",
    returnedCanvas: "00000000-0000-4000-8000-000000000088",
  },
])(
  "keeps the request and draft until the intended canvas is confirmed: %o",
  async ({ requestedCanvas, returnedCanvas }) => {
    calls.create.mockResolvedValueOnce({
      id: sid,
      project_id: pid,
      canvas_id: returnedCanvas,
      execution_revision: 0,
    });
    const { result } = renderHook(() =>
      useConversation({
        ownerKey: "actor/team",
        projectID: pid,
        canvasID: requestedCanvas,
        createCanvas: !requestedCanvas,
        enabled: true,
        initialDraft: draft(),
      }),
    );
    await waitFor(() => expect(result.current.canSend).toBe(true));
    await act(() => result.current.send());
    expect(calls.start).not.toHaveBeenCalled();
    expect(calls.create).toHaveBeenCalledTimes(1);
    expect(result.current.sessionID).toBeNull();
    expect(result.current.draft).toEqual(draft());
    expect(result.current.canRetrySubmission).toBe(true);
    expect(result.current.error).toContain("画布");
    await act(() => result.current.send());
    expect(calls.create.mock.calls[1]![1]).toEqual(
      calls.create.mock.calls[0]![1],
    );
    expect(calls.start).toHaveBeenCalledTimes(1);
    expect(calls.start.mock.calls[0]![1].canvas_id).toBe(
      "00000000-0000-4000-8000-000000000099",
    );
  },
);

it("preserves the draft when a team session requires an explicit canvas", async () => {
  calls.create.mockRejectedValueOnce(
    new RequestError("agent_private_canvas_target_required", 409),
  );
  const { result } = renderHook(() =>
    useConversation({
      ownerKey: "actor/team",
      projectID: pid,
      enabled: true,
      initialDraft: draft(),
    }),
  );
  await waitFor(() => expect(result.current.canSend).toBe(true));
  await act(() => result.current.send());
  expect(calls.start).not.toHaveBeenCalled();
  expect(result.current.phase).toBe("idle");
  expect(result.current.draft).toEqual(draft());
  expect(result.current.error).toContain("当前空间");
});
it("does not reuse private session data after the owner changes", async () => {
  calls.read.mockResolvedValue({
    id: sid,
    project_id: pid,
    title: "私有旧对话",
    execution_revision: 2,
    run: snapshot,
  });
  const { result, rerender } = renderHook(
    ({ ownerKey }) =>
      useConversation({
        ownerKey,
        projectID: pid,
        sessionID: sid,
        enabled: true,
      }),
    { initialProps: { ownerKey: "old/space" } },
  );
  await waitFor(() => expect(result.current.session?.title).toBe("私有旧对话"));
  calls.read.mockImplementation(() => new Promise(() => {}));
  rerender({ ownerKey: "new/space" });
  expect(result.current.session).toBeNull();
  expect(result.current.runs).toEqual([]);
  await waitFor(() => {
    expect(result.current.modelCatalogLoading).toBe(false);
    expect(result.current.skillsLoading).toBe(false);
  });
  expect(result.current.session).toBeNull();
  expect(result.current.runs).toEqual([]);
});
it("keeps the original request and session when refreshing an unresolved send", async () => {
  calls.start.mockRejectedValueOnce(new RequestError("network_error"));
  calls.submission.mockRejectedValue(
    new RequestError("submission_not_found", 404),
  );
  calls.read.mockResolvedValue({
    id: sid,
    project_id: pid,
    title: "原会话",
    execution_revision: 0,
  });
  const { result } = renderHook(() =>
    useConversation({
      ownerKey: "actor/space",
      projectID: pid,
      enabled: true,
      initialDraft: draft(),
    }),
  );
  await waitFor(() => expect(result.current.canSend).toBe(true));
  await act(() => result.current.send());
  const original = calls.start.mock.calls[0]![1].request_id;
  expect(result.current.phase).toBe("unknown");
  act(() => result.current.refresh());
  await waitFor(() => expect(result.current.checkingSubmission).toBe(false));
  expect(result.current.phase).toBe("unknown");
  expect(result.current.canRetrySubmission).toBe(true);
  expect(calls.start).toHaveBeenCalledTimes(1);
  expect(calls.submission).toHaveBeenCalledTimes(2);
  calls.start.mockResolvedValue(receipt);
  await act(() => result.current.send());
  expect(calls.create).toHaveBeenCalledTimes(1);
  expect(calls.start.mock.calls[1]![1].request_id).toBe(original);
});
it.each(["accepted", "missing", "switched"] as const)(
  "checks a delayed receipt without resending the request (%s)",
  async (outcome) => {
    calls.start.mockRejectedValueOnce(new RequestError("network_error"));
    calls.submission.mockRejectedValue(
      new RequestError("submission_not_found", 404),
    );
    const admitted = mockFn();
    const { result, rerender } = renderHook(
      ({ ownerKey }) =>
        useConversation({
          ownerKey,
          projectID: pid,
          enabled: true,
          initialDraft: draft(),
          onAccepted: admitted,
        }),
      { initialProps: { ownerKey: "creator/space" } },
    );
    await waitFor(() => expect(result.current.canSend).toBe(true));
    jest.useFakeTimers();
    try {
      await act(() => result.current.send());
      const key = calls.start.mock.calls[0]![1].request_id;
      expect(result.current.phase).toBe("unknown");
      expect(result.current.draft).toEqual(draft());
      if (outcome === "switched") rerender({ ownerKey: "other/space" });
      if (outcome !== "missing") calls.submission.mockResolvedValue(receipt);
      await act(() => jest.advanceTimersByTimeAsync(120_000));
      const lookups = calls.submission.mock.calls;
      expect(lookups.every(([q]) => q.requestId === key && q.sid === sid)).toBe(
        true,
      );
      expect(calls.start).toHaveBeenCalledTimes(1);
      expect(calls.create).toHaveBeenCalledTimes(1);
      expect(admitted).toHaveBeenCalledTimes(outcome === "accepted" ? 1 : 0);
      if (outcome === "accepted") {
        expect(lookups).toHaveLength(2);
        expect(result.current.phase).toBe("idle");
        expect(result.current.canRetrySubmission).toBe(false);
        expect(result.current.draft).toEqual(emptyPromptDraft());
      } else if (outcome === "switched") {
        expect(lookups).toHaveLength(1);
        expect(result.current.sessionID).toBeNull();
      } else {
        expect(lookups.length).toBeGreaterThan(2);
        expect(lookups.length).toBeLessThan(12);
        expect(result.current.canRetrySubmission).toBe(true);
        expect(result.current.draft).toEqual(draft());
        const count = lookups.length;
        await act(() => jest.advanceTimersByTimeAsync(120_000));
        expect(calls.submission).toHaveBeenCalledTimes(count);
      }
    } finally {
      jest.useRealTimers();
    }
  },
);
it("restores the latest conversation model without silently replacing an unavailable model", async () => {
  calls.models.mockResolvedValue({
    items: [{ ...model, key: "first" }, model],
  });
  calls.read.mockResolvedValue({
    id: sid,
    project_id: pid,
    title: "会话",
    execution_revision: 2,
    run: { ...snapshot, manifest: { model_key: "planner" } },
  });
  const { result } = renderHook(() =>
    useConversation({
      ownerKey: "actor/space",
      projectID: pid,
      sessionID: sid,
      enabled: true,
      initialDraft: draft(),
    }),
  );
  await waitFor(() => expect(result.current.runs).toHaveLength(1));
  await waitFor(() => expect(result.current.model?.key).toBe("planner"));
  act(() =>
    result.current.changeSettings({
      ...result.current.settings,
      modelKey: "first",
    }),
  );
  expect(result.current.model?.key).toBe("first");
});
it("preserves the current draft and coalesces double clicks on regenerate", async () => {
  const source = {
    ...snapshot,
    manifest: { model_key: "planner", max_micros: 1000000 },
    input: {
      draft: draft(),
      plain_text: "写一个故事",
      prompt: "写一个故事",
      media_pins: [],
      schema_version: 1,
      input_hash: "a".repeat(64),
    },
  };
  calls.read.mockResolvedValue({
    id: sid,
    project_id: pid,
    title: "会话",
    execution_revision: 2,
    run: source,
  });
  const next = "00000000-0000-4000-8000-000000000004";
  calls.start.mockResolvedValue({ ...receipt, root_run_id: next });
  calls.run.mockResolvedValue({ ...source, root_run_id: next });
  const { result } = renderHook(() =>
    useConversation({
      ownerKey: "actor/space",
      projectID: pid,
      sessionID: sid,
      enabled: true,
      initialDraft: draft(),
    }),
  );
  await waitFor(() => expect(result.current.runs).toHaveLength(1));
  await act(async () => {
    await Promise.all([result.current.retry(rid), result.current.retry(rid)]);
  });
  expect(calls.start).toHaveBeenCalledTimes(1);
  expect(result.current.draft.document).toEqual(draft().document);
  expect(result.current.runs).toHaveLength(2);
});
it.each([2, 0, 3])(
  "重试历史分镜保留原位置，失效时不得降级为整段引用（位置 %s）",
  async (position) => {
    const text =
      "| 镜号 | 时长 | 画面 |\n|---|---|---|\n|01|2s|天亮|\n|02|3s|灯塔|";
    const shot = {
      board: 1,
      position,
      version: createHash("sha256").update(text).digest("hex"),
    };
    const quote: API.QuotedMessage = {
      run_id: "00000000-0000-4000-8000-000000000006",
      message_id: "original",
      text,
      content_hash: "b".repeat(64),
      shot,
    };
    const run = {
      ...snapshot,
      input: {
        draft: draft(),
        quote,
        plain_text: "这束光怎么拍",
        prompt: "这束光怎么拍",
        media_pins: [],
        schema_version: 1,
        input_hash: "a".repeat(64),
      },
    };
    calls.read.mockResolvedValue({
      id: sid,
      project_id: pid,
      execution_revision: 2,
      run,
    });
    const next = "00000000-0000-4000-8000-000000000004";
    calls.start.mockResolvedValue({ ...receipt, root_run_id: next });
    calls.run.mockResolvedValue({ ...run, root_run_id: next });
    const { result } = renderHook(() =>
      useConversation({
        ownerKey: "actor/space",
        projectID: pid,
        sessionID: sid,
        enabled: true,
        initialDraft: draft(),
      }),
    );
    await waitFor(() => expect(result.current.runs).toHaveLength(1));
    await act(() => result.current.retry(rid));
    expect(result.current.draft.document).toEqual(draft().document);
    if (position === 2) {
      expect(calls.start.mock.calls[0]?.[1].quoted_from).toEqual({
        run_id: quote.run_id,
        message_id: quote.message_id,
        shot,
      });
    } else {
      expect(calls.start).not.toHaveBeenCalled();
      expect(result.current.error).toMatch(/原分镜.*重新选择/);
    }
  },
);
it("blocks retry_of on a completed approved creation even when called directly", async () => {
  const source = {
    ...snapshot,
    input: { plain_text: "原始输入", media_pins: [] },
    state: { ...snapshot.state, workflow_run_id: `temporal:${rid}` },
  };
  calls.read.mockResolvedValue({
    id: sid,
    project_id: pid,
    execution_revision: 2,
    run: source,
  });
  const { result } = renderHook(() =>
    useConversation({
      ownerKey: "actor/space",
      projectID: pid,
      sessionID: sid,
      enabled: true,
    }),
  );
  await waitFor(() =>
    expect(result.current.runMap[rid]?.snapshot.state.status).toBe("completed"),
  );
  const reads = calls.current.mock.calls.length;
  await act(() => result.current.retry(rid));
  expect(calls.current).toHaveBeenCalledTimes(reads);
  expect(calls.start).not.toHaveBeenCalled();
});
it("never regenerates an unconfirmed submission and clears its old lock after read-only recovery", async () => {
  const source = {
    ...snapshot,
    input: { plain_text: "原始输入", media_pins: [] },
    state: {
      status: "failed",
      execution_revision: 2,
      error_code: "execution_outcome_unknown",
    },
  };
  calls.read.mockResolvedValue({
    id: sid,
    project_id: pid,
    execution_revision: 2,
    run: source,
  });
  calls.current.mockResolvedValue({ unresolved_run_ids: [rid] });
  const { result } = renderHook(() =>
    useConversation({
      ownerKey: "actor/space",
      projectID: pid,
      sessionID: sid,
      enabled: true,
    }),
  );
  await waitFor(() =>
    expect(result.current.runMap[rid]?.snapshot.state.status).toBe("failed"),
  );
  // Even if another view has just reconciled the backend, a stale click cannot resubmit.
  calls.current.mockResolvedValue({ unresolved_run_ids: [] });
  await act(() => result.current.retry(rid));
  expect(calls.start).not.toHaveBeenCalled();
  calls.run.mockResolvedValue({ ...snapshot, snapshot_cursor: "3:1" });
  await act(() => result.current.loadRun(rid));
  expect(result.current.runMap[rid]?.snapshot.state.status).toBe("completed");
  expect(result.current.unresolved).toEqual([]);
  expect(calls.command).not.toHaveBeenCalled();
  expect(calls.start).not.toHaveBeenCalled();
});
it("recovers a lost Stop response from Go and never submits a second Stop decision", async () => {
  const running = {
    ...snapshot,
    state: {
      status: "running",
      execution_revision: 1,
      authorization_revision: 1,
    },
  };
  calls.read.mockResolvedValue({
    id: sid,
    project_id: pid,
    title: "会话",
    execution_revision: 1,
    run: running,
  });
  calls.run.mockResolvedValue(running);
  let status: Record<string, unknown> = { authorization_revision: 1 };
  calls.control.mockImplementation(async ({ request_id }) =>
    request_id
      ? { ...status, request_decision: status.current_decision }
      : status,
  );
  calls.command.mockImplementation(async () => {
    status = {
      authorization_revision: 2,
      current_decision: {
        root_run_id: rid,
        session_id: sid,
        decision_id: "stop-decision",
        authorization_revision: 2,
        action: "stop",
      },
      delivery_status: "pending",
    };
    throw new RequestError("network_error");
  });
  const { result } = renderHook(() =>
    useConversation({
      ownerKey: "actor/space",
      projectID: pid,
      sessionID: sid,
      enabled: true,
    }),
  );
  await waitFor(() => expect(result.current.runs).toHaveLength(1));
  await act(() => result.current.stop());
  expect(result.current.stopping).toBe(true);
  expect(result.current.error).toBe("");
  await act(() => result.current.stop());
  expect(calls.command).toHaveBeenCalledTimes(1);
});

it.each([
  { earlier: { authorization_revision: 1 }, delivery: "pending" },
  {
    earlier: {
      authorization_revision: 2,
      current_decision: {
        root_run_id: rid,
        decision_id: "stop",
        action: "stop",
        authorization_revision: 2,
      },
      delivery_status: "pending",
    },
    delivery: "applied",
  },
])(
  "keeps a Stop decision at $delivery when its history read resolves late",
  async ({ earlier, delivery }) => {
    const initial = Promise.withResolvers<API.ControlStatus>();
    const running = {
      ...snapshot,
      state: { ...snapshot.state, status: "running" },
    };
    const decision = {
      root_run_id: rid,
      session_id: sid,
      decision_id: "stop",
      action: "stop",
      authorization_revision: 2,
    };
    const currentControl = {
      authorization_revision: 2,
      current_decision: decision,
      delivery_status: delivery,
    };
    calls.read.mockResolvedValue({
      id: sid,
      project_id: pid,
      title: "历史",
      execution_revision: 2,
      run: running,
    });
    calls.run.mockResolvedValue(running);
    calls.control
      .mockReturnValueOnce(initial.promise)
      .mockResolvedValueOnce({ authorization_revision: 1 })
      .mockResolvedValueOnce(currentControl);
    calls.command.mockResolvedValue({ decision, delivery_status: "pending" });
    const { result } = renderHook(() =>
      useConversation({
        ownerKey: "actor/space",
        projectID: pid,
        enabled: true,
        sessionID: sid,
      }),
    );
    await waitFor(() => expect(calls.control).toHaveBeenCalledTimes(1));
    await act(() => result.current.stop());
    expect(result.current.control?.delivery_status).toBe(delivery);
    await act(async () => initial.resolve(earlier));
    expect(result.current.control?.delivery_status).toBe(delivery);
    expect(result.current.stopping).toBe(delivery === "pending");
  },
);

it("does not publish an old run's control after a new run is accepted", async () => {
  const initial = Promise.withResolvers<API.ControlStatus>();
  const nextRun = "00000000-0000-4000-8000-000000000004";
  calls.read.mockResolvedValue({
    id: sid,
    project_id: pid,
    title: "历史",
    execution_revision: 2,
    run: snapshot,
  });
  calls.control.mockReturnValueOnce(initial.promise);
  calls.start.mockResolvedValue({ ...receipt, root_run_id: nextRun });
  calls.run.mockResolvedValue({ ...snapshot, root_run_id: nextRun });
  const { result } = renderHook(() =>
    useConversation({
      ownerKey: "actor/space",
      projectID: pid,
      enabled: true,
      sessionID: sid,
      initialDraft: draft(),
    }),
  );
  await waitFor(() => expect(result.current.canSend).toBe(true));
  await act(() => result.current.send());
  expect(result.current.activeRunID).toBe(nextRun);
  await act(async () =>
    initial.resolve({
      authorization_revision: 2,
      current_decision: {
        root_run_id: rid,
        decision_id: "previous",
        authorization_revision: 2,
        action: "stop",
      },
      delivery_status: "pending",
    }),
  );
  expect(result.current.control).toBeNull();
});

it("keeps a durable Stop visible across a failed read and failed poll until delivery settles", async () => {
  const running = {
    ...snapshot,
    state: { ...snapshot.state, status: "running" },
  };
  const decision = {
    root_run_id: rid,
    session_id: sid,
    decision_id: "stop",
    action: "stop",
    authorization_revision: 2,
  };
  const unavailable = new RequestError("dependency_unavailable", 503);
  calls.read.mockResolvedValue({
    id: sid,
    project_id: pid,
    title: "历史",
    execution_revision: 2,
    run: running,
  });
  calls.run.mockResolvedValue(running);
  calls.control
    .mockResolvedValueOnce({ authorization_revision: 1 })
    .mockResolvedValueOnce({ authorization_revision: 1 })
    .mockRejectedValueOnce(unavailable)
    .mockRejectedValueOnce(unavailable)
    .mockResolvedValue({
      authorization_revision: 2,
      current_decision: decision,
      delivery_status: "applied",
      application_receipt: {
        receipt_id: "receipt",
        decision_id: "stop",
        authorization_revision: 2,
        status: "applied",
      },
    });
  calls.command.mockResolvedValue({ decision, delivery_status: "pending" });
  const { result } = renderHook(() =>
    useConversation({
      ownerKey: "actor/space",
      projectID: pid,
      enabled: true,
      sessionID: sid,
    }),
  );
  await waitFor(() => expect(calls.control).toHaveBeenCalledTimes(1));
  jest.useFakeTimers();
  try {
    await act(() => result.current.stop());
    expect(result.current.stopping).toBe(true);
    expect(result.current.error).toContain("结果待确认");
    await act(() => jest.advanceTimersByTimeAsync(1000));
    expect(result.current.stopping).toBe(true);
    expect(result.current.error).toContain("结果待确认");
    await act(() => jest.advanceTimersByTimeAsync(1000));
    expect(result.current.stopping).toBe(false);
    expect(result.current.error).toBe("");
    expect(calls.command).toHaveBeenCalledTimes(1);
  } finally {
    jest.useRealTimers();
  }
});

it.each(["timer", "focus"] as const)(
  "停止决定延迟送达时通过 %s 恢复，保留先完成的回复且不重复提交",
  async (trigger) => {
    const decision = {
      root_run_id: rid,
      session_id: sid,
      decision_id: "stop-late",
      authorization_revision: 2,
      action: "stop",
    };
    const pending = {
      current_decision: decision,
      delivery_status: "pending",
      authorization_revision: 2,
    };
    calls.read.mockResolvedValue({
      id: sid,
      project_id: pid,
      title: "历史",
      execution_revision: 2,
      run: snapshot,
    });
    calls.run.mockResolvedValue(snapshot);
    calls.control.mockResolvedValue(pending);
    jest.useFakeTimers();
    try {
      const { result, unmount } = renderHook(() =>
        useConversation({
          ownerKey: "actor/space",
          projectID: pid,
          sessionID: sid,
          enabled: true,
        }),
      );
      await act(() => jest.advanceTimersByTimeAsync(0));
      expect(result.current.stopping).toBe(true);
      await act(() => jest.advanceTimersByTimeAsync(30500));
      expect(result.current.stopping).toBe(true);
      expect(result.current.error).toContain("结果待确认");
      const count = calls.control.mock.calls.length;
      await act(() => jest.advanceTimersByTimeAsync(4000));
      expect(calls.control).toHaveBeenCalledTimes(count);
      calls.control.mockResolvedValue({
        ...pending,
        delivery_status: "applied",
        application_receipt: {
          receipt_id: "receipt",
          decision_id: "stop-late",
          authorization_revision: 2,
          status: "applied",
        },
      });
      if (trigger === "focus") {
        await act(async () => {
          window.dispatchEvent(new Event("focus"));
          window.dispatchEvent(new Event("focus"));
        });
      } else await act(() => jest.advanceTimersByTimeAsync(15000));
      expect(calls.control).toHaveBeenCalledTimes(count + 1);
      expect(result.current.stopping).toBe(false);
      expect(result.current.error).toBe("");
      expect(result.current.runMap[rid]?.snapshot.state.status).toBe(
        "completed",
      );
      expect(calls.command).not.toHaveBeenCalled();
      expect(calls.start).not.toHaveBeenCalled();
      unmount();
      await act(() => jest.advanceTimersByTimeAsync(30000));
      expect(calls.control).toHaveBeenCalledTimes(count + 1);
    } finally {
      jest.useRealTimers();
    }
  },
);
it("looks up an uncertain Pause by its original key before considering a new command", async () => {
  const running = {
    ...snapshot,
    state: { ...snapshot.state, status: "running" },
  };
  const decision = {
    root_run_id: rid,
    session_id: sid,
    decision_id: "pause",
    action: "pause",
    authorization_revision: 2,
  };
  const currentControl = {
    authorization_revision: 2,
    current_decision: decision,
    delivery_status: "pending",
  };
  calls.read.mockResolvedValue({
    id: sid,
    project_id: pid,
    title: "历史",
    execution_revision: 2,
    run: running,
  });
  calls.run.mockResolvedValue(running);
  calls.control
    .mockResolvedValueOnce({ authorization_revision: 1 })
    .mockResolvedValueOnce({ authorization_revision: 1 })
    .mockRejectedValueOnce(new RequestError("dependency_unavailable", 503))
    .mockResolvedValue({
      ...currentControl,
      request_decision: decision,
      request_delivery_status: "pending",
    });
  calls.command.mockRejectedValue(new RequestError("network_error"));
  const { result } = renderHook(() =>
    useConversation({
      ownerKey: "actor/space",
      projectID: pid,
      enabled: true,
      sessionID: sid,
    }),
  );
  await waitFor(() => expect(calls.control).toHaveBeenCalledTimes(1));
  await act(() => result.current.command("pause"));
  const originalKey = calls.command.mock.calls[0]![1].request_id;
  await act(() => result.current.command("pause"));
  expect(calls.command).toHaveBeenCalledTimes(1);
  expect(
    calls.control.mock.calls.slice(2).map(([route]) => route.request_id),
  ).toEqual([originalKey, originalKey]);
  expect(result.current.control?.current_decision?.decision_id).toBe("pause");
});

it("checks an absent control receipt read-only, then replays the frozen body on explicit retry", async () => {
  const running = {
    ...snapshot,
    state: { ...snapshot.state, status: "running" },
  };
  const pause = {
    root_run_id: rid,
    session_id: sid,
    decision_id: "pause",
    action: "pause",
    authorization_revision: 2,
  };
  calls.read.mockResolvedValue({
    id: sid,
    project_id: pid,
    title: "历史",
    execution_revision: 2,
    run: running,
  });
  calls.run.mockResolvedValue(running);
  let keyedReads = 0;
  calls.control.mockImplementation(async ({ request_id }) => {
    if (!request_id) return { authorization_revision: 1 };
    keyedReads++;
    if (keyedReads === 1) throw new RequestError("dependency_unavailable", 503);
    if (keyedReads <= 3) throw new RequestError("not_found", 404);
    return {
      authorization_revision: 2,
      current_decision: pause,
      delivery_status: "pending",
      request_decision: pause,
    };
  });
  calls.command
    .mockRejectedValueOnce(new RequestError("network_error"))
    .mockResolvedValueOnce({ decision: pause, delivery_status: "pending" });
  const { result } = renderHook(() =>
    useConversation({
      ownerKey: "actor/space",
      projectID: pid,
      enabled: true,
      sessionID: sid,
    }),
  );
  await waitFor(() => expect(calls.control).toHaveBeenCalledTimes(1));
  await act(() => result.current.command("pause"));
  await act(async () => result.current.refresh());
  expect(keyedReads).toBe(2);
  expect(calls.command).toHaveBeenCalledTimes(1);
  await act(() => result.current.command("pause"));
  expect(calls.command).toHaveBeenCalledTimes(2);
  expect(calls.command.mock.calls[0]![1]).toEqual(
    calls.command.mock.calls[1]![1],
  );
  expect(result.current.error).toBe("");
});

it("retains the original control request across hidden access and permits read-only confirmation", async () => {
  const running = {
    ...snapshot,
    state: { ...snapshot.state, status: "running" },
  };
  const decision = {
    root_run_id: rid,
    session_id: sid,
    decision_id: "pause",
    action: "pause",
    authorization_revision: 2,
  };
  calls.read.mockResolvedValue({
    id: sid,
    project_id: pid,
    execution_revision: 2,
    run: running,
  });
  calls.run.mockResolvedValue(running);
  let readable = true;
  calls.control.mockImplementation(async ({ request_id }) => {
    if (!readable) throw new RequestError("agent_not_found", 404);
    return request_id
      ? {
          authorization_revision: 2,
          current_decision: decision,
          request_decision: decision,
          delivery_status: "pending",
        }
      : { authorization_revision: 1 };
  });
  calls.command.mockImplementation(async () => {
    readable = false;
    throw new RequestError("network_error");
  });
  const { result, rerender } = renderHook(
    ({ writable }) =>
      useConversation({
        ownerKey: "actor/space",
        projectID: pid,
        enabled: true,
        sessionID: sid,
        writable,
      }),
    { initialProps: { writable: true } },
  );
  await waitFor(() => expect(calls.control).toHaveBeenCalledTimes(1));
  await act(() => result.current.command("pause"));
  const key = calls.command.mock.calls[0]![1].request_id;
  await act(() => result.current.command("pause"));
  expect(calls.command).toHaveBeenCalledTimes(1);
  expect(result.current.error).toContain("暂未确认");
  readable = true;
  rerender({ writable: false });
  await act(async () => result.current.refresh());
  expect(calls.control.mock.lastCall?.[0].request_id).toBe(key);
  expect(result.current.control?.current_decision?.decision_id).toBe("pause");
  expect(result.current.error).toBe("");
  expect(calls.command).toHaveBeenCalledTimes(1);
});

it.each(["approve", "reject"] as const)(
  "does not submit the same proposal twice after a durable %s",
  async (action) => {
    const proposal: API.ProposalView = {
      proposal_id: "proposal",
      candidate_hash: "candidate",
      candidate: { kind: "fixture" },
      authorization_revision: 1,
    };
    const acceptedDecision = {
      root_run_id: rid,
      session_id: sid,
      decision_id: action,
      action,
      authorization_revision: 2,
      ...(action === "approve"
        ? {
            proposal_id: proposal.proposal_id,
            candidate_hash: proposal.candidate_hash,
          }
        : {}),
    };
    const newerPause = {
      root_run_id: rid,
      session_id: sid,
      decision_id: "pause",
      action: "pause",
      authorization_revision: 3,
    };
    const waiting = {
      ...snapshot,
      state: { ...snapshot.state, status: "waiting_approval", proposal },
    };
    calls.read.mockResolvedValue({
      id: sid,
      project_id: pid,
      execution_revision: 2,
      run: waiting,
    });
    calls.run.mockResolvedValue(waiting);
    calls.control
      .mockResolvedValueOnce({ authorization_revision: 1 })
      .mockResolvedValueOnce({ authorization_revision: 1 })
      .mockRejectedValueOnce(new RequestError("dependency_unavailable", 503))
      .mockResolvedValue({
        authorization_revision: 3,
        current_decision: newerPause,
        delivery_status: "pending",
      });
    calls.command.mockResolvedValue({
      decision: acceptedDecision,
      delivery_status: "pending",
    });
    const { result } = renderHook(() =>
      useConversation({
        ownerKey: "actor/space",
        projectID: pid,
        enabled: true,
        sessionID: sid,
      }),
    );
    await waitFor(() => expect(calls.control).toHaveBeenCalledTimes(1));
    await act(() => result.current.command(action));
    expect(result.current.control?.current_decision?.decision_id).toBe(action);
    await act(() => result.current.command(action));
    expect(calls.command).toHaveBeenCalledTimes(1);
    expect(result.current.control?.current_decision?.decision_id).toBe("pause");
    expect(result.current.error).toBe("");
  },
);
it("reads the final committed snapshot before closing on a terminal event", async () => {
  calls.read.mockResolvedValue({
    id: sid,
    project_id: pid,
    title: "灯塔归航 · 分镜",
    execution_revision: 3,
  });
  const running = {
    ...snapshot,
    state: {
      status: "running",
      execution_revision: 1,
      authorization_revision: 1,
    },
  };
  calls.run.mockResolvedValue(running);
  const { result } = renderHook(() =>
    useConversation({
      ownerKey: "actor/space",
      projectID: pid,
      enabled: true,
      initialDraft: draft(),
    }),
  );
  await waitFor(() => expect(result.current.canSend).toBe(true));
  await act(() => result.current.send());
  await waitFor(() => expect(calls.events).toHaveBeenCalled());
  const tail = {
    message_id: "tail",
    run_id: rid,
    conversation_id: 1,
    sequence: "2:2",
    part_index: 0,
    kind: "assistant",
    content: "最终尾部文字",
  };
  calls.run.mockResolvedValue({
    ...snapshot,
    snapshot_cursor: "2:2",
    messages_page: { items: [tail], through: "2:2" },
    state: { status: "completed", execution_revision: 3 },
  });
  await act(async () => {
    calls.events.mock.calls[0]![1].adapter({
      id: "2:1",
      event: "agent.state",
      data: { root_run_id: rid, status: "completed", execution_revision: 3 },
    });
  });
  await waitFor(() =>
    expect(
      result.current.runs[0]?.messages.map((part) => part.content),
    ).toContain("最终尾部文字"),
  );
  expect(calls.create.mock.calls[0]?.[1].title).toBe("新会话");
  await waitFor(() =>
    expect(result.current.session?.title).toBe("灯塔归航 · 分镜"),
  );
});
it("submits only the current proposal with Go's authorization revision", async () => {
  const waiting = {
    ...snapshot,
    state: {
      status: "waiting_approval",
      execution_revision: 2,
      authorization_revision: 1,
      proposal: {
        proposal_id: "proposal",
        candidate_hash: "candidate",
        candidate: {},
        authorization_revision: 2,
      },
    },
  };
  calls.read.mockResolvedValue({
    id: sid,
    project_id: pid,
    title: "会话",
    execution_revision: 2,
    run: waiting,
  });
  calls.run.mockResolvedValue(waiting);
  calls.control.mockResolvedValue({ authorization_revision: 2 });
  calls.command.mockResolvedValue({});
  const { result } = renderHook(() =>
    useConversation({
      ownerKey: "actor/space",
      projectID: pid,
      sessionID: sid,
      enabled: true,
    }),
  );
  await waitFor(() => expect(result.current.runs).toHaveLength(1));
  await act(() => result.current.command("approve"));
  expect(calls.command).toHaveBeenCalledWith(
    { pid, sid, rid },
    expect.objectContaining({
      action: "approve",
      proposal_id: "proposal",
      candidate_hash: "candidate",
      expected_authorization_revision: 2,
      request_id: expect.any(String),
    }),
    expect.anything(),
  );
});
it.each(["before decision", "during decision"])(
  "refreshes a quote replaced %s and requires a second click on the new proposal",
  async (timing) => {
    const original = {
      ...snapshot,
      state: {
        status: "waiting_approval",
        execution_revision: 2,
        proposal: {
          proposal_id: "original",
          candidate_hash: "old-hash",
          authorization_revision: 1,
          candidate: {},
        },
      },
    };
    const replacement = {
      ...original,
      snapshot_cursor: "3:1",
      state: {
        ...original.state,
        execution_revision: 3,
        proposal: {
          ...original.state.proposal,
          proposal_id: "replacement",
          candidate_hash: "new-hash",
          authorization_revision: 2,
        },
      },
    };
    calls.read.mockResolvedValue({
      id: sid,
      project_id: pid,
      execution_revision: 2,
      run: original,
    });
    calls.run.mockResolvedValue(original);
    const { result } = renderHook(() =>
      useConversation({
        ownerKey: "actor/space",
        projectID: pid,
        sessionID: sid,
        enabled: true,
      }),
    );
    await waitFor(() =>
      expect(
        result.current.runMap[rid]?.snapshot.state.proposal?.proposal_id,
      ).toBe("original"),
    );
    calls.control.mockResolvedValue({ authorization_revision: 2 });
    if (timing === "during decision") {
      calls.control.mockResolvedValueOnce({ authorization_revision: 1 });
      calls.command.mockRejectedValueOnce(
        new RequestError("agent_revision_conflict", 409),
      );
    }
    calls.run.mockResolvedValue(replacement);
    await act(() => result.current.command("approve"));
    expect(calls.command).toHaveBeenCalledTimes(
      timing === "during decision" ? 1 : 0,
    );
    if (timing === "during decision")
      expect(calls.command.mock.calls[0]?.[1]).toMatchObject({
        proposal_id: "original",
        candidate_hash: "old-hash",
        expected_authorization_revision: 1,
      });
    expect(
      result.current.runMap[rid]?.snapshot.state.proposal?.proposal_id,
    ).toBe("replacement");
    expect(result.current.error).toContain("重新确认");
    await act(() => result.current.command("approve"));
    expect(calls.command).toHaveBeenCalledTimes(
      timing === "during decision" ? 2 : 1,
    );
    expect(calls.command.mock.calls.at(-1)?.[1]).toMatchObject({
      proposal_id: "replacement",
      candidate_hash: "new-hash",
      expected_authorization_revision: 2,
    });
  },
);
it("unmount only closes the event subscription and never sends Stop", async () => {
  const running = {
    ...snapshot,
    state: { status: "running", execution_revision: 1 },
  };
  calls.read.mockResolvedValue({
    id: sid,
    project_id: pid,
    title: "会话",
    execution_revision: 1,
    run: running,
  });
  calls.run.mockResolvedValue(running);
  const { result, unmount } = renderHook(() =>
    useConversation({
      ownerKey: "actor/space",
      projectID: pid,
      sessionID: sid,
      enabled: true,
    }),
  );
  await waitFor(() => expect(result.current.runs).toHaveLength(1));
  unmount();
  expect(calls.command).not.toHaveBeenCalled();
});
it("先显示本次发送的正文，收据到达后保留至原任务快照接管", async () => {
  let finish!: (run: typeof snapshot) => void;
  calls.run.mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const { result } = renderHook(() =>
    useConversation({
      ownerKey: "actor/space",
      projectID: pid,
      enabled: true,
      initialDraft: draft(),
    }),
  );
  await waitFor(() => expect(result.current.canSend).toBe(true));
  let sending!: Promise<void>;
  act(() => {
    sending = result.current.send();
  });
  expect(result.current.outgoing?.text).toBe("写一个故事");
  expect(result.current.phase).toBe("submitting");
  await waitFor(() => expect(calls.run).toHaveBeenCalledTimes(1));
  expect(result.current.outgoing?.text).toBe("写一个故事");
  expect(result.current.activeRunID).toBe(rid);
  expect(result.current.phase).toBe("idle");
  await act(async () => {
    finish(snapshot);
    await sending;
  });
  expect(result.current.outgoing).toBeUndefined();
  expect(result.current.runs).toHaveLength(1);
});
it("受理前明确拒绝不留下消息，原文仍可修改", async () => {
  calls.start.mockRejectedValue(new RequestError("denied", 403));
  const { result } = renderHook(() =>
    useConversation({
      ownerKey: "actor/space",
      projectID: pid,
      enabled: true,
      initialDraft: draft(),
    }),
  );
  await waitFor(() => expect(result.current.canSend).toBe(true));
  await act(async () => {
    await result.current.send();
  });
  expect(result.current.outgoing).toBeUndefined();
  expect(result.current.draft.document).toEqual(draft().document);
  expect(calls.rememberTurn).not.toHaveBeenCalled();
});
it.each([503, 403, 0, "switch"])(
  "受理后首个快照失败时只补读原任务，拒绝或切换时停止 (%s)",
  async (reason) => {
    calls.run.mockRejectedValueOnce(
      new RequestError(
        reason === 0 ? "request_unconfirmed" : "agent_unavailable",
        typeof reason === "number" ? reason : 503,
      ),
    );
    const { result, unmount } = renderHook(() =>
      useConversation({
        ownerKey: "actor/space",
        projectID: pid,
        enabled: true,
        initialDraft: draft(),
      }),
    );
    await waitFor(() => expect(result.current.canSend).toBe(true));
    jest.useFakeTimers();
    try {
      let sending!: Promise<unknown>;
      await act(async () => {
        sending = result.current.send();
        await jest.advanceTimersByTimeAsync(1);
      });
      expect(calls.run).toHaveBeenCalledTimes(1);
      if (reason === "switch") unmount();
      await act(async () => {
        await jest.advanceTimersByTimeAsync(1000);
        await sending;
      });
      expect(calls.create).toHaveBeenCalledTimes(1);
      expect(calls.start).toHaveBeenCalledTimes(1);
      if (reason === 403 || reason === "switch") {
        expect(calls.run).toHaveBeenCalledTimes(1);
        return;
      }
      expect(calls.run).toHaveBeenCalledTimes(2);
      expect(calls.run.mock.calls[1]![0]).toEqual({ pid, sid, rid });
      expect(result.current.error).toBeFalsy();
      expect(result.current.runs).toHaveLength(1);
      expect(result.current.connection).toBe("connected");
    } finally {
      jest.useRealTimers();
    }
  },
);

it("新对话在本页接续首轮时只订阅一次，后续草稿属于已受理的会话", async () => {
  const admitted = mockFn();
  calls.run.mockResolvedValue({
    ...snapshot,
    state: { ...snapshot.state, status: "running" },
  });
  const { result, rerender } = renderHook(
    (retainedSessionID: string | undefined) =>
      useConversation({
        ownerKey: "actor/space",
        projectID: pid,
        enabled: true,
        initialDraft: draft(),
        retainedSessionID,
        onAccepted: admitted,
      }),
    { initialProps: undefined as string | undefined },
  );
  await waitFor(() => expect(result.current.canSend).toBe(true));
  await act(async () => {
    await result.current.send();
  });
  expect(admitted.mock.calls[0]?.[0]).toBe(sid);
  rerender(sid);
  expect(result.current.sessionID).toBe(sid);
  expect(calls.rememberTurn).not.toHaveBeenCalled();
  expect(calls.run).toHaveBeenCalledTimes(1);
  expect(calls.events).toHaveBeenCalledTimes(1);
  const next = draft();
  act(() => result.current.changeDraft(next));
  expect(calls.saveDraft).toHaveBeenLastCalledWith(`${pid}/${sid}`, next);
});
it("受理后跳转没有完成时，当前页仅读取原任务，不再次提交", async () => {
  const { result } = renderHook(() =>
    useConversation({
      ownerKey: "actor/space",
      projectID: pid,
      enabled: true,
      initialDraft: draft(),
      opensSession: true,
      onAccepted: mockFn(),
    }),
  );
  await waitFor(() => expect(result.current.canSend).toBe(true));
  jest.useFakeTimers();
  try {
    await act(async () => {
      await result.current.send();
    });
    expect(result.current.outgoing?.text).toBe("写一个故事");
    expect(calls.run).not.toHaveBeenCalled();
    await act(() => jest.advanceTimersByTimeAsync(1500));
    expect(calls.run).toHaveBeenCalledTimes(1);
    expect(result.current.outgoing).toBeUndefined();
    expect(result.current.runs).toHaveLength(1);
    expect(calls.start).toHaveBeenCalledTimes(1);
  } finally {
    jest.useRealTimers();
  }
});

it("新对话跳转只由目标页订阅，等待历史时已显示首条消息", async () => {
  const navigate = mockFn();
  const first = renderHook(() =>
    useConversation({
      ownerKey: "actor/space",
      projectID: pid,
      enabled: true,
      initialDraft: draft(),
      opensSession: true,
      onAccepted: navigate,
    }),
  );
  await waitFor(() => expect(first.result.current.canSend).toBe(true));
  await act(async () => {
    await first.result.current.send();
  });
  const turn = calls.rememberTurn.mock.calls[0]?.[0];
  expect(turn).toMatchObject({
    projectID: pid,
    sessionID: sid,
    runID: rid,
    message: { text: "写一个故事" },
  });
  expect(calls.rememberTurn.mock.invocationCallOrder[0]).toBeLessThan(
    navigate.mock.invocationCallOrder[0]!,
  );
  expect(calls.run).not.toHaveBeenCalled();
  expect(calls.events).not.toHaveBeenCalled();
  first.unmount();
  calls.readTurn.mockReturnValue(turn);
  let resume!: (data: unknown) => void;
  calls.read.mockImplementation(
    () =>
      new Promise((resolve) => {
        resume = resolve;
      }),
  );
  const { result } = renderHook(() =>
    useConversation({
      ownerKey: "actor/space",
      projectID: pid,
      enabled: true,
      sessionID: sid,
    }),
  );
  expect(result.current.outgoing).toEqual(turn.message);
  expect(calls.forgetTurn).toHaveBeenCalledWith(turn);
  expect(calls.events).toHaveBeenCalledTimes(1);
  await act(async () => resume({ id: sid, project_id: pid, run: snapshot }));
  await waitFor(() => expect(result.current.runs).toHaveLength(1));
  expect(result.current.outgoing).toBeUndefined();
  expect(calls.start).toHaveBeenCalledTimes(1);
});
it("hands the unsent draft to the accepted session before navigation", async () => {
  let admit!: (value: typeof receipt) => void;
  calls.start.mockImplementation(
    () =>
      new Promise((resolve) => {
        admit = resolve;
      }),
  );
  const navigate = mockFn();
  const { result } = renderHook(() =>
    useConversation({
      ownerKey: "actor/space",
      projectID: pid,
      enabled: true,
      initialDraft: draft(),
      onAccepted: navigate,
    }),
  );
  await waitFor(() => expect(result.current.canSend).toBe(true));
  let sending!: Promise<void>;
  act(() => {
    sending = result.current.send();
  });
  await waitFor(() => expect(calls.start).toHaveBeenCalledTimes(1));
  const next = draft();
  next.document.content[0]!.content = [
    { type: "text", text: "下一条尚未发送" },
  ];
  act(() => result.current.changeDraft(next));
  expect(result.current.outgoing?.text).toBe("写一个故事");
  await act(async () => {
    admit(receipt);
    await sending;
  });
  expect(calls.saveDraft).toHaveBeenCalledWith(`${pid}/${sid}`, next);
  const handoff =
    calls.saveDraft.mock.invocationCallOrder[
      calls.saveDraft.mock.calls.findIndex(
        (args) => args[0] === `${pid}/${sid}`,
      )
    ]!;
  expect(handoff).toBeLessThan(navigate.mock.invocationCallOrder[0]!);
});
it("renews an expired message cursor from a fresh snapshot", async () => {
  const paged = {
    ...snapshot,
    messages_page: { items: [], through: "5:1", next_cursor: "expired" },
  };
  calls.read.mockResolvedValue({
    id: sid,
    project_id: pid,
    title: "会话",
    execution_revision: 2,
    run: paged,
  });
  calls.messages.mockRejectedValue(new RequestError("cursor_expired", 410));
  calls.run.mockResolvedValue({
    ...paged,
    messages_page: { items: [], through: "6:1", next_cursor: "renewed" },
  });
  const { result } = renderHook(() =>
    useConversation({
      ownerKey: "actor/space",
      projectID: pid,
      sessionID: sid,
      enabled: true,
    }),
  );
  await waitFor(() => expect(result.current.runs).toHaveLength(1));
  await act(() => result.current.loadOlderMessages(rid));
  expect(result.current.runMap[rid]?.older).toEqual({
    before: "renewed",
    through: "6:1",
  });
});
it("retains accepted messages and reads Go control facts while Agent refresh is offline", async () => {
  const running = {
    ...snapshot,
    state: { status: "running", execution_revision: 2 },
  };
  calls.read.mockResolvedValue({
    id: sid,
    project_id: pid,
    title: "原会话",
    execution_revision: 2,
    run: running,
  });
  calls.run.mockResolvedValue(running);
  const { result } = renderHook(() =>
    useConversation({
      ownerKey: "actor/space",
      projectID: pid,
      sessionID: sid,
      enabled: true,
    }),
  );
  await waitFor(() => expect(result.current.runs).toHaveLength(1));
  calls.read.mockRejectedValue(new RequestError("agent_unavailable", 503));
  calls.control.mockResolvedValue({
    authorization_revision: 2,
    current_decision: {
      root_run_id: rid,
      action: "stop",
      decision_id: "original-stop",
      authorization_revision: 2,
    },
    delivery_status: "pending",
  });
  act(() => result.current.refresh());
  await waitFor(() => expect(result.current.error).toBeTruthy());
  expect(result.current.runs).toHaveLength(1);
  await waitFor(() => expect(result.current.stopping).toBe(true));
  expect(calls.command).not.toHaveBeenCalled();
});
it("会话读取失败时禁用发送，重试只读原会话并保留未发草稿", async () => {
  calls.read
    .mockRejectedValueOnce(new RequestError("agent_unavailable", 503))
    .mockResolvedValue({
      id: sid,
      project_id: pid,
      title: "已受理的分镜",
      execution_revision: 1,
    });
  const { result } = renderHook(() =>
    useConversation({
      ownerKey: "actor/space",
      projectID: pid,
      sessionID: sid,
      enabled: true,
      initialDraft: draft(),
    }),
  );
  await waitFor(() => expect(result.current.historyLoading).toBe(false));
  expect(result.current.canSend).toBe(false);
  await act(() => result.current.send());
  expect(calls.start).not.toHaveBeenCalled();
  expect(result.current.sendReason).toContain("重新读取");
  expect(result.current.retryHistory).toBeDefined();
  act(() => result.current.retryHistory?.());
  await waitFor(() => expect(result.current.session?.id).toBe(sid));
  expect(calls.read).toHaveBeenCalledTimes(2);
  expect(calls.read).toHaveBeenLastCalledWith({ pid, sid }, expect.anything());
  expect(result.current.retryHistory).toBeUndefined();
  expect(result.current.draft).toEqual(draft());
  expect(calls.create).not.toHaveBeenCalled();
  expect(calls.command).not.toHaveBeenCalled();
  expect(calls.start).not.toHaveBeenCalled();
});

it("pins the production obligation on the original request across an uncertain response", async () => {
  const canvasID = "00000000-0000-4000-8000-000000000099";
  calls.create.mockResolvedValue({
    id: sid,
    project_id: pid,
    canvas_id: canvasID,
    title: "写一个故事",
    execution_revision: 0,
  });
  calls.start.mockRejectedValue(new RequestError("network_error"));
  calls.submission.mockResolvedValue(undefined);
  const original = { kind: "production", required_deliveries: 1 } as const;
  const { result, rerender } = renderHook(
    ({ goalContract }) =>
      useConversation({
        ownerKey: "actor/space",
        projectID: pid,
        enabled: true,
        canvasID,
        initialDraft: draft(),
        goalContract,
      }),
    { initialProps: { goalContract: original as API.GoalContract } },
  );
  await waitFor(() => expect(result.current.canSend).toBe(true));
  await act(() => result.current.send());
  expect(calls.start.mock.calls[0]![1].goal_contract).toEqual(original);
  expect(calls.create.mock.calls[0]![1].canvas_id).toBe(
    "00000000-0000-4000-8000-000000000099",
  );
  expect(calls.start.mock.calls[0]![1].canvas_id).toBe(
    "00000000-0000-4000-8000-000000000099",
  );
  rerender({ goalContract: { kind: "production", required_deliveries: 2 } });
  await act(() => result.current.send());
  for (const [, body] of calls.start.mock.calls) {
    expect(body.goal_contract).toEqual(original);
    expect(body.request_id).toBe(calls.start.mock.calls[0]![1].request_id);
  }
});

it("refreshes registered studio methods in the same assistant and sends the focused episode without choosing a package", async () => {
  const { result } = renderHook(() =>
    useConversation({
      ownerKey: "actor/space",
      projectID: pid,
      enabled: true,
      initialDraft: draft(),
      studioContext: { episode_id: sid },
    }),
  );
  await waitFor(() => expect(result.current.canSend).toBe(true));
  expect(result.current.skills).toEqual([]);
  calls.skills.mockResolvedValue([
    { name: "新登记的方法", builtin_name: "registered-method" },
  ]);
  act(() => result.current.refreshSkillCatalog());
  await waitFor(() =>
    expect(result.current.skills[0]?.name).toBe("新登记的方法"),
  );
  await act(() => result.current.send());
  const manifest = calls.start.mock.calls[0]![1].manifest;
  expect(manifest.studio_context).toEqual({ episode_id: sid });
  expect(manifest.builtin_skills).toBeUndefined();
});

it.each(["已确认", "仍未确认", "查询失败"])(
  "完成后核对结果时不提前解锁发送，核对%s后结束过渡",
  async (outcome) => {
    calls.read.mockResolvedValue({ id: sid, project_id: pid, run: snapshot });
    let finish!: () => void;
    calls.current
      .mockResolvedValueOnce({ unresolved_run_ids: [rid] })
      .mockImplementationOnce(
        () =>
          new Promise((resolve, reject) => {
            finish = () =>
              outcome === "查询失败"
                ? reject(new RequestError("agent_unavailable", 503))
                : resolve({
                    unresolved_run_ids: outcome === "已确认" ? [] : [rid],
                  });
          }),
      );
    const { result } = renderHook(() =>
      useConversation({
        ownerKey: "actor/space",
        projectID: pid,
        sessionID: sid,
        enabled: true,
        initialDraft: draft(),
      }),
    );
    await waitFor(() => expect(calls.current).toHaveBeenCalledTimes(2));
    expect(result.current.verifyingCompletion).toBe(true);
    expect(result.current.unresolved).toEqual([rid]);
    expect(result.current.canSend).toBe(false);
    await act(async () => finish());
    expect(result.current.verifyingCompletion).toBe(false);
    expect(result.current.unresolved).toEqual(
      outcome === "已确认" ? [] : [rid],
    );
    expect(result.current.canSend).toBe(outcome === "已确认");
    expect(calls.start).not.toHaveBeenCalled();
  },
);

it("rechecks an unresolved run after its terminal snapshot while preserving other unresolved attempts", async () => {
  calls.read.mockResolvedValue({
    id: sid,
    project_id: pid,
    title: "跨集",
    execution_revision: 2,
    run: snapshot,
  });
  calls.current
    .mockResolvedValueOnce({ unresolved_run_ids: [rid, "older"] })
    .mockResolvedValue({ unresolved_run_ids: ["older"] });
  const { result } = renderHook(() =>
    useConversation({
      ownerKey: "actor/space",
      projectID: pid,
      sessionID: sid,
      enabled: true,
    }),
  );
  await waitFor(() => expect(result.current.unresolved).toEqual(["older"]));
  expect(calls.current).toHaveBeenCalledTimes(2);
});

it.each(["image", "video"] as const)(
  "仅向 %s 节点提供当前项目匹配的方法，并提交所选资源摘要",
  async (kind) => {
    const skill = {
      name: "新增方法",
      enabled: true,
      generation_kind: kind,
      builtin_name: "new-method",
      skill_id: "new-id",
      resource_hash: "a".repeat(64),
      version: "builtin",
    };
    calls.skills.mockResolvedValue([
      skill,
      {
        ...skill,
        skill_id: "wrong-kind",
        generation_kind: kind === "image" ? "video" : "image",
      },
    ]);
    const { result } = renderHook(() =>
      useConversation({
        ownerKey: "actor/scope",
        projectID: pid,
        enabled: true,
        initialDraft: draft(),
        generationKind: kind,
      }),
    );
    await waitFor(() => expect(result.current.skills).toEqual([skill]));
    expect(result.current.canSend).toBe(false);
    act(() =>
      result.current.changeSettings({
        ...result.current.settings,
        skills: [skill],
      }),
    );
    await waitFor(() => expect(result.current.canSend).toBe(true));
    await act(() => result.current.send());
    expect(calls.start.mock.calls[0]![1].manifest.builtin_skills).toEqual([
      { name: skill.builtin_name, digest: skill.resource_hash },
    ]);
  },
);

const reviewCanvas = "00000000-0000-4000-8000-000000000099";
const selectedSource = { id: rid, title: "文本 1", kind: "文本", version: "1" };
const otherSource = { id: sid, title: "图片 1", kind: "图片", version: "1" };
const canvasContext = {
  canvasID: reviewCanvas,
  revision: "2",
  commitSeq: "7",
  synced: true,
  nodes: [selectedSource, otherSource],
};
function renderLiveCanvas() {
  return renderHook(
    (props: Partial<ConversationOptions>) =>
      useConversation({
        ownerKey: "actor/space",
        projectID: pid,
        canvasID: reviewCanvas,
        enabled: true,
        canvasMentions: canvasContext,
        ...props,
      }),
    { initialProps: { canvasContextIDs: [] } as Partial<ConversationOptions> },
  );
}
it("只带画布引用发送时标明需要澄清，输入同名文字后保留用户意图", async () => {
  for (const authored of [false, true]) {
    const { result, rerender, unmount } = renderLiveCanvas();
    await waitFor(() => expect(result.current.model?.key).toBe(model.key));
    rerender({ canvasContextIDs: [rid] });
    if (authored) {
      const input = emptyPromptDraft();
      input.document.content[0]!.content = [{ type: "text", text: "@文本 1" }];
      act(() => result.current.changeDraft(input));
    }
    expect(result.current.autoMode).toBe(true);
    expect(result.current.canSend).toBe(true);
    expect(calls.start).not.toHaveBeenCalled();
    await act(() => result.current.send());
    const body = calls.start.mock.calls[0]![1];
    expect(body.manifest).toMatchObject({
      model_key: model.key,
      planning_mode: "auto",
      canvas_references: {
        canvas_id: reviewCanvas,
        revision: "2",
        commit_seq: "7",
        node_ids: [rid],
      },
    });
    expect(body.manifest.canvas_reference_only).toBe(
      authored ? undefined : true,
    );
    expect(body.manifest.canvas_selection).toBeUndefined();
    expect(body.manifest.builtin_skills).toBeUndefined();
    expect(JSON.stringify(body.input.document)).toContain("@文本 1");
    unmount();
    calls.start.mockClear();
  }
});

it("首页仅在新建画布时提供当前项目的画布编排技能，并绑定新画布和技能版本", async () => {
  const pin = {
    skill_id: rid,
    version: "1.1.0",
    resource_hash: "e".repeat(64),
    builtin_name: "canvas-scene-builder",
  };
  const scene = {
    ...pin,
    name: "画布可视化编排",
    enabled: true,
    scope: "current-project",
    entries: ["canvas", "chat"],
    delivery_kind: "canvas-scene",
  };
  const common = { name: "通用", enabled: true, scope: "submitted-text" };
  calls.skills.mockResolvedValue([
    common,
    scene,
    { ...scene, skill_id: "other", delivery_kind: "text" },
    { ...scene, skill_id: "chat", entries: ["chat"] },
    { ...scene, skill_id: "no-entry", entries: [] },
    { ...scene, skill_id: "off", enabled: false },
    { ...scene, skill_id: "selected", scope: "canvas-selection" },
  ]);
  const open = (createCanvas: boolean) =>
    renderHook(() =>
      useConversation({
        ownerKey: "actor/space",
        projectID: pid,
        enabled: true,
        independent: true,
        createCanvas,
        initialDraft: draft(),
      }),
    );
  const chat = open(false);
  await waitFor(() => expect(chat.result.current.skills).toEqual([common]));
  chat.unmount();
  const { result } = open(true);
  await waitFor(() => expect(result.current.skills).toEqual([common, scene]));
  act(() => result.current.changeSettings({ modelKey: null, skills: [pin] }));
  expect(calls.create).not.toHaveBeenCalled();
  await waitFor(() => expect(result.current.canSend).toBe(true));
  await act(() => result.current.send());
  expect(calls.create).toHaveBeenCalledTimes(1);
  expect(calls.create.mock.calls[0]![1]).toMatchObject({
    create_private_canvas: true,
  });
  expect(calls.start).toHaveBeenCalledTimes(1);
  expect(calls.start.mock.calls[0]![1]).toMatchObject({
    canvas_id: reviewCanvas,
    manifest: {
      planning_mode: "auto",
      builtin_skills: [{ name: pin.builtin_name, digest: pin.resource_hash }],
    },
  });
});

it("新建画布沿用画布的自动规划和技能目录，绑定受理画布", async () => {
  const skill = {
    skill_id: rid,
    version: "1",
    resource_hash: "b".repeat(64),
    enabled: true,
    name: "分镜",
    entries: ["canvas"],
    scope: "submitted-text",
  };
  calls.skills.mockResolvedValue([
    skill,
    { ...skill, skill_id: "chat", entries: ["chat"] },
    { ...skill, skill_id: "selection", scope: "canvas-selection" },
    { ...skill, skill_id: "project", scope: "current-project" },
  ]);
  const settings = new Map<string, unknown>([
    [pid, { modelKey: "chat-only", skills: [] }],
  ]);
  calls.readSettings.mockImplementation((key: string) => settings.get(key));
  calls.saveSettings.mockImplementation((key: string, value: unknown) =>
    settings.set(key, value),
  );
  const onAccepted = jest.fn();
  const open = () =>
    renderHook(() =>
      useConversation({
        ownerKey: "actor/space",
        projectID: pid,
        enabled: true,
        independent: true,
        createCanvas: true,
        initialDraft: draft(),
        onAccepted,
      }),
    );
  const first = open();
  await waitFor(() => expect(first.result.current.skills).toEqual([skill]));
  expect(first.result.current.autoMode).toBe(true);
  const pin = {
    skill_id: rid,
    version: skill.version,
    resource_hash: skill.resource_hash,
  };
  act(() =>
    first.result.current.changeSettings({ modelKey: model.key, skills: [pin] }),
  );
  expect(first.result.current.autoMode).toBe(false);
  expect(settings.get(pid)).toMatchObject({ modelKey: "chat-only" });
  first.unmount();
  const { result } = open();
  await waitFor(() => expect(result.current.canSend).toBe(true));
  expect(result.current.autoMode).toBe(false);
  expect(result.current.settings.skills).toEqual([pin]);
  act(() =>
    result.current.changeSettings({
      ...result.current.settings,
      modelKey: null,
    }),
  );
  expect(calls.create).not.toHaveBeenCalled();
  await act(() => result.current.send());
  expect(calls.create.mock.calls[0]![1]).toMatchObject({
    create_private_canvas: true,
  });
  expect(calls.start.mock.calls[0]![1]).toMatchObject({
    canvas_id: reviewCanvas,
    manifest: { planning_mode: "auto", model_key: model.key, skills: [pin] },
  });
  expect(onAccepted).toHaveBeenCalledWith(sid, reviewCanvas);
  expect(calls.rememberSceneHandoff).toHaveBeenCalledWith(
    `actor/space/${pid}/${sid}/${rid}`,
    reviewCanvas,
  );
  expect(calls.run).not.toHaveBeenCalled();
  expect(calls.changed).not.toHaveBeenCalled();
  expect(settings.get(`skills/${pid}/${pid}/${sid}`)).toMatchObject({
    modelKey: null,
    skills: [pin],
  });
  expect(settings.get(pid)).toMatchObject({ modelKey: "chat-only" });
});

it("画布规划模式跟随草稿，不覆盖其他画布或独立会话的手选模型", async () => {
  const settings = new Map<string, unknown>([
    [pid, { modelKey: "chat-model", skills: [] }],
  ]);
  calls.readSettings.mockImplementation((key: string) => settings.get(key));
  calls.saveSettings.mockImplementation((key: string, value: unknown) =>
    settings.set(key, value),
  );
  const first = renderLiveCanvas();
  await waitFor(() => expect(first.result.current.model?.key).toBe(model.key));
  expect(first.result.current.autoMode).toBe(true);
  act(() =>
    first.result.current.changeSettings({
      ...first.result.current.settings,
      modelKey: model.key,
    }),
  );
  expect(settings.get(pid)).toMatchObject({ modelKey: "chat-model" });
  first.unmount();
  const restored = renderLiveCanvas();
  await waitFor(() =>
    expect(restored.result.current.model?.key).toBe(model.key),
  );
  expect(restored.result.current.autoMode).toBe(false);
  restored.rerender({
    canvasID: "other-canvas",
    canvasMentions: undefined,
    canvasContextIDs: [],
  });
  await waitFor(() => expect(restored.result.current.autoMode).toBe(true));
  restored.rerender({ canvasID: "studio-canvas", generationKind: "image" });
  await waitFor(() => {
    expect(restored.result.current.modelCatalogLoading).toBe(false);
    expect(restored.result.current.skillsLoading).toBe(false);
  });
  expect(restored.result.current.autoMode).toBe(false);
  expect(restored.result.current.settings.modelKey).toBe("chat-model");
});

it.each([true, false])(
  "恢复最近会话的画布规划模式，用户可改选或回到自动模式 (%s)",
  async (automatic) => {
    calls.models.mockResolvedValue({
      items: [
        {
          ...model,
          key: "unavailable",
          available: false,
          current_price: undefined,
        },
        { ...model, key: "first" },
        model,
      ],
    });
    calls.read.mockResolvedValue({
      id: sid,
      project_id: pid,
      canvas_id: reviewCanvas,
      title: "会话",
      execution_revision: 2,
      run: {
        ...snapshot,
        manifest: {
          model_key: model.key,
          ...(automatic ? { planning_mode: "auto" } : {}),
        },
      },
    });
    const { result } = renderHook(() =>
      useConversation({
        ownerKey: "actor/space",
        projectID: pid,
        canvasID: reviewCanvas,
        canvasContextIDs: [],
        sessionID: sid,
        enabled: true,
        initialDraft: draft(),
      }),
    );
    await waitFor(() => expect(result.current.runs).toHaveLength(1));
    expect(result.current.autoMode).toBe(automatic);
    expect(result.current.model?.key).toBe(automatic ? "first" : model.key);
    act(() =>
      result.current.changeSettings({
        ...result.current.settings,
        modelKey: "already-removed",
      }),
    );
    expect(result.current.autoMode).toBe(false);
    expect(result.current.model).toBeUndefined();
    expect(result.current.canSend).toBe(false);
    act(() =>
      result.current.changeSettings({
        ...result.current.settings,
        modelKey: null,
      }),
    );
    expect(result.current.autoMode).toBe(true);
    expect(result.current.model?.key).toBe("first");
    act(() =>
      result.current.changeSettings({
        ...result.current.settings,
        modelKey: model.key,
      }),
    );
    expect(result.current.autoMode).toBe(false);
    expect(result.current.model?.key).toBe(model.key);
    await act(() => result.current.send());
    expect(calls.start.mock.calls[0]![1].manifest.model_key).toBe(model.key);
    expect(
      calls.start.mock.calls[0]![1].manifest.planning_mode,
    ).toBeUndefined();
  },
);

it("follows local selections without forcing a review, keeps authored references and sends the exact nodes", async () => {
  calls.skills.mockResolvedValue([
    {
      name: "故事开发",
      enabled: true,
      scope: "current-project",
      entries: ["canvas"],
    },
  ]);
  const { result, rerender } = renderLiveCanvas();
  await waitFor(() => expect(result.current.model?.key).toBe("planner"));
  rerender({ canvasContextIDs: [rid] });
  expect(result.current.canvasDraft?.nodes.map((n) => n.id)).toEqual([rid]);
  expect(result.current.skills.map((s) => s.name)).toEqual(["故事开发"]);
  expect(result.current.canSend).toBe(true);
  expect(calls.start).not.toHaveBeenCalled();
  act(() => result.current.changeDraft(draft()));
  rerender({ canvasContextIDs: [sid] });
  expect(result.current.canvasDraft?.nodes.map((n) => n.id)).toEqual([
    rid,
    sid,
  ]);
  rerender({ canvasContextIDs: [] });
  expect(result.current.canvasDraft?.nodes.map((n) => n.id)).toEqual([rid]);
  expect(result.current.canSend).toBe(true);
  await act(() => result.current.send());
  const body = calls.start.mock.calls[0]![1];
  expect(body.manifest.canvas_references).toEqual({
    canvas_id: reviewCanvas,
    revision: "2",
    commit_seq: "7",
    node_ids: [rid],
  });
  expect(body.manifest.canvas_selection).toBeUndefined();
  expect(JSON.stringify(body.input.document)).toContain("@文本 1");
  expect(result.current.canvasDraft?.nodes).toHaveLength(0);
});
it("releases the draft pin when the last manual mention is erased and follows the resized selection", async () => {
  const { result, rerender } = renderLiveCanvas();
  await waitFor(() => expect(result.current.model).toBeDefined());
  rerender({ canvasContextIDs: [rid] });
  const input = emptyPromptDraft();
  input.document.content = [
    {
      type: "paragraph",
      content: [
        {
          type: "canvasNode",
          attrs: {
            canvasID: reviewCanvas,
            nodeID: rid,
            title: selectedSource.title,
            version: "1",
          },
        },
      ],
    },
  ];
  act(() => result.current.changeDraft(input));
  expect(result.current.canvasDraft?.nodes).toEqual([selectedSource]);
  act(() => result.current.changeDraft(emptyPromptDraft()));
  const resized = { ...selectedSource, version: "2" };
  rerender({
    canvasContextIDs: [rid],
    canvasMentions: { ...canvasContext, nodes: [resized, otherSource] },
  });
  expect(result.current.canvasMentionError).toBeUndefined();
  expect(result.current.canvasDraft?.nodes).toEqual([resized]);
  const trigger = emptyPromptDraft();
  trigger.document.content = [
    { type: "paragraph", content: [{ type: "text", text: "@" }] },
  ];
  act(() => result.current.changeDraft(trigger));
  expect(result.current.canSend).toBe(false);
  rerender({ canvasContextIDs: [sid] });
  expect(result.current.canvasDraft?.nodes).toEqual([otherSource]);
  expect(calls.start).not.toHaveBeenCalled();
});

it("clears only temporary selections, supports per-message exclusion and blocks a deleted or superseded pinned node", async () => {
  const { result, rerender } = renderLiveCanvas();
  await waitFor(() => expect(result.current.model).toBeDefined());
  rerender({ canvasContextIDs: [rid, sid] });
  expect(result.current.canvasDraft?.nodes).toHaveLength(2);
  act(() => result.current.canvasDraft!.remove(rid));
  expect(result.current.canvasDraft?.nodes.map((n) => n.id)).toEqual([sid]);
  rerender({ canvasContextIDs: [] });
  expect(result.current.canvasDraft?.nodes).toHaveLength(0);
  rerender({ canvasContextIDs: [rid] });
  act(() => result.current.changeDraft(draft()));
  rerender({
    canvasContextIDs: [rid],
    canvasMentions: { ...canvasContext, synced: false },
  });
  expect(result.current.canSend).toBe(false);
  rerender({
    canvasContextIDs: [],
    canvasMentions: {
      ...canvasContext,
      nodes: [{ ...selectedSource, version: "2" }],
    },
  });
  expect(result.current.sendReason).toContain("变化");
  rerender({
    canvasContextIDs: [],
    canvasMentions: { ...canvasContext, nodes: [] },
  });
  expect(result.current.sendReason).toContain("删除");
  await act(() => result.current.send());
  expect(calls.start).not.toHaveBeenCalled();
  act(() => result.current.canvasDraft!.remove(rid));
  expect(result.current.canSend).toBe(true);
});
it("sends a pinned review only after the author chooses it, even after changing the live selection", async () => {
  calls.skills.mockResolvedValue([
    {
      name: "审阅画布选区",
      skill_id: "review",
      version: "1",
      resource_hash: "a".repeat(64),
      builtin_name: "canvas-selection-review",
      enabled: true,
      entries: ["canvas"],
      scope: "canvas-selection",
      delivery_kind: "text",
    },
  ]);
  const { result, rerender } = renderLiveCanvas();
  await waitFor(() => expect(result.current.model).toBeDefined());
  rerender({ canvasContextIDs: [rid] });
  act(() => result.current.canvasDraft!.choose("review"));
  act(() => result.current.changeDraft(draft()));
  rerender({ canvasContextIDs: [sid] });
  expect(result.current.canSend).toBe(true);
  await act(() => result.current.send());
  const body = calls.start.mock.calls[0]![1];
  expect(body.manifest.canvas_references).toBeUndefined();
  expect(body.manifest.canvas_selection).toEqual({
    canvas_id: reviewCanvas,
    revision: "2",
    commit_seq: "7",
    node_ids: [rid],
  });
  expect(body.manifest.builtin_skills).toEqual([
    { name: "canvas-selection-review", digest: "a".repeat(64) },
  ]);
});
it("reserves restricted review for an explicit request and can return to a normal conversation", async () => {
  const { result, rerender } = renderLiveCanvas();
  await waitFor(() => expect(result.current.model).toBeDefined());
  rerender({ canvasContextIDs: [rid] });
  expect(result.current.canvasDraft?.task).toBeUndefined();
  act(() => result.current.canvasDraft!.choose("review"));
  expect(result.current.canvasDraft?.task).toBe("review");
  act(() => result.current.changeDraft(draft()));
  expect(result.current.canSend).toBe(false);
  act(() => result.current.canvasDraft!.choose(undefined));
  expect(result.current.canSend).toBe(true);
  expect(result.current.canvasDraft?.nodes.map((n) => n.id)).toEqual([rid]);
});

it("filters the project catalog by entry, selected canvas nodes and independent workspace", async () => {
  const common = {
    skill_id: "common",
    version: "1",
    resource_hash: "digest",
    enabled: true,
  };
  const catalog = [
    { ...common, name: "普通" },
    {
      ...common,
      name: "项目",
      scope: "current-project",
      entries: ["chat", "canvas"],
    },
    {
      ...common,
      name: "短剧",
      scope: "submitted-text",
      entries: ["short-drama"],
    },
    {
      ...common,
      name: "选区",
      scope: "canvas-selection",
      entries: ["canvas"],
      delivery_kind: "text",
    },
    {
      ...common,
      name: "镜头字段",
      scope: "canvas-selection",
      entries: ["canvas"],
      delivery_kind: "shot-field",
    },
  ];
  calls.skills.mockResolvedValue(catalog);
  const initialProps: Partial<ConversationOptions> = { independent: true };
  const { result, rerender } = renderHook(
    (context: Partial<ConversationOptions>) =>
      useConversation({
        ownerKey: "owner",
        projectID: pid,
        enabled: true,
        initialDraft: draft(),
        ...context,
      }),
    { initialProps },
  );
  await waitFor(() =>
    expect(result.current.skills.map((s) => s.name)).toEqual(["普通"]),
  );
  rerender({ independent: false });
  await waitFor(() =>
    expect(result.current.skills.map((s) => s.name)).toEqual(["普通", "项目"]),
  );
  rerender({ studioContext: {} });
  await waitFor(() =>
    expect(result.current.skills.map((s) => s.name)).toEqual(["普通", "短剧"]),
  );
  rerender({
    canvasID: sid,
    canvasSelection: {
      canvas_id: sid,
      revision: "1",
      commit_seq: "1",
      node_ids: [rid],
    },
  });
  await waitFor(() =>
    expect(result.current.skills.map((s) => s.name)).toEqual(["选区"]),
  );
  rerender({
    canvasID: sid,
    canvasSelection: {
      canvas_id: sid,
      revision: "1",
      commit_seq: "1",
      node_ids: [rid],
    },
    shotField: "framing",
  });
  await waitFor(() =>
    expect(result.current.skills.map((s) => s.name)).toEqual(["镜头字段"]),
  );
});
it("sends plain text during a pending or failed skill catalog but retains pinned versions for retry", async () => {
  const pending = Promise.withResolvers<API.SkillVersion[]>();
  calls.skills.mockReturnValueOnce(pending.promise);
  const { result } = renderHook(() =>
    useConversation({
      ownerKey: "owner",
      projectID: pid,
      enabled: true,
      initialDraft: draft(),
    }),
  );
  await waitFor(() => expect(result.current.canSend).toBe(true));
  expect(result.current.skillsLoading).toBe(true);
  await act(async () => pending.reject(new Error("catalog offline")));
  expect(result.current.skillCatalogError).toBe(true);
  expect(result.current.canSend).toBe(true);
  const pin = { skill_id: "installed", version: "1", resource_hash: "hash" };
  act(() =>
    result.current.changeSettings({
      ...result.current.settings,
      skills: [pin],
    }),
  );
  expect(result.current.canSend).toBe(false);
  expect(result.current.settings.skills).toEqual([pin]);
  calls.skills.mockResolvedValue([
    { ...pin, enabled: true, name: "已安装技能" },
  ]);
  act(() => result.current.refreshSkillCatalog());
  await waitFor(() => expect(result.current.canSend).toBe(true));
  expect(result.current.skillCatalogError).toBe(false);
});

it("只在发起任务的会话中沿用手选版本，在目录撤回后阻止静默切换", async () => {
  const previous = {
    skill_id: rid,
    version: "1.0.0",
    resource_hash: "a".repeat(64),
  };
  const entry = { ...previous, name: "核对原清单", enabled: true };
  const fresh = { ...entry, version: "2.0.0", resource_hash: "b".repeat(64) };
  const settings = new Map<string, unknown>();
  calls.readSettings.mockImplementation((key: string) => settings.get(key));
  calls.saveSettings.mockImplementation((key: string, value: unknown) =>
    settings.set(key, value),
  );
  calls.skills.mockResolvedValue([entry]);
  const onAccepted = jest.fn();
  const open = (sessionID?: string) =>
    renderHook(() =>
      useConversation({
        ownerKey: "owner",
        projectID: pid,
        enabled: true,
        initialDraft: draft(),
        sessionID,
        onAccepted,
      }),
    );
  const first = open();
  await waitFor(() => expect(first.result.current.canSend).toBe(true));
  act(() =>
    first.result.current.changeSettings({
      modelKey: "planner",
      skills: [previous],
    }),
  );
  await act(() => first.result.current.send());
  expect(calls.start.mock.calls[0]![1].manifest.skills).toEqual([previous]);
  expect(onAccepted).toHaveBeenCalled();
  first.unmount();
  const empty = open();
  await waitFor(() => expect(empty.result.current.canSend).toBe(true));
  expect(empty.result.current.settings.modelKey).toBe("planner");
  expect(empty.result.current.settings.skills).toEqual([]);
  empty.unmount();
  calls.read.mockResolvedValue({
    id: sid,
    project_id: pid,
    title: "原会话",
    execution_revision: 2,
    run: { ...snapshot, input: { draft: draft() } },
  });
  const second = open(sid);
  await waitFor(() => expect(second.result.current.canSend).toBe(true));
  expect(second.result.current.settings.skills).toEqual([previous]);
  calls.skills.mockResolvedValue([
    { ...entry, publication: "withdrawn" },
    fresh,
  ]);
  act(() => second.result.current.refreshSkillCatalog());
  await waitFor(() => expect(second.result.current.skills).toEqual([fresh]));
  expect(second.result.current.settings.skills).toEqual([previous]);
  expect(second.result.current.canSend).toBe(false);
  await act(() => second.result.current.send());
  expect(calls.start).toHaveBeenCalledTimes(1);
  act(() =>
    second.result.current.changeSettings({
      ...second.result.current.settings,
      skills: [],
    }),
  );
  expect(second.result.current.canSend).toBe(true);
});

it("restores earlier turns without selecting them or submitting a new request", async () => {
  const older = "00000000-0000-4000-8000-000000000089";
  calls.read.mockResolvedValue({
    id: sid,
    project_id: pid,
    title: "连续追问",
    execution_revision: 4,
    run: snapshot,
  });
  calls.history.mockResolvedValue({
    items: [
      { root_run_id: older, accepted_revision: 1 },
      { root_run_id: rid, accepted_revision: 3 },
    ],
  });
  calls.run.mockResolvedValue({
    ...snapshot,
    root_run_id: older,
    goal: "上一轮问题",
  });
  const { result } = renderHook(() =>
    useConversation({
      ownerKey: "actor/space",
      projectID: pid,
      sessionID: sid,
      enabled: true,
    }),
  );
  await waitFor(() =>
    expect(result.current.runMap[older]?.snapshot.goal).toBe("上一轮问题"),
  );
  expect(result.current.activeRunID).toBe(rid);
  expect(result.current.summaries.map((x) => x.root_run_id)).toEqual([
    older,
    rid,
  ]);
  expect(calls.run).toHaveBeenCalledTimes(1);
  expect(calls.start).not.toHaveBeenCalled();
});

it("reloads decisions and terminal snapshots when the stream has no separate state frame", async () => {
  const active = {
    ...snapshot,
    snapshot_cursor: "1:0",
    state: { status: "running", execution_revision: 1 },
  };
  calls.read.mockResolvedValue({
    id: sid,
    project_id: pid,
    title: "需要回复",
    execution_revision: 1,
    run: active,
  });
  const { result, unmount } = renderHook(() =>
    useConversation({
      ownerKey: "actor/space",
      projectID: pid,
      sessionID: sid,
      enabled: true,
    }),
  );
  await waitFor(() => expect(calls.events).toHaveBeenCalled());
  for (const [i, event] of [
    "interaction.requested",
    "interaction.resolved",
    "approval.required",
    "approval.accepted",
    "run.completed",
  ].entries()) {
    const id = `${i + 2}:0`;
    calls.run.mockResolvedValue({
      ...active,
      snapshot_cursor: id,
      state: {
        status:
          event === "approval.required"
            ? "waiting_approval"
            : event === "run.completed"
              ? "completed"
              : "running",
        execution_revision: i + 2,
      },
      events: [{ event_type: event, payload: { interaction_id: "q" } }],
    });
    act(() =>
      calls.events.mock.calls[0]![1].adapter({
        id,
        event,
        data: { interaction_id: "q" },
      }),
    );
    await waitFor(() =>
      expect(
        result.current.runMap[rid]?.snapshot.events.at(-1)?.event_type,
      ).toEqual(event),
    );
  }
  unmount();
});
it("applies ephemeral SSE streaming events without advancing Last-Event-ID and clears streaming once committed parts arrive", async () => {
  const runningSnapshot = {
    ...snapshot,
    snapshot_cursor: "1:1",
    state: { status: "running", execution_revision: 1 },
  };
  calls.read.mockResolvedValue({
    id: sid,
    project_id: pid,
    title: "流式推理",
    execution_revision: 1,
    run: runningSnapshot,
  });
  let emit: ((event: import("@/lib/request").ServerEvent) => void) | undefined;
  calls.events.mockImplementationOnce(
    (
      _params: unknown,
      options: {
        adapter: (event: import("@/lib/request").ServerEvent) => void;
      },
    ) => {
      emit = options.adapter;
      return new Promise(() => {});
    },
  );
  calls.run.mockResolvedValue(runningSnapshot);

  const { result, unmount } = renderHook(() =>
    useConversation({
      ownerKey: "actor/space",
      projectID: pid,
      sessionID: sid,
      enabled: true,
    }),
  );
  await waitFor(() => expect(emit).toBeDefined());

  act(() => {
    emit!({
      id: `ephemeral:${rid}:1`,
      event: "assistant.reasoning.start",
      data: { root_run_id: rid, role: "producer" },
    });
    emit!({
      id: `ephemeral:${rid}:2`,
      event: "assistant.reasoning.delta",
      data: { root_run_id: rid, role: "producer", delta: "正在核对角色动机" },
    });
    emit!({
      id: `ephemeral:${rid}:3`,
      event: "tool.started",
      data: {
        root_run_id: rid,
        role: "producer",
        tool_call_id: "call-1",
        tool_name: "search_project_evidence",
      },
    });
    emit!({
      id: `ephemeral:${rid}:4`,
      event: "assistant.text.delta",
      data: {
        root_run_id: rid,
        message_id: "m1",
        content_index: 0,
        offset: 0,
        delta: "第一场建议从雨夜切入。",
      },
    });
  });

  expect(result.current.runMap[rid]?.streaming).toEqual({
    reasoningActive: false,
    messages: [{ id: "m1", blocks: ["第一场建议从雨夜切入。"] }],
    activeTools: [
      {
        id: JSON.stringify([null, null, null, "call-1"]),
        name: "search_project_evidence",
      },
    ],
    activeDelegations: [],
  });

  // Committed message batch replaces ephemeral streaming state.
  act(() => {
    emit!({
      id: "2:0",
      event: "message.completed",
      data: {
        root_run_id: rid,
        message_parts: [
          {
            run_id: rid,
            conversation_id: 1,
            sequence: "2:0",
            message_id: "m-reason",
            part_index: 0,
            kind: "reasoning",
            content: "正在核对角色动机",
          },
          {
            run_id: rid,
            conversation_id: 1,
            sequence: "2:0",
            message_id: "m-reply",
            part_index: 0,
            kind: "assistant",
            content: "第一场建议从雨夜切入。",
          },
        ],
      },
    });
  });

  expect(result.current.runMap[rid]?.streaming).toBeUndefined();
  expect(
    result.current.runMap[rid]?.messages.map((part) => [
      part.kind,
      part.content,
    ]),
  ).toEqual([
    ["reasoning", "正在核对角色动机"],
    ["assistant", "第一场建议从雨夜切入。"],
  ]);

  // First subscription used committed snapshot_cursor, never ephemeral:*
  expect(calls.events).toHaveBeenNthCalledWith(
    1,
    { pid, sid, rid },
    expect.objectContaining({ headers: { "Last-Event-ID": "1:1" } }),
  );
  unmount();
});

it("only frames a completed first snapshot on arrival from the matching home submission", async () => {
  const node = "00000000-0000-4000-8000-000000000101";
  const focus = mockFn();
  calls.read.mockResolvedValue({
    id: sid,
    project_id: pid,
    canvas_id: reviewCanvas,
    title: "海边",
    execution_revision: 2,
    run: {
      ...snapshot,
      events: [
        {
          event_type: "canvas.scene.applied",
          payload: { canvas_id: reviewCanvas, created_node_ids: [node] },
        },
      ],
    },
  });
  calls.consumeSceneHandoff.mockReturnValueOnce(true).mockReturnValue(false);
  const open = () =>
    renderHook(() =>
      useConversation({
        ownerKey: "actor/space",
        projectID: pid,
        canvasID: reviewCanvas,
        sessionID: sid,
        enabled: true,
        onCanvasSceneApplied: focus,
      }),
    );
  const first = open();
  await waitFor(() => expect(focus).toHaveBeenCalledTimes(1));
  expect(focus).toHaveBeenCalledWith(
    expect.objectContaining({
      canvasId: reviewCanvas,
      focusNodeId: node,
    }),
  );
  expect(calls.consumeSceneHandoff).toHaveBeenCalledWith(
    `actor/space/${pid}/${sid}/${rid}`,
    reviewCanvas,
  );
  first.unmount();
  const restored = open();
  await waitFor(() =>
    expect(restored.result.current.runMap[rid]?.lastCanvasScene).toBeTruthy(),
  );
  expect(focus).toHaveBeenCalledTimes(1);
});

it("notifies onCanvasSceneApplied automatically when canvas.scene.applied arrives over SSE", async () => {
  const runningSnapshot = {
    ...snapshot,
    snapshot_cursor: "1:1",
    state: { status: "running", execution_revision: 1 },
  };
  calls.read.mockResolvedValue({
    id: sid,
    project_id: pid,
    title: "画布自动同步",
    execution_revision: 1,
    run: runningSnapshot,
  });
  let emit: ((event: import("@/lib/request").ServerEvent) => void) | undefined;
  calls.events.mockImplementationOnce(
    (
      _params: unknown,
      options: {
        adapter: (event: import("@/lib/request").ServerEvent) => void;
      },
    ) => {
      emit = options.adapter;
      return new Promise(() => {});
    },
  );
  const onCanvasSceneApplied = mockFn();

  const { result, unmount } = renderHook(() =>
    useConversation({
      ownerKey: "actor/space",
      projectID: pid,
      sessionID: sid,
      enabled: true,
      onCanvasSceneApplied,
    }),
  );
  await waitFor(() => expect(emit).toBeDefined());

  act(() => {
    emit!({
      id: `ephemeral:${rid}:10`,
      event: "canvas.scene.applied",
      data: {
        root_run_id: rid,
        canvas_id: "00000000-0000-4000-8000-000000000099",
        focus_node_id: "00000000-0000-4000-8000-000000000101",
        created_node_ids: [
          "00000000-0000-4000-8000-000000000101",
          "00000000-0000-4000-8000-000000000102",
        ],
        created_count: 2,
      },
    });
  });

  await waitFor(() =>
    expect(onCanvasSceneApplied).toHaveBeenCalledWith({
      canvasId: "00000000-0000-4000-8000-000000000099",
      focusNodeId: "00000000-0000-4000-8000-000000000101",
      createdNodeIds: [
        "00000000-0000-4000-8000-000000000101",
        "00000000-0000-4000-8000-000000000102",
      ],
      createdCount: 2,
    }),
  );
  expect(result.current.runMap[rid]?.lastCanvasScene?.createdCount).toBe(2);
  unmount();
});

it("requires completed shot receipts and a deliberate production command, keeping the ordered subset across focus changes", async () => {
  const nodes = Array.from({ length: 8 }, (_, i) => ({
    id: crypto.randomUUID(),
    kind: "文本",
    title: "分镜 " + (i + 1),
    version: "1",
  }));
  const ids = [nodes[4]!.id, nodes[1]!.id];
  calls.read.mockResolvedValue({
    id: sid,
    project_id: pid,
    canvas_id: reviewCanvas,
    title: "车站",
    execution_revision: 2,
    run: {
      ...snapshot,
      events: [
        {
          event_type: "run.completed",
          payload: {
            canvas_draft: {
              canvas_id: reviewCanvas,
              status: "written",
              nodes: nodes
                .slice(0, 7)
                .map((node) => ({ node_id: node.id, kind: "shot" })),
            },
          },
        },
      ],
    },
  });
  const { result, rerender } = renderHook(
    ({ selection, revision }) =>
      useConversation({
        ownerKey: "actor/space",
        projectID: pid,
        canvasID: reviewCanvas,
        sessionID: sid,
        enabled: true,
        canvasMentions: { ...canvasContext, nodes, revision },
        canvasContextIDs: selection,
      }),
    { initialProps: { selection: [...ids, nodes[7]!.id], revision: "2" } },
  );
  await waitFor(() => expect(result.current.runMap[rid]).toBeTruthy());
  expect(result.current.canvasDraft?.canProduce).toBe(false);
  act(() => result.current.canvasDraft!.choose("produce"));
  expect(result.current.canvasDraft?.task).toBeUndefined();
  rerender({ selection: ids, revision: "2" });
  await waitFor(() =>
    expect(result.current.canvasDraft?.canProduce).toBe(true),
  );
  act(() => result.current.canvasDraft!.choose("produce"));
  act(() => result.current.changeDraft(draft()));
  rerender({ selection: [nodes[0]!.id], revision: "3" });
  expect(result.current.canSend).toBe(false);
  expect(result.current.canvasMentionError).toContain("分镜选区已变化");
  await act(() => result.current.send());
  expect(calls.start).not.toHaveBeenCalled();
  act(() => result.current.canvasDraft!.choose(undefined));
  rerender({ selection: ids, revision: "3" });
  act(() => result.current.canvasDraft!.choose("produce"));
  rerender({ selection: [nodes[0]!.id], revision: "3" });
  await waitFor(() => expect(result.current.canSend).toBe(true));
  await act(() => result.current.send());
  const body = calls.start.mock.calls[0]![1];
  expect(body.manifest.shot_production).toEqual({
    canvas_id: reviewCanvas,
    node_ids: ids,
    revision: "3",
    commit_seq: "7",
  });
  expect(body.manifest.canvas_selection).toBeUndefined();
  expect(body.manifest.canvas_references).toBeUndefined();
  expect(body.manifest.builtin_skills).toBeUndefined();
});

it("向当前项目提交商品版本及核准技能摘要，切换版本时不带入上一版草稿", async () => {
  const skill = {
    name: "商品三镜短片",
    enabled: true,
    builtin_name: "product-storyboard",
    skill_id: "product-select",
    version: "builtin",
    resource_hash: "d".repeat(64),
    entries: ["canvas"],
    scope: "current-project",
  };
  calls.skills.mockResolvedValue([skill]);
  const { result, rerender } = renderHook(
    (id: string) =>
      useConversation({
        ownerKey: "actor/space",
        projectID: pid,
        canvasID: reviewCanvas,
        requiredPackage: skill.builtin_name,
        creativeBriefID: id,
        enabled: true,
      }),
    { initialProps: sid },
  );
  await waitFor(() => expect(result.current.methodFixed).toBe(true));
  act(() => result.current.changeDraft(draft()));
  rerender(rid);
  expect(result.current.canSend).toBe(false);
  expect(calls.start).not.toHaveBeenCalled();
  await waitFor(() => expect(result.current.model?.key).toBe("planner"));
  act(() => result.current.changeDraft(draft()));
  await waitFor(() => expect(result.current.canSend).toBe(true));
  await act(() => result.current.send());
  expect(calls.start.mock.calls[0]![1].manifest).toMatchObject({
    creative_brief_id: rid,
    builtin_skills: [{ name: skill.builtin_name, digest: skill.resource_hash }],
  });
});

it("freezes creator steps at explicit confirmation and reuses only the nodes after the canvas changes", async () => {
  const digest = "b".repeat(64);
  calls.skills.mockResolvedValue([
    {
      name: "提案问题",
      enabled: true,
      flow_eligible: true,
      builtin_name: "questions",
      resource_hash: digest,
      entries: ["canvas"],
      delivery_kind: "text",
    },
  ]);
  const { result, rerender } = renderLiveCanvas();
  await waitFor(() =>
    expect(result.current.creationFlow?.methods).toHaveLength(1),
  );
  const nodes = [
    {
      id: "s1",
      skill: "questions",
      digest,
      title: "回顾",
      task: "核查",
      after: [],
    },
  ];
  act(() => {
    result.current.changeDraft(draft());
    result.current.creationFlow!.apply(nodes);
  });
  expect(result.current.canSend).toBe(true);
  rerender({ canvasMentions: { ...canvasContext, commitSeq: "8" } });
  expect(result.current.canSend).toBe(false);
  await act(() => result.current.send());
  expect(calls.start).not.toHaveBeenCalled();
  expect(result.current.sendReason).toContain("画布已变化");
  act(() => result.current.creationFlow!.apply(nodes));
  await act(() => result.current.send());
  expect(calls.start).toHaveBeenCalledTimes(1);
  const body = calls.start.mock.calls[0]![1];
  expect(body.manifest.creation_flow).toEqual({
    source: { canvas_id: reviewCanvas, revision: "2", commit_seq: "8" },
    nodes,
  });
  expect(body.manifest.workflow).toBeUndefined();
  expect(result.current.creationFlow?.flow).toBeUndefined();
});

it("sends the video range through the studio assistant on the exact builtin digest", async () => {
  const key = "video-segment-review",
    digest = "d".repeat(64);
  calls.skills.mockResolvedValue([
    {
      name: "原片分段核对",
      builtin_name: key,
      skill_id: pid,
      version: "1.0.0",
      resource_hash: digest,
      enabled: true,
      entries: ["short-drama"],
      scope: "current-project",
      delivery_kind: "text",
    },
  ]);
  calls.models.mockResolvedValue({
    items: [
      {
        ...model,
        input_roles: ["prompt", "reference_image"],
        current_version: {
          ...model.current_version,
          limits: {
            roles: { reference_image: { max_count: 3, types: ["image"] } },
          },
        },
      },
    ],
  });
  const { mediaBinding } =
    require("@/components/generation/reference-source") as typeof import("@/components/generation/reference-source");
  const input = draft();
  const video = mediaBinding(
    { id: rid, kind: "video", revision: 4 },
    "reference_video",
  );
  input.references = [video];
  input.labelState.highWater.video = 1;
  input.labelState.allocations[video.id] = { labelKind: "video", ordinal: 1 };
  const segment = {
    episode: 2,
    start_ms: 1000,
    end_ms: 2000,
    asset_id: rid,
    revision: 4,
  };
  const { result, rerender } = renderHook(
    ({ revision }) =>
      useConversation({
        ownerKey: "actor/space",
        projectID: pid,
        enabled: true,
        initialDraft: input,
        requiredPackage: key,
        studioContext: { source_segment: { ...segment, revision } },
      }),
    { initialProps: { revision: 5 } },
  );
  await waitFor(() => expect(result.current.model?.key).toBe("planner"));
  expect(result.current.canSend).toBe(false);
  rerender({ revision: 4 });
  await waitFor(() => expect(result.current.canSend).toBe(true));
  await act(() => result.current.send());
  expect(calls.start.mock.calls[0]![1].manifest).toMatchObject({
    studio_context: { source_segment: segment },
    builtin_skills: [{ name: key, digest }],
  });
});

it("按目录识别固定三镜和自选镜数，选段或数量不完整时停止发送", async () => {
  const excerpt = {
    version_id: rid,
    lineage_id: sid,
    source_id: pid,
    start: 0,
    end: 22,
  };
  const method = {
    builtin_name: "drama-shot-list",
    name: "自选镜数",
    enabled: true,
    skill_id: pid,
    version: "1.0.0",
    resource_hash: "f".repeat(64),
    entries: ["short-drama"],
    scope: "current-project",
    delivery_kind: "canvas-cards",
    delivery_kinds: ["shot"],
    delivery_shape: "shot-list",
    required_input: "script_excerpt",
  };
  const fixed = {
    ...method,
    skill_id: rid,
    builtin_name: "scene-3",
    delivery_count: 3,
    delivery_shape: undefined,
    required_input: undefined,
    resource_hash: "e".repeat(64),
  };
  calls.skills.mockResolvedValue([method, fixed]);
  const request = {
    entry: "short-drama",
    delivery_kind: "canvas-cards",
    delivery_kind_includes: "shot",
    delivery_count: 3,
  };
  const { matchesRequiredSkill } =
    require("@/components/conversations/use-conversation") as typeof import("@/components/conversations/use-conversation");
  expect(matchesRequiredSkill(method, request)).toBe(false);
  expect(matchesRequiredSkill(fixed, request)).toBe(true);
  const { result, rerender } = renderHook(
    ({ count, selected }) =>
      useConversation({
        ownerKey: "actor/space",
        projectID: pid,
        canvasID: reviewCanvas,
        enabled: true,
        studioContext: {},
        scriptExcerpt: selected ? excerpt : undefined,
        requiredPackage: method.builtin_name,
        cardCount: count,
        initialDraft: draft(),
      }),
    { initialProps: { count: 4, selected: false } },
  );
  await waitFor(() => expect(result.current.model?.key).toBe("planner"));
  expect(result.current.canSend).toBe(false);
  for (const count of [0, 101, 1.5]) {
    rerender({ count, selected: true });
    expect(result.current.canSend).toBe(false);
  }
  rerender({ count: 4, selected: true });
  await waitFor(() => expect(result.current.canSend).toBe(true));
  await act(() => result.current.send());
  expect(calls.start.mock.calls[0]![1].manifest).toMatchObject({
    script_excerpt: excerpt,
    card_count: 4,
    builtin_skills: [
      { name: method.builtin_name, digest: method.resource_hash },
    ],
  });
});

it("电商项目可先读取模型，但没有商品版本时不能发送或重试", async () => {
  const { result } = renderHook(() =>
    useConversation({
      ownerKey: "actor/space",
      projectID: pid,
      canvasID: reviewCanvas,
      requiredPackage: "product-script",
      studioContext: {},
      enabled: true,
    }),
  );
  await waitFor(() => expect(result.current.model?.key).toBe("planner"));
  act(() => result.current.changeDraft(draft()));
  expect(result.current.canSend).toBe(false);
  expect(result.current.canStartSubmission).toBe(false);
  expect(result.current.sendReason).toContain("商品版本");
  await act(() => result.current.send());
  expect(calls.start).not.toHaveBeenCalled();
});

it("保留服务端的混合分页顺序，最新媒体页不会把更早的已完成回合重复到末尾", async () => {
  const direct = {
    id: "00000000-0000-4000-8000-000000000044",
    kind: "image",
    created_at: "2026-12-26T10:01:00Z",
  };
  const earlier = {
    id: rid,
    kind: "agent",
    created_at: "2026-12-26T10:00:00Z",
  };
  calls.read.mockResolvedValue({
    id: sid,
    project_id: pid,
    execution_revision: 2,
    title: "风车",
    run: snapshot,
  });
  calls.history
    .mockResolvedValueOnce({
      items: [],
      timeline: [direct],
      next_cursor: direct.id,
    })
    .mockResolvedValueOnce({
      items: [
        {
          root_run_id: rid,
          session_id: sid,
          status: "completed",
          accepted_revision: 1,
          created_at: earlier.created_at,
        },
      ],
      timeline: [earlier],
    });
  const { result } = renderHook(() =>
    useConversation({
      ownerKey: "actor/space",
      projectID: pid,
      sessionID: sid,
      enabled: true,
      includeOperations: true,
    }),
  );
  await waitFor(() => expect(result.current.timeline).toEqual([direct]));
  expect(result.current.summaries).toHaveLength(0);
  expect(result.current.hasOlderRuns).toBe(true);
  expect(result.current.runMap[rid]?.snapshot.state.status).toBe("completed");
  await act(() => result.current.loadOlderRuns());
  expect(calls.history).toHaveBeenLastCalledWith(
    { pid, sid, cursor: direct.id, include_operations: true },
    expect.any(Object),
  );
  expect(result.current.timeline).toEqual([earlier, direct]);
  expect(result.current.summaries.map((row) => row.root_run_id)).toEqual([rid]);
  expect(result.current.hasOlderRuns).toBe(false);
});

it("历史分镜按已验证的原文版本提交组号、行号，不把镜头内容写入草稿", async () => {
  stubGlobal("crypto", webcrypto);
  try {
    const source =
      "| 镜号 | 时长 | 画面 |\n|---|---|---|\n|01|2s|天亮|\n|02|3s|灯塔|";
    const target = { source, board: 1, position: 2, round: "第 1 轮" };
    const response = {
      run_id: rid,
      message_id: "shot",
      kind: "assistant",
      content: source,
    };
    calls.read.mockResolvedValue({
      id: sid,
      project_id: pid,
      execution_revision: 2,
      title: "会话",
      run: snapshot,
    });
    calls.message
      .mockResolvedValueOnce({
        ...response,
        content: source.replace("灯塔", "礁石"),
      })
      .mockResolvedValue(response);
    const { result } = renderHook(() =>
      useConversation({
        ownerKey: "actor/space",
        projectID: pid,
        sessionID: sid,
        enabled: true,
      }),
    );
    await waitFor(() => expect(result.current.runs).toHaveLength(1));
    act(() => result.current.changeDraft(draft()));
    await act(() => result.current.quoteMessage(rid, "shot", target));
    expect(result.current.error).toContain("重新选择");
    expect(result.current.quote).toBeNull();
    await act(() => result.current.quoteMessage(rid, "shot", target));
    expect(result.current.quote?.round).toBe("第 1 轮");
    expect(result.current.draft).toEqual(draft());
    expect(calls.start).not.toHaveBeenCalled();
    calls.start.mockRejectedValueOnce(
      new RequestError("conversation_reference_unavailable", 422),
    );
    await act(() => result.current.send());
    const body = calls.start.mock.calls[0]![1];
    expect(body.quoted_from).toEqual({
      run_id: rid,
      message_id: "shot",
      shot: {
        board: 1,
        position: 2,
        version: createHash("sha256").update(source).digest("hex"),
      },
    });
    expect(body.input.document).toEqual(draft().document);
    expect(result.current.error).toMatch(/原分镜.*重新选择.*草稿已保留/);
    expect(result.current.draft).toEqual(draft());
    expect(result.current.quote?.ref).toEqual(body.quoted_from);
    await act(() => result.current.quoteMessage(rid, "shot", target));
    expect(result.current.error).toBeFalsy();
  } finally {
    restoreGlobals();
  }
});

it("只有最新授权的回复可以进入引用，移除或请求错配后拒绝迟到回填", async () => {
  const response = (id: string) => ({
    run_id: rid,
    message_id: id,
    kind: "assistant",
    content: "回复 " + id,
  });
  const first = Promise.withResolvers<unknown>(),
    late = Promise.withResolvers<unknown>();
  calls.read.mockResolvedValue({
    id: sid,
    project_id: pid,
    execution_revision: 2,
    title: "会话",
    run: snapshot,
  });
  calls.message
    .mockReturnValueOnce(first.promise)
    .mockResolvedValueOnce(response("second"))
    .mockReturnValueOnce(late.promise)
    .mockResolvedValueOnce(response("wrong"));
  const { result } = renderHook(() =>
    useConversation({
      ownerKey: "actor/space",
      projectID: pid,
      sessionID: sid,
      enabled: true,
    }),
  );
  await waitFor(() => expect(result.current.runs).toHaveLength(1));
  let old: Promise<void> | undefined;
  act(() => {
    old = result.current.quoteMessage(rid, "first");
  });
  expect(result.current.quotePending).toBe(true);
  await act(() => result.current.quoteMessage(rid, "second"));
  await act(async () => {
    first.resolve(response("first"));
    await old;
  });
  expect(result.current.quote?.text).toBe("回复 second");
  expect(result.current.canSend).toBe(false);
  let pending: Promise<void> | undefined;
  act(() => {
    pending = result.current.quoteMessage(rid, "late");
  });
  act(() => result.current.clearQuote());
  await act(async () => {
    late.resolve(response("late"));
    await pending;
  });
  expect(result.current.quote).toBeNull();
  await act(() => result.current.quoteMessage(rid, "mismatch"));
  expect(result.current.quote).toBeNull();
  expect(result.current.error).toContain("无法引用");
});

it("从只有直接作品的会话发起首个 Agent 回合，保留会话和顺序且不自动引用媒体", async () => {
  const direct = {
    id: "00000000-0000-4000-8000-000000000044",
    kind: "image",
    created_at: "2026-12-26T10:01:00Z",
  };
  calls.read.mockResolvedValue({
    id: sid,
    project_id: pid,
    execution_revision: 0,
    title: "海边香水",
  });
  calls.history.mockResolvedValue({ items: [], timeline: [direct] });
  const { result } = renderHook(() =>
    useConversation({
      ownerKey: "actor/space",
      projectID: pid,
      sessionID: sid,
      independent: true,
      enabled: true,
      includeOperations: true,
      initialDraft: draft(),
    }),
  );
  await waitFor(() => expect(result.current.canSend).toBe(true));
  await act(async () => {
    await Promise.all([result.current.send(), result.current.send()]);
  });
  expect(calls.create).not.toHaveBeenCalled();
  expect(calls.start).toHaveBeenCalledTimes(1);
  expect(calls.start.mock.calls[0]![0]).toEqual({ pid, sid });
  const body = calls.start.mock.calls[0]![1];
  expect(body.expected_execution_revision).toBe(0);
  expect(body.input.media_pins ?? []).toEqual([]);
  expect(JSON.stringify(body)).not.toContain(direct.id);
  expect(result.current.timeline).toEqual([direct]);
  expect(result.current.summaries.map((r) => r.root_run_id)).toEqual([rid]);
});

it("首次只读会话遇到传输中断只补读失败的请求，不重发业务动作", async () => {
  calls.read
    .mockRejectedValueOnce(new RequestError("request_unconfirmed", 0))
    .mockResolvedValue({
      id: sid,
      project_id: pid,
      title: "审稿历史",
      execution_revision: 2,
    });
  const { result } = renderHook(() =>
    useConversation({
      ownerKey: "actor/space",
      projectID: pid,
      sessionID: sid,
      enabled: true,
      initialDraft: draft(),
    }),
  );
  await waitFor(() => expect(result.current.historyLoading).toBe(false));
  expect(result.current.session?.title).toBe("审稿历史");
  expect(calls.read).toHaveBeenCalledTimes(2);
  expect(calls.history).toHaveBeenCalledTimes(1);
  expect(calls.current).toHaveBeenCalledTimes(1);
  expect(calls.start).not.toHaveBeenCalled();
});
it("切换项目后不再补读原会话", async () => {
  calls.read.mockRejectedValue(new RequestError("request_unconfirmed", 0));
  const { unmount } = renderHook(() =>
    useConversation({
      ownerKey: "actor/space",
      projectID: pid,
      sessionID: sid,
      enabled: true,
    }),
  );
  await waitFor(() => expect(calls.read).toHaveBeenCalledTimes(1));
  unmount();
  await new Promise((resolve) => setTimeout(resolve, 380));
  expect(calls.read).toHaveBeenCalledTimes(1);
  expect(calls.start).not.toHaveBeenCalled();
});
