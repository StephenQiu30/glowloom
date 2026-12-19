import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import type { ConversationOptions } from "@/components/conversations/use-conversation";

import { afterEach, beforeEach, expect, it, jest } from "@jest/globals";

import { resetTestMocks, mockFn } from "../../../test-mocks";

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
    readSettings: () => undefined,
    saveSettings: () => {},
    changed: () => {},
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

it("retries the model catalog independently of history and skills", async () => {
  calls.models.mockRejectedValueOnce(
    new RequestError("dependency_unavailable", 503),
  );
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
  expect(calls.models).toHaveBeenCalledTimes(2);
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
  expect(result.current.error).toContain("个人空间");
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
it("blocks new input when an existing session cannot be read", async () => {
  calls.read.mockRejectedValue(new RequestError("agent_unavailable", 503));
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
  expect(result.current.canSend).toBe(false);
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
      data: { root_run_id: rid, delta: "第一场建议从雨夜切入。" },
    });
  });

  expect(result.current.runMap[rid]?.streaming).toEqual({
    reasoning: "正在核对角色动机",
    reasoningActive: true,
    text: "第一场建议从雨夜切入。",
    activeTools: [{ id: "call-1", name: "search_project_evidence" }],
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
