import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { SWRConfig } from "swr";
import { afterEach, expect, it, jest } from "@jest/globals";
import { mockFn, resetTestMocks } from "../../../test-mocks";
const api = {
  listAgentMemoryPreferences: mockFn(),
  upsertAgentMemoryPreference: mockFn(),
  deleteAgentMemoryPreference: mockFn(),
};
jest.doMock("@/api/agent", () => api);
const { render, findFeedback } =
  require("../../../feedback") as typeof import("../../../feedback");
const { PreferenceReceipt } =
  require("@/components/conversations/preference-receipt") as typeof import("@/components/conversations/preference-receipt");
const { PersonalMemoryDialog } =
  require("@/components/conversations/personal-memory-dialog") as typeof import("@/components/conversations/personal-memory-dialog");
const pid = "10000000-0000-4000-8000-000000000066";
const initial = {
  id: "10000000-0000-4000-8000-000000000067",
  scope: "project" as const,
  pref_key: "镜头格式",
  pref_value: "逐行表格",
  updated_at: "2026-12-09T00:10:00.000Z",
};
const changed = {
  ...initial,
  pref_value: "首选列表",
  updated_at: "2026-12-09T00:10:00.005Z",
};
const renderReceipt = (preference = initial) =>
  render(
    <SWRConfig value={{ provider: () => new Map() }}>
      <PreferenceReceipt
        projectID={pid}
        update={{ action: "saved", preference }}
      />
    </SWRConfig>,
  );
afterEach(() => {
  cleanup();
  resetTestMocks();
});
it("重新打开只允许撤销仍然有效的原偏好版本", async () => {
  api.listAgentMemoryPreferences
    .mockResolvedValueOnce({ project_preferences: [initial] })
    .mockResolvedValue({ project_preferences: [] });
  api.deleteAgentMemoryPreference.mockResolvedValue({
    id: initial.id,
    deleted: true,
  });
  renderReceipt();
  fireEvent.click(await screen.findByRole("button", { name: "撤销" }));
  await screen.findByText(/已遗忘偏好/);
  expect(api.deleteAgentMemoryPreference.mock.calls).toEqual([
    [{ pid, prefId: initial.id, expected_updated_at: initial.updated_at }],
  ]);
  expect(screen.queryByText("撤销")).toBeNull();
});
it("另一窗口先改版时，不给旧消息提供撤销或回显旧内容", async () => {
  api.listAgentMemoryPreferences.mockResolvedValue({
    project_preferences: [changed],
  });
  renderReceipt();
  await screen.findByText(/偏好.*已更新/);
  expect(screen.queryByText("撤销")).toBeNull();
  expect(screen.queryByText(/逐行表格/)).toBeNull();
});
it("偏好面板按编辑时的原 ID 和修订提交，添加新键不能覆盖别处的偏好", async () => {
  api.listAgentMemoryPreferences.mockResolvedValue({
    project_preferences: [initial],
    actor_preferences: [],
  });
  api.upsertAgentMemoryPreference.mockResolvedValue({ preference: changed });
  render(
    <SWRConfig value={{ provider: () => new Map() }}>
      <PersonalMemoryDialog projectID={pid} onClose={() => {}} />
    </SWRConfig>,
  );
  fireEvent.click(await screen.findByRole("button", { name: "编辑" }));
  fireEvent.change(screen.getByLabelText(/偏好内容/), {
    target: { value: changed.pref_value },
  });
  fireEvent.click(screen.getByRole("button", { name: "保存偏好" }));
  await waitFor(() =>
    expect(api.upsertAgentMemoryPreference).toHaveBeenCalledWith(
      { pid },
      {
        scope: initial.scope,
        pref_key: initial.pref_key,
        pref_value: changed.pref_value,
        expected_id: initial.id,
        expected_updated_at: initial.updated_at,
      },
    ),
  );
  await findFeedback("已保存个人偏好");
  fireEvent.change(screen.getByLabelText(/偏好主题/), {
    target: { value: "对白" },
  });
  fireEvent.change(screen.getByLabelText(/偏好内容/), {
    target: { value: "短句" },
  });
  fireEvent.click(screen.getByRole("button", { name: "保存偏好" }));
  await waitFor(() =>
    expect(api.upsertAgentMemoryPreference).toHaveBeenCalledWith(
      { pid },
      {
        scope: "project",
        pref_key: "对白",
        pref_value: "短句",
        create_only: true,
      },
    ),
  );
});
