import { cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, expect, it, jest } from "@jest/globals";
import { mockFn } from "../../../test-mocks";
const preview = mockFn(),
  adopt = mockFn(),
  list = mockFn();
jest.doMock("@/api/agent", () => ({
  previewAgentAssetDraft: preview,
  adoptAgentAssetDraft: adopt,
}));
jest.doMock("@/api/bible", () => ({ listBibleEntries: list }));
const { render, findFeedback } =
  require("../../../feedback") as typeof import("../../../feedback");
const { AssetDraftAction } =
  require("@/components/conversations/asset-draft-action") as typeof import("@/components/conversations/asset-draft-action");
const id = (n: number) => "10000000-0000-4000-8000-00000000000" + n;
const params = { pid: id(1), sid: id(2), rid: id(3), node: id(4) };
const card = {
  node_id: params.node,
  canvas_id: id(5),
  kind: "prop",
  name: "皮箱",
  description: "作者补充的铜扣",
  digest: "a".repeat(64),
};
const saved = {
  ...card,
  entry_id: id(6),
  version_id: id(8),
  adopted_digest: card.digest,
  revision: 5,
};
function open() {
  render(
    <AssetDraftAction
      params={params}
      kind="prop"
      canvasID={card.canvas_id}
      title={card.name}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "核对「皮箱」设定" }));
}
afterEach(() => {
  cleanup();
  jest.resetAllMocks();
});
it("合并只发送已确认的同项目目标和服务端摘要，丢失响应后读回原记录", async () => {
  const head = {
    project_id: params.pid,
    kind: "prop",
    current_version_id: id(7),
    confirmed_version_id: id(7),
    revision: 4,
    id: id(6),
  };
  preview.mockResolvedValueOnce(card).mockResolvedValueOnce(saved);
  list.mockResolvedValue({
    entries: [
      { name: "原件", head },
      { name: "同名草稿", head: { ...head, confirmed_version_id: id(9) } },
      { name: "其他项目", head: { ...head, project_id: id(9) } },
    ],
  });
  adopt.mockRejectedValueOnce(new Error("中断"));
  open();
  const mode = await screen.findByRole("button", { name: /^采用方式/ });
  fireEvent.click(mode);
  expect(screen.queryByText(/同名草稿|其他项目/)).toBeNull();
  expect(adopt).not.toHaveBeenCalled();
  fireEvent.click(
    await screen.findByRole("option", { name: "合并至「原件」" }),
  );
  fireEvent.click(screen.getByRole("button", { name: "合并并确认" }));
  fireEvent.click(await screen.findByRole("button", { name: "重新核对" }));
  await screen.findByText("该版本已确认。");
  expect(adopt).toHaveBeenCalledTimes(1);
  expect(adopt).toHaveBeenCalledWith(params, {
    digest: card.digest,
    target_id: id(6),
    expected_revision: 4,
  });
  expect(list).toHaveBeenCalledTimes(1);
});
it("新建只作用于这一张卡，错位回执不能认领", async () => {
  preview.mockResolvedValue(card);
  list.mockResolvedValue({ entries: [] });
  adopt.mockResolvedValue({ ...saved, node_id: id(9) });
  open();
  fireEvent.click(await screen.findByRole("button", { name: "新建并确认" }));
  await findFeedback();
  expect(adopt).toHaveBeenCalledWith(params, {
    digest: card.digest,
    expected_revision: 0,
  });
  expect(screen.queryByText("该版本已确认。")).toBeNull();
});
it("采用后编辑的正文不会被再次确认", async () => {
  preview.mockResolvedValue({ ...saved, digest: "c".repeat(64) });
  open();
  await screen.findByText(/已采用早前版本/);
  expect(screen.queryByRole("button", { name: "新建并确认" })).toBeNull();
  expect(list).not.toHaveBeenCalled();
});

function fromBook(digest: string) {
  render(
    <AssetDraftAction
      params={params}
      kind="prop"
      canvasID={card.canvas_id}
      title={card.name}
      fromBook
      review={{ digest, source: <blockquote>小禾提起皮箱。</blockquote> }}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "核对「皮箱」设定" }));
}
it("确认前可同时读到原文与候选说明，阅读内容不进入写入请求", async () => {
  preview.mockResolvedValue(card);
  list.mockResolvedValue({ entries: [] });
  adopt.mockResolvedValue(saved);
  fromBook(card.digest);
  expect(await screen.findByText("小禾提起皮箱。")).toBeTruthy();
  expect(screen.getByText("候选说明")).toBeTruthy();
  const comparison = screen.getByRole("region", { name: "候选说明与原文" });
  expect(comparison.tabIndex).toBe(0);
  expect(comparison.contains(screen.getByText(card.description))).toBe(true);
  expect(comparison.contains(screen.getByText("小禾提起皮箱。"))).toBe(true);
  const confirm = screen.getByRole("button", { name: "新建并确认" });
  expect(comparison.contains(confirm)).toBe(false);
  fireEvent.click(confirm);
  await screen.findByText(/该版本已入库/);
  expect(adopt).toHaveBeenCalledWith(params, {
    digest: card.digest,
    expected_revision: 0,
  });
});
it("核对中版本更新后不并列旧原文或接受新卡", async () => {
  preview.mockResolvedValue({ ...card, digest: "b".repeat(64) });
  list.mockResolvedValue({ entries: [] });
  fromBook(card.digest);
  await screen.findByText(/候选设定已变化。请返回全剧拆解/);
  expect(screen.getByRole("button", { name: "返回" })).toBeTruthy();
  expect(screen.queryByText("小禾提起皮箱。")).toBeNull();
  expect(screen.queryByRole("button", { name: "新建并确认" })).toBeNull();
  expect(list).not.toHaveBeenCalled();
  expect(adopt).not.toHaveBeenCalled();
});

it("本集候选在同类正式设定里按名称搜索，选中只预览合并目标", async () => {
  preview.mockResolvedValue(card);
  const entry = (i: number, name: string) => ({
    name,
    head: {
      kind: "prop",
      project_id: params.pid,
      id: id(i),
      revision: 1,
      current_version_id: id(9),
      confirmed_version_id: id(9),
    },
  });
  list.mockResolvedValue({
    entries: [entry(6, "Mira 的银皮箱"), entry(7, "工具箱")],
  });
  fromBook(card.digest);
  await screen.findByRole("button", { name: "确认采用" });
  expect(screen.queryByRole("button", { name: "新建并确认" })).toBeNull();
  fireEvent.click(await screen.findByRole("button", { name: /^采用方式/ }));
  const search = await screen.findByPlaceholderText("搜索已有道具");
  fireEvent.change(search, { target: { value: "没有此物" } });
  expect(screen.getByText("没有匹配的设定")).toBeTruthy();
  expect(screen.queryByRole("option", { name: "新建设定" })).toBeNull();
  fireEvent.change(search, { target: { value: "ｍｉｒａ" } });
  expect(screen.queryByText(/工具箱/)).toBeNull();
  fireEvent.click(
    await screen.findByRole("option", { name: "合并至「Mira 的银皮箱」" }),
  );
  expect(
    screen.getByRole("button", { name: /^采用方式/ }).textContent,
  ).toContain("Mira 的银皮箱");
  expect(adopt).not.toHaveBeenCalled();
});
