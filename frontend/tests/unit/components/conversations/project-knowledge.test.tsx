import { fireEvent, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, jest } from "@jest/globals";
import { mockFn, resetTestMocks } from "../../../test-mocks";
const api = {
  searchProjectKnowledge: mockFn(),
  resolveProjectCitation: mockFn(),
  listProjectKnowledgeSources: mockFn(),
  registerProjectKnowledgeSource: mockFn(),
  publishProjectKnowledgeSource: mockFn(),
  withdrawProjectKnowledgeSource: mockFn(),
};
const library = { listMediaLibrary: mockFn() };
jest.doMock("@/api/projectKnowledge", () => api);
jest.doMock("@/api/media", () => library);
const { render, findFeedback } =
  require("../../../feedback") as typeof import("../../../feedback");
const { ProjectKnowledgeDialog } =
  require("@/components/conversations/project-knowledge-dialog") as typeof import("@/components/conversations/project-knowledge-dialog");
const source = {
  id: "7c2ae816-8959-4d27-9716-792049460655",
  kind: "episode_passage",
  part: 1,
  version: "a".repeat(64),
  title: "第二集",
};
const item = {
  ...source,
  excerpt: "乘客收好车票。",
  revision: 3,
  start: 12,
  end: 19,
  position_unit: "character",
};
beforeEach(() => {
  resetTestMocks();
  api.listProjectKnowledgeSources.mockResolvedValue({ items: [] });
  library.listMediaLibrary.mockResolvedValue({ items: [] });
});
it("打开原文时重验版本，只把同版引用交给会话", async () => {
  const use = jest.fn();
  api.searchProjectKnowledge.mockResolvedValue({ status: "ok", items: [item] });
  api.resolveProjectCitation.mockResolvedValue({ status: "ok", items: [item] });
  render(
    <ProjectKnowledgeDialog
      projectID="project"
      writable
      onUse={use}
      onClose={() => {}}
    />,
  );
  fireEvent.change(screen.getByRole("textbox", { name: "搜索项目原文" }), {
    target: { value: "车票" },
  });
  fireEvent.click(screen.getByRole("button", { name: "搜索" }));
  fireEvent.click(await screen.findByRole("button", { name: /第二集/ }));
  fireEvent.click(
    await screen.findByRole("button", { name: "引用到本轮提问" }),
  );
  expect(api.resolveProjectCitation).toHaveBeenCalledWith(
    { pid: "project" },
    { kind: source.kind, id: source.id, version: source.version, part: 1 },
    expect.anything(),
  );
  expect(use).toHaveBeenCalledWith(source);
});
it("通过查验的分集证据可定位正文，保留当前对话且不替用户发送", async () => {
  const read = jest.fn(),
    close = jest.fn(),
    use = jest.fn();
  api.resolveProjectCitation.mockResolvedValue({ status: "ok", items: [item] });
  render(
    <ProjectKnowledgeDialog
      projectID="project"
      writable
      initial={source}
      onUse={use}
      onClose={close}
      scriptEpisodes={{ episodes: [{ id: source.id, seq_no: 2 }], read }}
    />,
  );
  fireEvent.click(
    await screen.findByRole("button", { name: "定位到第 2 集正文" }),
  );
  expect(read).toHaveBeenCalledWith(source.id, item.excerpt);
  expect(close).toHaveBeenCalledTimes(1);
  expect(use).not.toHaveBeenCalled();
});
it("来源仍可阅读但不在已采用目录里时不按标题猜测跳转位置", async () => {
  api.resolveProjectCitation.mockResolvedValue({ status: "ok", items: [item] });
  render(
    <ProjectKnowledgeDialog
      projectID="project"
      writable
      initial={source}
      onClose={() => {}}
      scriptEpisodes={{
        episodes: [{ id: "11111111-1111-4111-8111-111111111111", seq_no: 2 }],
        read: jest.fn(),
      }}
    />,
  );
  expect(await screen.findByText(item.excerpt)).toBeTruthy();
  expect(screen.queryByRole("button", { name: /定位到第/ })).toBeNull();
});
it("换版以后隐藏原文和引用动作", async () => {
  api.resolveProjectCitation.mockResolvedValue({
    status: "changed",
    items: [],
  });
  render(
    <ProjectKnowledgeDialog
      projectID="project"
      initial={source}
      scriptEpisodes={{
        episodes: [{ id: source.id, seq_no: 2 }],
        read: jest.fn(),
      }}
      writable
      onClose={() => {}}
      onUse={() => {}}
    />,
  );
  expect(await screen.findByText("来源已换版，请重新搜索。")).toBeTruthy();
  expect(screen.queryByText(item.excerpt)).toBeNull();
  expect(screen.queryByRole("button", { name: /定位到第/ })).toBeNull();
  expect(screen.queryByText("引用到本轮提问")).toBeNull();
});
it("已采用分集可以直接打开本集的分段原文", async () => {
  const episode = { ...item, kind: "episode", excerpt: "" };
  api.resolveProjectCitation.mockResolvedValue({
    status: "ok",
    items: [episode],
  });
  api.searchProjectKnowledge.mockImplementation(
    async (_params: unknown, query: { after_part?: number }) =>
      query.after_part
        ? {
            status: "ok",
            items: [{ ...item, part: 7, excerpt: "本集最后一段。" }],
          }
        : { status: "ok", items: [item], next_after_part: 6 },
  );
  render(
    <ProjectKnowledgeDialog
      projectID="project"
      initial={episode}
      writable={false}
      onClose={() => {}}
    />,
  );
  fireEvent.click(await screen.findByRole("button", { name: "查看本集原文" }));
  await screen.findByText(item.excerpt);
  expect(api.searchProjectKnowledge).toHaveBeenCalledWith(
    { pid: "project" },
    {
      episode_id: source.id,
      query: source.id,
      kinds: ["episode_passage"],
      limit: 6,
    },
  );
  fireEvent.click(screen.getByRole("button", { name: "下一页" }));
  await screen.findByText("本集最后一段。");
  expect(api.searchProjectKnowledge).toHaveBeenCalledWith(
    { pid: "project" },
    {
      episode_id: source.id,
      query: source.id,
      kinds: ["episode_passage"],
      limit: 6,
      after_part: 6,
    },
  );
  expect(screen.getByRole("button", { name: "下一页" })).toHaveProperty(
    "disabled",
    true,
  );
  fireEvent.click(screen.getByRole("button", { name: "上一页" }));
  await screen.findByText(item.excerpt);
});
it("来源管理使用素材条目的版本登记，发布时固定候选版本", async () => {
  const entry = { id: source.id, title: "车票设定", revision: 5, kind: "text" };
  library.listMediaLibrary.mockResolvedValue({ items: [entry], total: 1 });
  api.listProjectKnowledgeSources.mockResolvedValue({
    items: [
      {
        id: source.id,
        revision: 4,
        asset_id: source.id,
        asset_revision: 5,
        candidate_version_id: "candidate",
        title: "车票设定",
        status: "ready",
      },
    ],
  });
  api.registerProjectKnowledgeSource.mockResolvedValue({});
  api.publishProjectKnowledgeSource.mockResolvedValue({});
  render(
    <ProjectKnowledgeDialog projectID="project" writable onClose={() => {}} />,
  );
  fireEvent.click(screen.getByRole("button", { name: "项目资料" }));
  fireEvent.keyDown(screen.getByRole("combobox", { name: "纳入项目文本" }), {
    key: "Enter",
  });
  fireEvent.click(await screen.findByRole("option", { name: "车票设定" }));
  fireEvent.click(screen.getByRole("button", { name: "纳入此版本" }));
  await waitFor(() =>
    expect(api.registerProjectKnowledgeSource).toHaveBeenCalledWith(
      { pid: "project" },
      { asset_id: entry.id, asset_revision: 5 },
      expect.objectContaining({
        headers: expect.objectContaining({
          "Idempotency-Key": expect.any(String),
        }),
      }),
    ),
  );
  await findFeedback("已纳入处理。");
  fireEvent.click(screen.getByRole("button", { name: "发布" }));
  await waitFor(() =>
    expect(api.publishProjectKnowledgeSource).toHaveBeenCalledWith(
      { pid: "project", id: entry.id },
      { expected_revision: 4, version_id: "candidate" },
      expect.anything(),
    ),
  );
});
it("只读用户可看资料，不读取素材选择器或发起变更", async () => {
  render(
    <ProjectKnowledgeDialog
      projectID="project"
      writable={false}
      onClose={() => {}}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "项目资料" }));
  await screen.findByText("暂无已纳入的项目文本。");
  expect(library.listMediaLibrary).not.toHaveBeenCalled();
  expect(screen.queryByText("纳入此版本")).toBeNull();
});
