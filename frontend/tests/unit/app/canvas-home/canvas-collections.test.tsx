import { afterEach, expect, it, jest } from "@jest/globals";
import {
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { mockFn } from "../../../test-mocks";

const list = mockFn();
const login = mockFn();
let actor: string | null = null;
let space = "space-a";
let writable = true;

jest.doMock("@/api/canvases", () => ({ listAssetCanvases: list }));
jest.doMock("@/components/auth/session", () => ({
  useOptionalSession: () => (actor ? { actor: { id: actor } } : null),
}));
jest.doMock("@/components/spaces/space-context", () => ({
  useSpace: () => ({ selected: { id: space, writable }, pending: false }),
}));
jest.doMock("@/components/layout/basic-layout", () => ({
  useLoginDialog: () => login,
}));

const { CanvasCollections } =
  require("@/app/canvas-home/_components/canvas-collections") as typeof import("@/app/canvas-home/_components/canvas-collections");
const { render } =
  require("../../../feedback") as typeof import("../../../feedback");

afterEach(() => {
  cleanup();
  list.mockReset();
  login.mockClear();
  actor = null;
  space = "space-a";
  writable = true;
});

it("keeps the seven tool entries and labeled work previews public while protecting recent canvases", async () => {
  render(<CanvasCollections />);
  const tools = within(screen.getByRole("region", { name: "亮点功能" }));
  expect(tools.getAllByRole("listitem")).toHaveLength(7);
  fireEvent.click(tools.getByRole("button", { name: "3D导演台" }));
  expect(login).toHaveBeenCalledTimes(1);
  expect(list).not.toHaveBeenCalled();
  expect(screen.getByText("登录后查看最近画布")).toBeTruthy();
  const works = within(screen.getByRole("region", { name: "画布作品" }));
  expect(works.getAllByText(/短剧海报示例/).length).toBeGreaterThan(0);
  expect(
    works.getByRole("link", { name: "发布短片" }).getAttribute("href"),
  ).toBe("/assets?view=history&kind=video");
  fireEvent.click(works.getByRole("button", { name: "雾港来信" }));
  expect(await screen.findByRole("dialog", { name: "雾港来信" })).toBeTruthy();
});

it("只读团队可查看最近画布，不能启动模板和素材导入", async () => {
  actor = "account-a";
  writable = false;
  list.mockResolvedValueOnce({ items: [], next_cursor: null });
  render(<CanvasCollections />);
  await screen.findByText("暂无最近画布");
  const tools = within(screen.getByRole("region", { name: "亮点功能" }));
  for (const name of ["3D导演台", "提示词反推"]) {
    const trigger = tools.getByRole("button", { name });
    expect(trigger.hasAttribute("disabled")).toBe(true);
    fireEvent.click(trigger);
  }
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(login).not.toHaveBeenCalled();
});

it("reads up to five recently updated canvases and aborts the old scope on a switch", async () => {
  actor = "account-a";
  list.mockImplementationOnce(() => new Promise(() => {}));
  list.mockResolvedValueOnce({ items: [], next_cursor: null });
  const page = render(<CanvasCollections />);
  await waitFor(() => expect(list).toHaveBeenCalledTimes(1));
  const [query, { signal }] = list.mock.calls[0];
  expect(query).toMatchObject({
    kind: "canvas",
    collection: "current",
    order: "desc",
    sort: "updated",
    limit: 5,
  });
  expect(signal.aborted).toBe(false);
  space = "space-b";
  page.rerender(<CanvasCollections />);
  expect(signal.aborted).toBe(true);
  expect(await screen.findByText("暂无最近画布")).toBeTruthy();
  expect(list).toHaveBeenCalledTimes(2);
  expect(
    screen.getByRole("link", { name: "查看全部画布" }).getAttribute("href"),
  ).toBe("/assets?view=canvas");
});
