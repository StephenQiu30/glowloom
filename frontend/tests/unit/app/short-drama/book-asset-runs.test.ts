import { expect, it, jest, beforeEach } from "@jest/globals";
import { waitFor } from "@testing-library/react";
import { webcrypto } from "node:crypto";
import { RequestError } from "@/lib/request";
jest.doMock("@/api/agent", () => ({
  createAgentSession: jest.fn(),
  createAgentRun: jest.fn(),
  adoptAgentAssetDraft: jest.fn(),
  getAgentRun: jest.fn(),
  getAgentEpisodeProduction: jest.fn(),
  previewAgentAssetDraftBatch: jest.fn(),
  getAgentSubmission: jest.fn(),
  listAgentSessions: jest.fn(),
}));
jest.doMock("@/api/script", () => ({
  listScriptSources: async () => ({
    version_id: id(2),
    items: [{ id: id(6), source_lineage_id: id(4), char_count: 5 }],
  }),
}));
jest.doMock("@/app/short-drama/script-analysis", () => ({
  readBook: async () => Array.from("## 01"),
}));
const { analyzeBook, inspectBookTasks } =
  require("@/app/short-drama/book-assets") as typeof import("@/app/short-drama/book-assets");
const {
  createAgentRun,
  adoptAgentAssetDraft,
  createAgentSession,
  getAgentRun,
  getAgentEpisodeProduction,
  previewAgentAssetDraftBatch,
  getAgentSubmission,
  listAgentSessions,
} = require("@/api/agent") as typeof import("@/api/agent");
const {
  resolveBookSession,
  bookScope,
  bookRequestKeys,
  isBookSession,
  existingBookRun,
  readAcceptedRun,
  bookSessions,
  requestKey,
} =
  require("@/app/short-drama/book-asset-runs") as typeof import("@/app/short-drama/book-asset-runs");
const id = (n: number) =>
  "10000000-0000-4000-8000-" + String(n).padStart(12, "0");
const signal = new AbortController().signal;
const input = { owner: "reader", pid: id(1), version: id(2), signal };
const scope = "book-assets/reader/" + id(1) + "/" + id(2) + "/" + id(3);
const sid = id(8);
const submission = (n: number) => ({
  root_run_id: id(n),
  session_id: sid,
  submission_id: id(100 + n),
  status: "accepted",
  execution_revision: n,
});
const snapshot = (
  n: number,
  status: string,
  code = "domain_contract_mismatch",
) =>
  ({
    ...submission(n),
    goal: "",
    manifest: {},
    messages_page: { items: [], through: "0:0" },
    events: [],
    execution_available: true,
    snapshot_cursor: "0:0",
    state: { status, execution_revision: n, failure: { code } },
  }) satisfies API.RunSnapshot;
