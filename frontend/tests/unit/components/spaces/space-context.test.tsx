import { render } from "../../../feedback";
import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
} from "@testing-library/react";
import { StrictMode, useState } from "react";
import { afterEach, expect, it, vi } from "vitest";
import {
  SpaceContext,
  SpaceProvider,
  SpaceSwitcher,
  useSpace,
} from "@/components/spaces/space-context";
import { CanvasLocationGate } from "@/components/canvas/canvas-location-gate";
import { getCreationScope, request, setCreationScope } from "@/lib/request";
vi.mock("@/lib/request", async (original) => ({
  ...(await original<typeof import("@/lib/request")>()),
  request: vi.fn(),
  subscribeScopeDenied: (fn: () => void) => {
    mocks.denied = fn;
    return () => {};
  },
}));
const mocks = vi.hoisted(() => ({
  clear: vi.fn().mockResolvedValue(undefined),
  denied: () => {},
  replace: vi.fn(),
  query: "",
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: mocks.replace }),
  useSearchParams: () => new URLSearchParams(mocks.query),
}));
vi.mock("@/components/auth/session", () => ({
  useOptionalSession: () => ({ actor: { id: "actor" } }),
  clearPrivateResources: mocks.clear,
}));
const personal = {
  id: "personal",
  kind: "personal",
  name: "个人空间",
  role: "owner",
  writable: true,
  team_id: "",
};
const team = {
  id: "team",
  kind: "team",
  name: "团队空间",
  role: "member",
  writable: true,
  team_id: "team-id",
};
function Child() {
  const [value, setValue] = useState("");
  const space = useSpace();
  return (
    <>
      <SpaceSwitcher />
      <input
        aria-label="私有草稿"
        value={value}
        onChange={(e) => setValue(e.target.value)}
      />
      <span>{space.selected?.id}</span>
    </>
  );
}
async function chooseSpace(value: "team" | "personal") {
  const trigger = screen.getByRole("combobox", { name: "当前创作空间" });
  await waitFor(() => expect(trigger).toHaveProperty("disabled", false));
  fireEvent.keyDown(trigger, { key: "ArrowDown" });
  fireEvent.click(
    await screen.findByRole("option", {
      name: value === "team" ? /团队空间/ : /个人空间/,
    }),
  );
}
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
  mocks.clear.mockResolvedValue(undefined);
  setCreationScope(null);
});
it("StrictMode 初始化、切换清除私有视图并拒绝失效团队选择", async () => {
  vi.mocked(request).mockResolvedValue({ items: [personal, team] });
  render(
    <StrictMode>
      <SpaceProvider>
        <Child />
      </SpaceProvider>
    </StrictMode>,
  );
  await screen.findByRole("textbox", { name: "私有草稿" });
  fireEvent.change(screen.getByLabelText("私有草稿"), {
    target: { value: "old secret" },
  });
  await chooseSpace("team");
  await waitFor(() => expect(screen.getByText("team")).toBeTruthy());
  expect(screen.getByLabelText("私有草稿")).toHaveProperty("value", "");
  vi.mocked(request).mockResolvedValue({ items: [personal] });
  await chooseSpace("personal");
  await screen.findByText("personal");
  expect(mocks.clear).toHaveBeenCalled();
});
it("403 重新确认空间后只在真实成员丢失时回个人空间", async () => {
  let items = [personal, team];
  vi.mocked(request).mockImplementation(async () => ({ items }));
  render(
    <SpaceProvider>
      <Child />
    </SpaceProvider>,
  );
  await screen.findByLabelText("私有草稿");
  await chooseSpace("team");
  await screen.findByText("team");
  const triggerScopeDenied = () => mocks.denied();
  triggerScopeDenied();
  await waitFor(() => expect(request).toHaveBeenCalledTimes(3));
  expect(screen.getByText("team")).toBeTruthy();
  items = [personal];
  triggerScopeDenied();
  await screen.findByText("personal");
  expect(await screen.findByText(/已返回个人空间/)).toBeTruthy();
});

it("同一空间失去管理员角色也清除旧私有视图", async () => {
  let items = [personal, { ...team, role: "team_admin" }];
  vi.mocked(request).mockImplementation(async () => ({ items }));
  render(
    <SpaceProvider>
      <Child />
    </SpaceProvider>,
  );
  await screen.findByLabelText("私有草稿");
  await chooseSpace("team");
  await screen.findByText("team");
  fireEvent.change(screen.getByLabelText("私有草稿"), {
    target: { value: "admin private" },
  });
  items = [personal, { ...team, role: "member" }];
  mocks.denied();
  await waitFor(() =>
    expect(screen.getByLabelText("私有草稿")).toHaveProperty("value", ""),
  );
});

