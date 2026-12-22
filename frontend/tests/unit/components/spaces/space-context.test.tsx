import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { StrictMode, useState } from "react";
import { webcrypto } from "node:crypto";

import { afterEach, expect, it, jest } from "@jest/globals";

import {
  resetTestMocks,
  mockFn,
  mockedFunction,
  restoreGlobals,
  stubGlobal,
} from "../../../test-mocks";

const mocks = (() => ({
  clear: mockFn().mockResolvedValue(undefined),
  denied: () => {},
  actorID: "actor",
  sessionID: "session",
  replace: mockFn(),
  query: "",
}))();

jest.doMock("@/lib/request", () => ({
  ...jest.requireActual<typeof import("@/lib/request")>("@/lib/request"),
  request: mockFn(),
  subscribeScopeDenied: (fn: () => void) => {
    mocks.denied = fn;
    return () => {};
  },
}));

jest.doMock("next/navigation", () => ({
  useRouter: () => ({ replace: mocks.replace }),
  usePathname: () => window.location.pathname,
  useSearchParams: () => new URLSearchParams(mocks.query),
}));

jest.doMock("@/components/auth/session", () => ({
  useOptionalSession: () => ({
    session_id: mocks.sessionID,
    actor: { id: mocks.actorID, display_name: "美术组长" },
  }),
  clearPrivateResources: mocks.clear,
}));

const { render } =
  require("../../../feedback") as typeof import("../../../feedback");
const { SpaceContext, SpaceProvider, SpaceSwitcher, useSpace } =
  require("@/components/spaces/space-context") as typeof import("@/components/spaces/space-context");
const { clearSpacePreference, spacePreference } =
  require("@/components/spaces/space-preference") as typeof import("@/components/spaces/space-preference");
const { SidebarSpaceMenu } =
  require("@/components/spaces/sidebar-space-menu") as typeof import("@/components/spaces/sidebar-space-menu");
const { SidebarMenu, SidebarProvider } =
  require("@/components/ui/sidebar") as typeof import("@/components/ui/sidebar");
const { useSpaceSwitchGuard } =
  require("@/components/spaces/space-switch-guard") as typeof import("@/components/spaces/space-switch-guard");
const { CanvasLocationGate } =
  require("@/components/canvas/canvas-location-gate") as typeof import("@/components/canvas/canvas-location-gate");