beforeEach(() => {
  jest.resetAllMocks();
  Object.defineProperty(globalThis, "crypto", {
    configurable: true,
    value: webcrypto,
  });
});
it("只读恢复通过原请求键检索本项目同版本会话，支持分页和改名", async () => {
  expect(bookScope(input, id(3))).toBe(scope);
  const request_id = await requestKey(scope);
  const row = {
    request_id,
    project_id: id(1),
    title: "已改名",
    id: sid,
    canvas_id: id(5),
  } as API.ProjectSession;
  jest
    .mocked(listAgentSessions)
    .mockResolvedValueOnce({
      items: [{ ...row, request_id: id(9) }],
      next_cursor: id(6),
    })
    .mockResolvedValueOnce({ items: [row] });
  const sessions = await bookSessions(input, [id(3), id(4)]);
  expect([...sessions.keys()]).toEqual([id(3)]);
  expect(sessions.get(id(3))?.id).toBe(sid);
  expect(getAgentSubmission).not.toHaveBeenCalled();
});
it("跨越已失败的旧尝试恢复最新成功回执，不生成新请求", async () => {
  for (const n of [11, 12, 13]) {
    jest.mocked(getAgentSubmission).mockResolvedValueOnce(submission(n));
    jest
      .mocked(getAgentRun)
      .mockResolvedValueOnce(snapshot(n, n === 13 ? "completed" : "failed"));
  }
  const found = await existingBookRun(input, id(3), sid);
  expect(found.snapshot?.root_run_id).toBe(id(13));
  expect(found.nextRequest).toBeUndefined();
  expect(
    jest.mocked(getAgentSubmission).mock.calls.map(([p]) => p.requestId),
  ).toEqual(
    await Promise.all(
      ["", id(11), id(12)].map((prev) => requestKey(scope + "/run/" + prev)),
    ),
  );
});
it("仅已知失败且下一次受理不存在才允许显式重试，未知结果和网络错误不放行", async () => {
  jest
    .mocked(getAgentSubmission)
    .mockResolvedValueOnce(submission(11))
    .mockRejectedValueOnce(new RequestError("not_found", 404));
  jest.mocked(getAgentRun).mockResolvedValueOnce(snapshot(11, "failed"));
  expect((await existingBookRun(input, id(3), sid)).nextRequest).toBe(
    await requestKey(scope + "/run/" + id(11)),
  );
  jest.mocked(getAgentSubmission).mockResolvedValueOnce(submission(12));
  jest
    .mocked(getAgentRun)
    .mockResolvedValueOnce(snapshot(12, "failed", "execution_outcome_unknown"));
  expect(
    (await existingBookRun(input, id(3), sid)).nextRequest,
  ).toBeUndefined();
  jest
    .mocked(getAgentSubmission)
    .mockRejectedValue(new RequestError("offline", 503));
  await expect(existingBookRun(input, id(3), sid)).rejects.toMatchObject({
    status: 503,
  });
});
it("拒绝循环、跨会话与串单的回执", async () => {
  jest.mocked(getAgentSubmission).mockResolvedValue(submission(11));
  jest.mocked(getAgentRun).mockResolvedValue(snapshot(11, "failed"));
  await expect(existingBookRun(input, id(3), sid)).rejects.toMatchObject({
    code: "invalid_receipt",
  });
  await expect(existingBookRun(input, id(3), id(7))).rejects.toMatchObject({
    code: "invalid_receipt",
  });
  jest.mocked(getAgentRun).mockResolvedValue(snapshot(12, "completed"));
  await expect(existingBookRun(input, id(3), sid)).rejects.toMatchObject({
    code: "invalid_receipt",
  });
});

it("同版续办直接读取原会话，错集、错画布和中途换项目不能发起写请求", async () => {
  const part = { eid: id(3), no: 1 };
  const current = {
    id: sid,
    project_id: input.pid,
    canvas_id: id(7),
    request_id: await requestKey(scope),
    execution_revision: 4,
  } as API.ProjectSession;
  await expect(
    resolveBookSession(input, part, id(7), current),
  ).resolves.toEqual({ id: sid, canvas_id: id(7), execution_revision: 4 });
  for (const other of [
    { canvas_id: id(8) },
    { project_id: id(8) },
    { request_id: id(8) },
  ]) {
    await expect(
      resolveBookSession(input, part, id(7), { ...current, ...other }),
    ).rejects.toMatchObject({ code: "invalid_receipt" });
  }
  expect(createAgentSession).not.toHaveBeenCalled();
  jest
    .mocked(createAgentSession)
    .mockRejectedValue(new RequestError("network_error", 0));
  await expect(resolveBookSession(input, part, id(7))).rejects.toMatchObject({
    code: "network_error",
  });
  expect(createAgentSession).toHaveBeenCalledTimes(1);
});

it("读取既有受理记录短暂超时只重读一次，沿用原请求键和运行", async () => {
  jest
    .mocked(getAgentSubmission)
    .mockRejectedValueOnce(new RequestError("request_unconfirmed", 0))
    .mockResolvedValueOnce(submission(13));
  jest.mocked(getAgentRun).mockResolvedValueOnce(snapshot(13, "completed"));
  const result = existingBookRun(input, id(3), sid);
  const checked = expect(result).resolves.toMatchObject({
    snapshot: { root_run_id: id(13) },
  });
  await checked;
  const calls = jest.mocked(getAgentSubmission).mock.calls;
  expect(calls).toHaveLength(2);
  expect(calls[1]).toEqual(calls[0]);
  expect(createAgentSession).not.toHaveBeenCalled();
});

