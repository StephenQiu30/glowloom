import { afterEach, expect, it, jest } from "@jest/globals";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import type { Project } from "@/components/projects/project";
const patch = jest.fn<typeof import("@/api/projects").updateProject>();
const error = jest.fn();
jest.doMock("@/api/projects", () => ({ updateProject: patch }));
jest.doMock("@/components/feedback/notification", () => ({ toast: { error } }));
jest.doMock("@/components/styles/style-library-popover", () => ({
  StyleLibraryPopover: ({
    onChange,
    children,
  }: {
    onChange: (s: { id: string }) => void;
    children: React.ReactNode;
  }) => (
    <>
      {children}
      <button onClick={() => onChange({ id: styleID })}>选择风格</button>
    </>
  ),
}));
const { DramaSettings } =
  require("@/app/short-drama/drama-settings") as typeof import("@/app/short-drama/drama-settings");
const styleID = "aabf0ed2-8d3b-4105-a0c1-3f7ab8fd0024";
const project: Project = {
  id: "b95a2e98-cb56-4939-8423-b81853430d89",
  canvas_id: "6b9c5440-cb07-40a4-9ca5-da2a2cb0305b",
  name: "试读",
  aspect_ratio: "16:9",
  style_key: null,
  status: "active",
  is_delete: false,
  revision: 1,
  update_time: "2027-01-01T00:00:00.000Z",
};
function show(snapshot: Project) {
  const refresh = jest.fn<() => Promise<Project>>().mockResolvedValue(snapshot);
  render(
    <DramaSettings
      project={project}
      owner={{ actorId: "me", scopeId: "personal" }}
      disabled={false}
      refresh={refresh}
    />,
  );
  return refresh;
}
async function vertical() {
  fireEvent.keyDown(screen.getByRole("button", { name: "全局比例 16:9" }), {
    key: "ArrowDown",
  });
  fireEvent.click(await screen.findByRole("menuitemradio", { name: "9:16" }));
}
afterEach(() => {
  cleanup();
  patch.mockReset();
  error.mockReset();
});
it("确认分集及采用后，第一次修改画幅使用内容写入后的项目版本", async () => {
  const refresh = show({ ...project, revision: 4, style_preset_id: styleID });
  patch.mockResolvedValue({ ...project, aspect_ratio: "9:16", revision: 5 });
  await vertical();
  await waitFor(() => expect(patch).toHaveBeenCalledTimes(1));
  expect(patch.mock.calls[0]![1]).toEqual({
    expected_revision: 4,
    aspect_ratio: "9:16",
  });
  expect(refresh).toHaveBeenCalled();
  expect(error).not.toHaveBeenCalled();
});
it("风格与刚读取的版本相同就不再重复提交", async () => {
  const refresh = show({ ...project, revision: 2, style_preset_id: styleID });
  fireEvent.click(screen.getByText("选择风格"));
  await waitFor(() => expect(refresh).toHaveBeenCalled());
  expect(patch).not.toHaveBeenCalled();
  expect(error).not.toHaveBeenCalled();
});
it("其他人改过画幅时保留新值，提示重新选取", async () => {
  show({ ...project, revision: 4, aspect_ratio: "1:1" });
  await vertical();
  await waitFor(() =>
    expect(error).toHaveBeenCalledWith(expect.stringContaining("画幅")),
  );
  expect(patch).not.toHaveBeenCalled();
});
it.each([
  { is_delete: true },
  { status: "archived" as const },
  { id: styleID },
  { revision: 0 },
])("不向错误或过期的项目状态提交 %j", async (change) => {
  show({ ...project, ...change });
  fireEvent.click(screen.getByText("选择风格"));
  await waitFor(() => expect(error).toHaveBeenCalled());
  expect(patch).not.toHaveBeenCalled();
});
it("提交期间再次冲突只核对，无自动重放", async () => {
  const refresh = show({ ...project, revision: 5 });
  patch.mockRejectedValue(new Error("revision_conflict"));
  fireEvent.click(screen.getByText("选择风格"));
  await waitFor(() => expect(error).toHaveBeenCalled());
  expect(refresh).toHaveBeenCalledTimes(2);
  expect(patch).toHaveBeenCalledTimes(1);
  expect(patch.mock.calls[0]![1]).toEqual({
    expected_revision: 5,
    style_preset_id: styleID,
  });
});

it("读取最新版本失败时不尝试写入", async () => {
  const read = show(project);
  read.mockRejectedValueOnce(new Error("unavailable"));
  fireEvent.click(screen.getByText("选择风格"));
  await waitFor(() => expect(error).toHaveBeenCalled());
  expect(patch).not.toHaveBeenCalled();
});
it("核对版本时离开项目会停止提交", async () => {
  const read = show(project);
  let resume!: (p: Project) => void;
  const reading = new Promise<Project>((resolve) => {
    resume = resolve;
  });
  read.mockReturnValueOnce(reading);
  fireEvent.click(screen.getByText("选择风格"));
  expect(read).toHaveBeenCalled();
  cleanup();
  resume({ ...project, revision: 4 });
  await reading;
  expect(patch).not.toHaveBeenCalled();
  expect(error).not.toHaveBeenCalled();
});
