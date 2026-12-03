import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, expect, it, jest } from "@jest/globals";
import { mockFn, resetTestMocks } from "../../../test-mocks";

const create = mockFn();
const refresh = mockFn();
const push = mockFn();
jest.doMock("@/api/identity", () => ({ createTeam: create }));
jest.doMock("@/components/spaces/space-context", () => ({
  useSpace: () => ({
    spaces: [],
    selected: null,
    pending: false,
    error: "",
    refresh,
  }),
}));
jest.doMock("next/navigation", () => ({ useRouter: () => ({ push }) }));

const { TeamsPage } =
  require("@/app/teams/_components/teams-page") as typeof import("@/app/teams/_components/teams-page");

afterEach(() => {
  cleanup();
  window.history.replaceState(null, "", "/");
  resetTestMocks();
});

it("平台创建链接直接打开同一表单，取消后清除锚点并恢复焦点", async () => {
  window.history.replaceState(null, "", "/teams#team-create");
  render(<TeamsPage />);
  const dialog = await screen.findByRole("dialog", { name: "创建团队" });
  fireEvent.click(within(dialog).getByRole("button", { name: "取消" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(window.location.hash).toBe("");
  expect(screen.getByRole("heading", { name: "尚未加入团队" })).toBeDefined();
  await waitFor(() =>
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "创建团队" }),
    ),
  );
  expect(create).not.toHaveBeenCalled();
});

it("创建失败保留名称，重试沿用幂等键，成功后刷新空间并进入新团队", async () => {
  create
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValueOnce({ id: "test-team" });
  render(<TeamsPage />);
  fireEvent.click(screen.getByRole("button", { name: "创建团队" }));
  const dialog = await screen.findByRole("dialog", { name: "创建团队" });
  const input = within(dialog).getByLabelText("团队名称") as HTMLInputElement;
  const confirm = within(dialog).getByRole("button", {
    name: "创建团队",
  }) as HTMLButtonElement;
  fireEvent.change(input, { target: { value: " 星 " } });
  expect(confirm.disabled).toBe(true);
  fireEvent.change(input, { target: { value: " 灯光组 " } });
  fireEvent.click(confirm);
  await within(dialog).findByRole("alert");
  expect(input.value).toBe(" 灯光组 ");
  expect(refresh).not.toHaveBeenCalled();
  fireEvent.click(confirm);
  await waitFor(() => expect(push).toHaveBeenCalledWith("/teams/test-team"));
  expect(create).toHaveBeenCalledTimes(2);
  const key = create.mock.calls[0][1].headers["Idempotency-Key"];
  expect(key).toBeTruthy();
  expect(create).toHaveBeenLastCalledWith(
    { name: "灯光组" },
    expect.objectContaining({ headers: { "Idempotency-Key": key } }),
  );
  expect(refresh).toHaveBeenCalledTimes(1);
});