it.each(["missing-session", "missing-run", "changed", "failed"])(
  "补关联遇到 %s 必须停止且不产生新会话、派发或写入",
  async (mode) => {
    const row = {
      id: sid,
      project_id: input.pid,
      canvas_id: id(7),
      request_id: await requestKey(scope),
      execution_revision: 3,
    } as API.ProjectSession;
    jest
      .mocked(listAgentSessions)
      .mockResolvedValue({ items: mode === "missing-session" ? [] : [row] });
    if (mode !== "missing-run") {
      const n = mode === "changed" ? 12 : 11;
      jest.mocked(getAgentSubmission).mockResolvedValueOnce(submission(n));
      jest
        .mocked(getAgentRun)
        .mockResolvedValueOnce(
          snapshot(n, mode === "failed" ? "failed" : "completed"),
        );
    }
    jest
      .mocked(getAgentSubmission)
      .mockRejectedValue(new RequestError("not_found", 404));
    const report = jest.fn();
    await analyzeBook(
      {
        ...input,
        canvas: id(7),
        archiveRuns: new Map([[1, id(11)]]),
        model: "",
        digest: "a".repeat(64),
        episodes: [
          {
            id: id(3),
            project_id: input.pid,
            script_version_id: id(2),
            split_set_id: id(9),
            seq_no: 1,
            span_start: 0,
            span_end: 5,
          },
        ],
      },
      [],
      report,
      new Set([id(11)]),
    );
    expect(report).toHaveBeenCalledWith([
      expect.objectContaining({ no: 1, linked: 0, error: expect.any(String) }),
    ]);
    expect(getAgentSubmission).toHaveBeenCalledTimes(
      mode === "missing-session" ? 0 : mode === "failed" ? 2 : 1,
    );
    expect(createAgentSession).not.toHaveBeenCalled();
    expect(createAgentRun).not.toHaveBeenCalled();
    expect(adoptAgentAssetDraft).not.toHaveBeenCalled();
  },
);

it("只归组当前版本的原始任务会话，重命名、置顶和同名手工会话仍在主列表", async () => {
  const keys = await bookRequestKeys(input, [id(3)]);
  const row = {
    request_id: await requestKey(scope),
    title: "全剧资产 · 第1集",
  };
  const episodes = [{ id: id(3), seq_no: 1 }];
  expect(isBookSession(row, keys, episodes)).toBe(true);
  expect(isBookSession({ ...row, pinned: true }, keys, episodes)).toBe(false);
  expect(isBookSession({ ...row, title: "分集审稿" }, keys, episodes)).toBe(
    false,
  );
  expect(isBookSession({ ...row, request_id: id(9) }, keys, episodes)).toBe(
    false,
  );
  expect(
    isBookSession(
      row,
      await bookRequestKeys({ ...input, version: id(6) }, [id(3)]),
      episodes,
    ),
  ).toBe(false);
});

it("已受理任务的状态跨过短暂服务重启，停止后清理补读且不重派", async () => {
  jest.useFakeTimers();
  try {
    const controller = new AbortController();
    const read = jest.mocked(getAgentRun);
    read
      .mockRejectedValueOnce(new RequestError("bad_gateway", 502))
      .mockRejectedValueOnce(new RequestError("network_error", 0))
      .mockResolvedValueOnce(snapshot(13, "completed"));
    const params = { pid: input.pid, sid, rid: id(13) };
    const done = readAcceptedRun(params, controller.signal);
    await jest.runAllTimersAsync();
    expect((await done).state.status).toBe("completed");
    expect(read).toHaveBeenCalledTimes(3);
    expect(read.mock.calls[2]).toEqual(read.mock.calls[0]);
    read.mockRejectedValue(new RequestError("bad_gateway", 502));
    const abort = expect(
      readAcceptedRun(params, controller.signal),
    ).rejects.toMatchObject({ name: "AbortError" });
    await jest.advanceTimersByTimeAsync(1);
    controller.abort();
    await abort;
    expect(jest.getTimerCount()).toBe(0);
    expect(read).toHaveBeenCalledTimes(4);
    expect(createAgentRun).not.toHaveBeenCalled();
    expect(createAgentSession).not.toHaveBeenCalled();
    expect(adoptAgentAssetDraft).not.toHaveBeenCalled();
  } finally {
    jest.useRealTimers();
  }
});

