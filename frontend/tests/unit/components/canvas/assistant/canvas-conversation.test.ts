import { describe, expect, it, jest } from "@jest/globals";

import { mockFn, mockedFunction } from "../../../../test-mocks";

jest.doMock("@/api/agent", () => ({ listAgentSessions: mockFn() }));

const { listAgentSessions } =
  require("@/api/agent") as typeof import("@/api/agent");
const { canvasConversationPages, findCanvasConversation } =
  require("@/components/canvas/assistant/canvas-conversation") as typeof import("@/components/canvas/assistant/canvas-conversation");

const owner = {
  projectID: "project",
  scopeID: "scope",
  actorID: "actor",
  canvasID: "canvas",
};
const session = {
  id: "session",
  actor_id: owner.actorID,
  scope_id: owner.scopeID,
  project_id: owner.projectID,
  canvas_id: owner.canvasID,
  org_id: "org",
  execution_revision: 1,
  title: "故事板对话",
};

describe("findCanvasConversation", () => {
  it("恢复此人、空间、项目和画布共同匹配的会话", async () => {
    const signal = new AbortController().signal;
    mockedFunction(listAgentSessions)
      .mockResolvedValueOnce({
        items: [
          { ...session, id: "other-person", actor_id: "other" },
          { ...session, id: "other-scope", scope_id: "other" },
          { ...session, id: "other-project", project_id: "other" },
          { ...session, id: "other-canvas", canvas_id: "other" },
          { ...session, id: "unbound", canvas_id: undefined },
        ],
        next_cursor: "next",
      })
      .mockResolvedValueOnce({ items: [session] });

    await expect(findCanvasConversation(owner, signal)).resolves.toBe(
      "session",
    );
    expect(listAgentSessions).toHaveBeenLastCalledWith(
      { pid: "project", limit: 50, cursor: "next" },
      { signal },
    );
  });
});

it("会话列表可继续读取后续页，并只展示一次属于当前画布的会话", async () => {
  const controller = new AbortController();
  mockedFunction(listAgentSessions)
    .mockResolvedValueOnce({ items: [session], next_cursor: "next" })
    .mockResolvedValueOnce({
      items: [
        session,
        { ...session, id: "private", actor_id: "another-actor" },
        { ...session, id: "next-session" },
      ],
      next_cursor: "last",
    });
  const pages = canvasConversationPages(owner, controller.signal);
  expect((await pages.next()).value).toEqual([session]);
  expect((await pages.next()).value).toEqual([
    { ...session, id: "next-session" },
  ]);
  controller.abort();
  expect((await pages.next()).done).toBe(true);
});

it("自动恢复在筛过权限的列表中跳过任务会话，翻页找到真正的对话", async () => {
  const signal = new AbortController().signal;
  const job = { ...session, id: "task" };
  mockedFunction(listAgentSessions)
    .mockResolvedValueOnce({ items: [job], next_cursor: "next" })
    .mockResolvedValueOnce({ items: [session] });
  const accept = (row: API.ProjectSession) => row.id !== "task";
  await expect(findCanvasConversation(owner, signal, accept)).resolves.toBe(
    "session",
  );
  mockedFunction(listAgentSessions).mockResolvedValueOnce({ items: [job] });
  await expect(
    findCanvasConversation(owner, signal, accept),
  ).resolves.toBeNull();
});