const { getCreationScope, request, RequestError, setCreationScope } =
  require("@/lib/request") as typeof import("@/lib/request");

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
  restoreGlobals();
  clearSpacePreference();
  resetTestMocks();
  mocks.actorID = "actor";
  mocks.sessionID = "session";
  mocks.clear.mockResolvedValue(undefined);
  setCreationScope(null);
});
it("StrictMode 初始化、切换清除私有视图并拒绝失效团队选择", async () => {
  mockedFunction(request).mockResolvedValue({ items: [personal, team] });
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
  mockedFunction(request).mockResolvedValue({ items: [personal] });
  await chooseSpace("personal");
  await screen.findByText("personal");
  expect(mocks.clear).toHaveBeenCalled();
});
it("403 重新确认空间后只在真实成员丢失时回个人空间", async () => {
  let items = [personal, team];
  mockedFunction(request).mockImplementation(async () => ({ items }));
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
  mockedFunction(request).mockImplementation(async () => ({ items }));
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

it("返回团队页面时复查身份，权限未变时保留草稿，降为只读时清除原有编辑状态", async () => {
  let items = [personal, team];
  mockedFunction(request).mockImplementation(async () => ({ items }));
  render(
    <SpaceProvider>
      <Child />
    </SpaceProvider>,
  );
  await screen.findByLabelText("私有草稿");
  await chooseSpace("team");
  await screen.findByText("team");
  const draft = screen.getByLabelText("私有草稿");
  fireEvent.change(draft, { target: { value: "draft" } });
  const count = mockedFunction(request).mock.calls.length;
  await act(async () => {
    fireEvent.focus(window);
  });
  expect(request).toHaveBeenCalledTimes(count + 1);
  expect(screen.getByLabelText("私有草稿")).toBe(draft);
  expect(draft).toHaveProperty("value", "draft");
  items = [personal, { ...team, role: "viewer", writable: false }];
  await act(async () => {
    fireEvent.focus(window);
  });
  expect(screen.getByLabelText("私有草稿")).toHaveProperty("value", "");
  expect(screen.getByText("team")).toBeTruthy();
  items = [personal];
  await act(async () => {
    fireEvent.focus(window);
  });
  expect(screen.getByText("personal")).toBeTruthy();
  expect(getCreationScope()).toBe("personal");
});

it("仅在可见的团队页定期核对权限，切回标签页立即复查，离开团队停止检查", async () => {
  let items = [personal, team];
  mockedFunction(request).mockImplementation(async () => ({ items }));
  jest.useFakeTimers();
  const hidden = jest.spyOn(document, "hidden", "get").mockReturnValue(false);
  try {
    render(
      <SpaceProvider>
        <Child />
      </SpaceProvider>,
    );
    await screen.findByText("personal");
    const tick = () =>
      act(async () => {
        await jest.advanceTimersByTimeAsync(30_000);
      });
    await tick();
    expect(request).toHaveBeenCalledTimes(1);
    await chooseSpace("team");
    await screen.findByText("team");
    const draft = screen.getByLabelText("私有草稿");
    fireEvent.change(draft, { target: { value: "draft" } });
    hidden.mockReturnValue(true);
    await tick();
    expect(request).toHaveBeenCalledTimes(2);
    hidden.mockReturnValue(false);
    await act(async () => {
      fireEvent(document, new Event("visibilitychange"));
      fireEvent.focus(window);
    });
    expect(request).toHaveBeenCalledTimes(3);
    expect(draft).toHaveProperty("value", "draft");
    items = [personal, { ...team, role: "viewer", writable: false }];
    await tick();
    expect(screen.getByLabelText("私有草稿")).toHaveProperty("value", "");
    expect(getCreationScope()).toBe("team");
    items = [personal];
    await tick();
    expect(getCreationScope()).toBe("personal");
    await tick();
    expect(request).toHaveBeenCalledTimes(5);
  } finally {
    hidden.mockRestore();
    jest.useRealTimers();
  }
});

const tabKey = "glowloom.team-space.v1";
const lastTeam = { ...team, id: "ba28c6df-f9aa-4edb-8f44-b7e28e2331c3" };

async function reloadAfterTeamSelection() {
  stubGlobal("crypto", webcrypto);
  const login = mocks.actorID + ":" + mocks.sessionID;
  const preference = await spacePreference(login);
  preference.remember(lastTeam);
  const saved = sessionStorage.getItem(tabKey);
  expect(saved).toMatch(new RegExp("^[a-f0-9]{64}[.]" + lastTeam.id + "$"));
  // Recreate a fresh document's memory, retaining only the tab locator.
  clearSpacePreference();
  sessionStorage.setItem(tabKey, saved!);
}

it("刷新后等待最新授权再恢复团队，成员已降为只读时按新身份进入", async () => {
  await reloadAfterTeamSelection();
  const read = Promise.withResolvers<{ items: (typeof team)[] }>();
  mockedFunction(request).mockReturnValue(read.promise);
  function Selected() {
    const { selected } = useSpace();
    return <span>{selected?.role}</span>;
  }
  render(
    <SpaceProvider>
      <Selected />
    </SpaceProvider>,
  );
  await waitFor(() => expect(request).toHaveBeenCalledTimes(1));
  expect(getCreationScope()).toBeNull();
  expect(screen.queryByText("member")).toBeNull();
  read.resolve({
    items: [personal, { ...lastTeam, role: "viewer", writable: false }],
  });
  await screen.findByText("viewer");
  expect(getCreationScope()).toBe(lastTeam.id);
});

it("刷新后失去团队资格，移除定位、提示回个人且只查询空间", async () => {
  await reloadAfterTeamSelection();
  mockedFunction(request).mockResolvedValue({ items: [personal] });
  render(
    <SpaceProvider>
      <Child />
    </SpaceProvider>,
  );
  await screen.findByText("personal");
  await screen.findByText(/已返回个人空间/);
  expect(sessionStorage.getItem(tabKey)).toBeNull();
  expect(getCreationScope()).toBe(personal.id);
  expect(mockedFunction(request).mock.calls.map(([path]) => path)).toEqual([
    "/api/me/spaces",
  ]);
});

it("新登录不恢复同一账号上次选择，登出后迟到的结果不能再写回", async () => {
  await reloadAfterTeamSelection();
  mocks.sessionID = "later-session";
  mockedFunction(request).mockResolvedValue({ items: [personal, lastTeam] });
  render(
    <SpaceProvider>
      <Child />
    </SpaceProvider>,
  );
  await screen.findByText("personal");
  expect(sessionStorage.getItem(tabKey)).toBeNull();
  const old = await spacePreference("actor:later-session");
  clearSpacePreference();
  old.remember(lastTeam);
  expect(sessionStorage.getItem(tabKey)).toBeNull();
});

it("标签页禁止存储时仍可在页内切换，清除后不再恢复", async () => {
  const blocked = () => {
    throw new Error("storage disabled");
  };
  stubGlobal("sessionStorage", {
    getItem: blocked,
    setItem: blocked,
    removeItem: blocked,
  });
  const login = "actor:private";
  (await spacePreference(login)).remember(lastTeam);
  expect((await spacePreference(login)).id).toBe(lastTeam.id);
  clearSpacePreference();
  expect((await spacePreference(login)).id).toBeUndefined();
});

it("同一会话重挂保留已选团队，同账号重新登录或换账号先回个人空间", async () => {
  mockedFunction(request).mockResolvedValue({ items: [personal, team] });
  const tree = () => (
    <SpaceProvider>
      <Child />
    </SpaceProvider>
  );
  mocks.sessionID = "first-login";
  const first = render(tree());
  await screen.findByText("personal");
  await chooseSpace("team");
  await screen.findByText("team");
  first.unmount();
  const view = render(tree());
  await screen.findByText("team");
  fireEvent.change(screen.getByLabelText("私有草稿"), {
    target: { value: "上一轮登录时的草稿" },
  });
  setCreationScope(null);
  mocks.sessionID = "new-login";
  view.rerender(tree());
  expect(screen.queryByText("team")).toBeNull();
  await screen.findByText("personal");
  expect(screen.getByLabelText("私有草稿")).toHaveProperty("value", "");
  expect(getCreationScope()).toBe("personal");
  await chooseSpace("team");
  await screen.findByText("team");
  mocks.actorID = "other";
  view.rerender(tree());
  await screen.findByText("personal");
  expect(getCreationScope()).toBe("personal");
});

it("同账号首次建立空间及重新挂载不清除本地恢复分支", async () => {
  mockedFunction(request).mockResolvedValue({ items: [personal] });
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
  mockedFunction(request).mockResolvedValue({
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
  const count = mockedFunction(request).mock.calls.length;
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
  const select = mockFn();
  let reads = 0;
  mocks.query = `canvas_id=${canvas}`;
  mockedFunction(request).mockImplementation(async (url) => {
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
    expect(select).toHaveBeenCalledTimes(1);
    expect(select).toHaveBeenCalledWith(teamID);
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

it("侧栏以实际昵称显示个人空间，键盘退出空间菜单与创建对话框后恢复焦点", async () => {
  mockedFunction(request).mockResolvedValue({ items: [personal] });
  render(
    <SpaceProvider>
      <SidebarProvider>
        <SidebarMenu>
          <SidebarSpaceMenu allowTeamDialog />
        </SidebarMenu>
      </SidebarProvider>
    </SpaceProvider>,
  );
  const trigger = await screen.findByRole("button", {
    name: "切换空间，当前个人空间",
  });
  fireEvent.keyDown(trigger, { key: "ArrowDown" });
  const personalOption = await screen.findByRole("menuitemradio", {
    name: /美术组长，仅自己可见/,
  });
  expect(personalOption.getAttribute("aria-checked")).toBe("true");
  fireEvent.keyDown(personalOption, { key: "Escape" });
  await waitFor(() => expect(document.activeElement).toBe(trigger));

  fireEvent.keyDown(trigger, { key: "ArrowDown" });
  fireEvent.click(await screen.findByRole("menuitem", { name: "创建团队" }));
  const dialog = await screen.findByRole("dialog", { name: "创建团队" });
  const name = within(dialog).getByRole("textbox", { name: "团队名称" });
  await waitFor(() => expect(document.activeElement).toBe(name));
  fireEvent.keyDown(name, { key: "Escape" });
  await waitFor(() => expect(document.activeElement).toBe(trigger));
  expect(request).toHaveBeenCalledTimes(1);
});

it("其他页面的侧栏查看团队使用链接，创建团队使用弹窗", async () => {
  mockedFunction(request).mockResolvedValue({ items: [personal, team] });
  render(
    <SpaceProvider>
      <SidebarProvider>
        <SidebarMenu>
          <SidebarSpaceMenu />
        </SidebarMenu>
      </SidebarProvider>
    </SpaceProvider>,
  );
  const trigger = await screen.findByRole("button", {
    name: "切换空间，当前个人空间",
  });
  fireEvent.keyDown(trigger, { key: "ArrowDown" });
  const manage = await screen.findByRole("menuitem", { name: "查看团队" });
  expect(manage.getAttribute("href")).toBe("/teams");
  expect(screen.queryByRole("dialog")).toBeNull();
  fireEvent.click(screen.getByRole("menuitem", { name: "创建团队" }));
  const dialog = await screen.findByRole("dialog", { name: "创建团队" });
  fireEvent.click(within(dialog).getByRole("button", { name: "取消" }));
  await waitFor(() => expect(document.activeElement).toBe(trigger));
});

it("从个人空间创建失败保留名称，重试沿用幂等键，成功后重新读取空间", async () => {
  const send = mockedFunction(request);
  send
    .mockResolvedValueOnce({ items: [personal] })
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValueOnce({ id: "team-id" })
    .mockResolvedValue({ items: [personal, team] });
  render(
    <SpaceProvider>
      <SidebarProvider>
        <SidebarMenu>
          <SidebarSpaceMenu />
        </SidebarMenu>
      </SidebarProvider>
    </SpaceProvider>,
  );
  fireEvent.keyDown(
    await screen.findByRole("button", { name: "切换空间，当前个人空间" }),
    { key: "ArrowDown" },
  );
  fireEvent.click(await screen.findByRole("menuitem", { name: "创建团队" }));
  const dialog = within(
    await screen.findByRole("dialog", { name: "创建团队" }),
  );
  const name = dialog.getByRole("textbox", {
    name: "团队名称",
  }) as HTMLInputElement;
  const submit = dialog.getByRole("button", {
    name: "创建团队",
  }) as HTMLButtonElement;
  fireEvent.change(name, { target: { value: " 星 " } });
  expect(submit.disabled).toBe(true);
  fireEvent.change(name, { target: { value: " 灯光组 " } });
  fireEvent.click(submit);
  await dialog.findByRole("alert");
  expect(name.value).toBe(" 灯光组 ");
  fireEvent.click(submit);
  const calls = () =>
    send.mock.calls.filter(
      ([url, opts]) => url === "/api/teams" && opts?.method === "POST",
    );
  await waitFor(() => expect(calls()).toHaveLength(2));
  const first = calls()[0][1];
  const second = calls()[1][1];
  expect(first?.headers?.["Idempotency-Key"]).toBeTruthy();
  expect(second?.headers?.["Idempotency-Key"]).toBe(
    first?.headers?.["Idempotency-Key"],
  );
  expect(second?.data).toEqual({ name: "灯光组" });
  await waitFor(() =>
    expect(
      send.mock.calls.filter(([url]) => url === "/api/me/spaces"),
    ).toHaveLength(2),
  );
});

it("侧栏切换等待草稿确认，继续编辑保留当前空间，确认后读取新的服务端范围", async () => {
  const teamEntry = { ...team, name: "灯光组", writable: false };
  mockedFunction(request).mockResolvedValue({ items: [personal, teamEntry] });
  function Editor() {
    useSpaceSwitchGuard(() => "unsent");
    return (
      <SidebarProvider>
        <SidebarMenu>
          <SidebarSpaceMenu />
        </SidebarMenu>
      </SidebarProvider>
    );
  }
  render(
    <SpaceProvider>
      <Editor />
    </SpaceProvider>,
  );
  const trigger = await screen.findByRole("button", {
    name: "切换空间，当前个人空间",
  });
  async function chooseTeam() {
    fireEvent.keyDown(trigger, { key: "ArrowDown" });
    fireEvent.click(
      await screen.findByRole("menuitemradio", { name: /灯光组，只读/ }),
    );
    return screen.findByRole("alertdialog", { name: "切换空间？" });
  }
  const dialog = await chooseTeam();
  fireEvent.click(within(dialog).getByRole("button", { name: "继续编辑" }));
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  expect(getCreationScope()).toBe(personal.id);
  expect(mocks.clear).not.toHaveBeenCalled();
  const confirmed = await chooseTeam();
  fireEvent.click(within(confirmed).getByRole("button", { name: "切换空间" }));
  await screen.findByRole("button", { name: "切换空间，当前灯光组" });
  expect(getCreationScope()).toBe(team.id);
  expect(mocks.clear).toHaveBeenCalledTimes(1);
  const teamTrigger = screen.getByRole("button", {
    name: "切换空间，当前灯光组",
  });
  fireEvent.keyDown(teamTrigger, { key: "ArrowDown" });
  await screen.findByRole("menuitem", { name: "查看团队" });
  expect(screen.queryByRole("menuitem", { name: "创建团队" })).toBeNull();
  fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
  mockedFunction(request).mockResolvedValue({ items: [personal] });
  act(() => mocks.denied());
  await screen.findByRole("button", { name: "切换空间，当前个人空间" });
  expect(screen.queryByRole("alertdialog")).toBeNull();
});

it("返回个人空间时同步平台建队开关，保留当前草稿", async () => {
  let open = true;
  mockedFunction(request).mockImplementation(async () => ({
    items: [personal],
    team_creation_enabled: open,
  }));
  function Policy() {
    const { teamCreationEnabled } = useSpace();
    return <div>{teamCreationEnabled ? "允许建队" : "关闭建队"}</div>;
  }
  render(
    <SpaceProvider>
      <Child />
      <Policy />
    </SpaceProvider>,
  );
  await screen.findByText("允许建队");
  const draft = screen.getByLabelText("私有草稿");
  fireEvent.change(draft, { target: { value: "draft" } });
  open = false;
  fireEvent.focus(window);
  await screen.findByText("关闭建队");
  expect(screen.getByLabelText("私有草稿")).toBe(draft);
  expect(draft).toHaveProperty("value", "draft");
  expect(getCreationScope()).toBe("personal");
});

it("建队时遇到平台关闭只显示一条提示，重新开放后保留名称并等待手动重试", async () => {
  const { CreateTeamForm } =
    require("@/components/teams/create-team-form") as typeof import("@/components/teams/create-team-form");
  let open = true;
  const send = mockedFunction(request);
  send.mockImplementation(async (url) => {
    if (url === "/api/teams") {
      open = false;
      mocks.denied();
      throw new RequestError("team_creation_closed", 403);
    }
    return { items: [personal], team_creation_enabled: open };
  });
  function Form() {
    const [pending, setPending] = useState(false);
    const { selected } = useSpace();
    return (
      selected && (
        <CreateTeamForm
          pending={pending}
          setPending={setPending}
          onCreated={mockFn()}
          onCancel={mockFn()}
        />
      )
    );
  }
  render(
    <SpaceProvider>
      <Form />
    </SpaceProvider>,
  );
  const input = await screen.findByRole("textbox", { name: "团队名称" });
  const submit = screen.getByRole("button", { name: "创建团队" });
  fireEvent.change(input, { target: { value: "春山影像组" } });
  fireEvent.click(submit);
  await screen.findByText("平台暂未开放团队创建。");
  expect(submit).toHaveProperty("disabled", true);
  expect(screen.queryByRole("alert")).toBeNull();
  open = true;
  fireEvent.focus(window);
  await waitFor(() => expect(submit).toHaveProperty("disabled", false));
  expect(input).toHaveProperty("value", "春山影像组");
  expect(screen.queryByText(/暂未开放/)).toBeNull();
  expect(send.mock.calls.filter(([url]) => url === "/api/teams")).toHaveLength(
    1,
  );
});