it.each([
  "missing",
  "replacement",
  "same",
  "provider_pre_send_failed",
  "insufficient_funds",
])(
  "只重试时 %s 必须仅匹配失败集与原运行，不能为新集创建会话",
  async (variant) => {
    const target = id(3);
    const existing = {
      id: sid,
      project_id: input.pid,
      canvas_id: id(7),
      request_id: await requestKey(scope),
      execution_revision: 2,
    } as API.ProjectSession;
    jest
      .mocked(listAgentSessions)
      .mockResolvedValue({ items: variant === "missing" ? [] : [existing] });
    const prior = variant === "replacement" ? 12 : 11;
    jest
      .mocked(getAgentSubmission)
      .mockResolvedValueOnce(submission(prior))
      .mockRejectedValue(new RequestError("not_found", 404));
    jest
      .mocked(getAgentRun)
      .mockResolvedValueOnce(
        snapshot(
          prior,
          "failed",
          variant === "same" ? "domain_contract_mismatch" : variant,
        ),
      )
      .mockResolvedValue(snapshot(21, "failed"));
    jest
      .mocked(createAgentRun)
      .mockResolvedValue(submission(21) as API.AcceptedRun);
    const report = jest.fn();
    await analyzeBook(
      {
        ...input,
        canvas: id(7),
        retryRuns: new Map([[2, id(11)]]),
        model: "planner",
        digest: "a".repeat(64),
        episodes: [id(30), target, id(31)].map((eid, i) => ({
          id: eid,
          project_id: input.pid,
          script_version_id: id(2),
          split_set_id: id(9),
          seq_no: i + 1,
          span_start: [0, 1, 4][i],
          span_end: [1, 4, 5][i],
        })),
      },
      [],
      report,
      new Set([id(11)]),
    );
    expect(createAgentSession).not.toHaveBeenCalled();
    const retry = !["missing", "replacement"].includes(variant);
    expect(createAgentRun).toHaveBeenCalledTimes(retry ? 1 : 0);
    if (retry) {
      const payload = jest.mocked(createAgentRun).mock.calls[0]![1];
      expect(payload.manifest?.model_key).toBe("planner");
      const text = JSON.stringify(payload.input);
      expect(text.includes("上一次交付未通过校验")).toBe(variant === "same");
      expect(text).not.toMatch(
        /切换解析模型|可用积分不足|provider_pre_send_failed/,
      );
    }
    expect(report).toHaveBeenLastCalledWith([
      expect.objectContaining({ no: 2, error: expect.any(String) }),
    ]);
    expect(adoptAgentAssetDraft).not.toHaveBeenCalled();
  },
);

async function inspection(count: number) {
  const canvas = id(7);
  const episodes = Array.from({ length: count }, (_, i) => ({
    id: id(30 + i),
    project_id: input.pid,
    script_version_id: input.version,
    split_set_id: id(9),
    seq_no: i + 1,
    span_start: i,
    span_end: i === count - 1 ? 5 : i + 1,
  }));
  const items = await Promise.all(
    episodes.map(
      async (e, i) =>
        ({
          project_id: input.pid,
          id: i === 0 ? sid : id(50 + i),
          canvas_id: canvas,
          request_id: await requestKey(bookScope(input, e.id)),
        }) as API.ProjectSession,
    ),
  );
  jest.mocked(listAgentSessions).mockResolvedValue({ items });
  return { ...input, canvas, episodes };
}