it("同账号首次建立空间及重新挂载不清除本地恢复分支", async () => {
  vi.mocked(request).mockResolvedValue({ items: [personal] });
  const view = render(
    <SpaceProvider>
      <Child />
    </SpaceProvider>,
  );
  await screen.findByText("personal");
  expect(mocks.clear).not.toHaveBeenCalled();
  view.unmount();
  render(
    <SpaceProvider>
      <Child />
    </SpaceProvider>,
  );
  await screen.findByText("personal");
  expect(mocks.clear).not.toHaveBeenCalled();
});

it("business viewer403 revalidates once and retains readable team and draft", async () => {
  vi.mocked(request).mockResolvedValue({
    items: [personal, { ...team, role: "viewer", writable: false }],
  });
  render(
    <SpaceProvider>
      <Child />
    </SpaceProvider>,
  );
  await screen.findByLabelText("私有草稿");
  await chooseSpace("team");
  await screen.findByText("team");
  const draft = screen.getByLabelText("私有草稿");
  fireEvent.change(draft, { target: { value: "viewer idea" } });
  const count = vi.mocked(request).mock.calls.length;
  const clears = mocks.clear.mock.calls.length;
  mocks.denied();
  mocks.denied();
  await waitFor(() => expect(request).toHaveBeenCalledTimes(count + 1));
  expect(screen.getByText("team")).toBeTruthy();
  expect(screen.getByLabelText("私有草稿")).toBe(draft);
  expect(draft).toHaveProperty("value", "viewer idea");
  expect(mocks.clear).toHaveBeenCalledTimes(clears);
});

it("retries canvas location after the space provider drops selection during a refresh", async () => {
  const canvas = "d0485d98-a222-4d57-917b-4297b43144ee";
  const project = "a5a402d7-fb34-40c7-b5b9-47473cafc3d2";
  const personalID = "8b3b7436-743e-45b8-af80-55d504a6eaf0";
  const teamID = "f4144ca8-22e1-4f1d-a88a-ba862f43ee78";
  const spaces = [
    { ...personal, id: personalID },
    { ...team, id: teamID },
  ];
  const refresh = Promise.withResolvers<{ items: typeof spaces }>();
  const select = vi.fn();
  let reads = 0;
  mocks.query = `canvas_id=${canvas}`;
  vi.mocked(request).mockImplementation(async (url) => {
    if (url === `/api/canvas-locations/${canvas}`)
      return { canvas_id: canvas, project_id: project, scope_id: teamID };
    if (url !== "/api/me/spaces") throw new Error(`Unexpected request ${url}`);
    if (++reads === 2) return refresh.promise;
    return { items: [...spaces] };
  });
  function LocateDuringRefresh() {
    const space = useSpace();
    return (
      <SpaceContext.Provider
        value={{
          ...space,
          select: (id) => {
            select(id);
            if (select.mock.calls.length === 1) void space.refresh();
            return space.select(id);
          },
        }}
      >
        <CanvasLocationGate canvasID={canvas}>
          {(location) => (
            <span data-testid="workspace">{location.scope_id}</span>
          )}
        </CanvasLocationGate>
      </SpaceContext.Provider>
    );
  }
  render(
    <SpaceProvider>
      <LocateDuringRefresh />
    </SpaceProvider>,
  );
  try {
    await waitFor(() => expect(reads).toBe(2));
    expect(select).toHaveBeenCalledExactlyOnceWith(teamID);
    expect(getCreationScope()).toBe(personalID);
    expect(screen.queryByTestId("workspace")).toBeNull();
    expect(mocks.replace).not.toHaveBeenCalled();
    await act(async () => refresh.resolve({ items: [...spaces] }));
    expect((await screen.findByTestId("workspace")).textContent).toBe(teamID);
    expect(getCreationScope()).toBe(teamID);
    expect(select).toHaveBeenCalledTimes(2);
    expect(reads).toBe(3);
    expect(mocks.replace).toHaveBeenCalledWith(
      `/canvas?canvas_id=${canvas}&scope_id=${teamID}&project_id=${project}`,
      { scroll: false },
    );
  } finally {
    refresh.resolve({ items: [...spaces] });
    mocks.query = "";
  }
});