it("已有任务只读核对不被慢集阻塞，按实际完成数更新，最终仍按集号排序", async () => {
  const project = await inspection(5);
  const slow = Promise.withResolvers<void>();
  const missing = new RequestError("not_found", 404);
  jest
    .mocked(getAgentSubmission)
    .mockImplementation(async ({ sid: current }) => {
      if (current === sid) await slow.promise;
      throw missing;
    });
  const report = jest.fn();
  const result = inspectBookTasks(project, report);
  try {
    await waitFor(() => expect(report).toHaveBeenCalledWith(4, 5));
  } finally {
    slow.resolve();
  }
  expect((await result).map((r) => r.no)).toEqual([1, 2, 3, 4, 5]);
  expect(report.mock.calls.map(([done]) => done)).toEqual([0, 1, 2, 3, 4, 5]);
  expect(getAgentSubmission).toHaveBeenCalledTimes(5);
  expect(createAgentRun).not.toHaveBeenCalled();
});

it("已验明回执才并行查预览和分集引用，预览失败保留引用且不授权重跑", async () => {
  const project = await inspection(1);
  const eid = project.episodes[0]!.id;
  const saved = snapshot(11, "completed") as API.RunSnapshot;
  saved.events = [
    {
      event_type: "run.completed",
      payload: {
        script_assets: {
          status: "staged",
          episode_id: eid,
          canvas_id: project.canvas,
          source: {
            version_id: input.version,
            source_id: id(6),
            lineage_id: id(4),
            start: 0,
            end: 5,
          },
          candidates: [
            {
              candidate_id: id(13),
              title: "Luna",
              kind: "character",
              position: 0,
            },
          ],
        },
      },
    } as API.RunSnapshot["events"][number],
  ];
  jest.mocked(getAgentSubmission).mockResolvedValue(submission(11));
  jest.mocked(getAgentRun).mockResolvedValue(saved);
  const preview = Promise.withResolvers<API.AssetDraft[]>();
  jest.mocked(previewAgentAssetDraftBatch).mockReturnValue(preview.promise);
  jest.mocked(getAgentEpisodeProduction).mockResolvedValue({
    episode_id: eid,
    canvas_id: project.canvas,
    continuity: "current",
    definitions: [{ kind: "character", entry_id: id(12), version_id: id(17) }],
  });
  const result = inspectBookTasks(project, jest.fn());
  try {
    await waitFor(() =>
      expect(getAgentEpisodeProduction).toHaveBeenCalledTimes(1),
    );
    expect(previewAgentAssetDraftBatch).toHaveBeenCalledTimes(1);
  } finally {
    preview.reject(new RequestError("invalid_receipt"));
  }
  const [row] = await result;
  expect(row).toMatchObject({
    no: 1,
    sid,
    cards: 1,
    currentReferences: 1,
    rid: id(11),
  });
  expect(row?.review).toBeUndefined();
  expect(row?.retryRun).toBeUndefined();
  expect(adoptAgentAssetDraft).not.toHaveBeenCalled();
  expect(createAgentRun).not.toHaveBeenCalled();
});

it("切换项目后停止领取余集，也不把旧请求的迟到回执报给新项目", async () => {
  const project = await inspection(5);
  const cancel = new AbortController();
  const reads = Promise.withResolvers<void>();
  jest.mocked(getAgentSubmission).mockImplementation(async () => {
    await reads.promise;
    throw new RequestError("not_found", 404);
  });
  const progress = jest.fn();
  const result = inspectBookTasks(
    { ...project, signal: cancel.signal },
    progress,
  );
  try {
    await waitFor(() => expect(getAgentSubmission).toHaveBeenCalledTimes(3));
    cancel.abort();
  } finally {
    reads.resolve();
  }
  await expect(result).rejects.toMatchObject({ name: "AbortError" });
  expect(getAgentSubmission).toHaveBeenCalledTimes(3);
  expect(progress.mock.calls).toEqual([[0, 5]]);
  expect(createAgentRun).not.toHaveBeenCalled();
});
