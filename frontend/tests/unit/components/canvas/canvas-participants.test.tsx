import type { CanvasActivity } from "@glowloom/canvas";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { Activity, createRef, StrictMode, Suspense } from "react";
import type { CanvasActivityControls } from "@/components/canvas-editor/lib/canvas-activities";
import { mutate, SWRConfig } from "swr";
import type { CanvasNodeData } from "@/components/canvas-editor/types/canvas";
import type { CanvasYjsLiveSession } from "@/components/canvas/yjs-live-session";
import type { YjsPeer } from "@/components/canvas/canvas-live-packet";

import { afterEach, beforeEach, expect, it, jest } from "@jest/globals";

import { mockFn } from "../../../test-mocks";

const mocks = (() => ({
  list: mockFn(),
  avatar: mockFn(),
  ownAvatar: mockFn(),
  spaces: [{ id: "scope", team_id: "team" }],
  session: {
    actor: { id: "a", display_name: "真实甲", avatar_asset_id: "" },
    session_id: "session-a",
  },
}))();

jest.doMock("@/components/auth/session", () => ({
  useOptionalSession: () => mocks.session,
}));

jest.doMock("@/components/spaces/space-context", () => ({
  useSpace: () => ({ spaces: mocks.spaces }),
}));

jest.doMock("@/api/identity", () => ({
  listTeamMembers: mocks.list,
  teamMemberAvatar: mocks.avatar,
}));

jest.doMock("@/api/media", () => ({ getMyAvatar: mocks.ownAvatar }));

const { CanvasParticipants, participantUserIDs } =
  require("@/components/canvas-editor/canvas-participants.tsx") as typeof import("@/components/canvas-editor/canvas-participants.tsx");

const { YjsPresence } =
  require("@/components/canvas-editor/yjs-presence.tsx") as typeof import("@/components/canvas-editor/yjs-presence.tsx");

let peers: YjsPeer[];
let localActivity: CanvasActivity | null = null;
const subscribers = new Set<() => void>();
const client = {
  subscribePresence: (fn: () => void) => {
    subscribers.add(fn);
    return () => subscribers.delete(fn);
  },
  getPresence: () => peers,
  getLocalActivity: () => localActivity,
} as unknown as CanvasYjsLiveSession;
function peer(actorId: string, clientId: string): YjsPeer {
  return { actorId, clientId, cursor: null, updatedAt: "" };
}
function view(connected = true) {
  return (
    <CanvasParticipants
      client={client}
      actorID="a"
      scopeID="scope"
      connected={connected}
    />
  );
}
function rosterTrigger() {
  return screen.getByRole("button", { name: /^查看 .* 位在线参与者$/ });
}
async function openRoster() {
  fireEvent.click(rosterTrigger());
  return screen.findByRole("dialog", { name: /^在线参与者/ });
}
beforeEach(() => {
  localActivity = null;
  jest.clearAllMocks();
  mocks.session = {
    actor: { id: "a", display_name: "真实甲", avatar_asset_id: "" },
    session_id: crypto.randomUUID(),
  };
  mocks.spaces = [{ id: "scope", team_id: "team" }];
  peers = [peer("a", "another-a"), peer("b", "b-1"), peer("b", "b-2")];
  mocks.list.mockResolvedValue({
    items: [
      { user_id: "a", display_name: "真实甲", avatar_asset_id: "" },
      { user_id: "b", display_name: "真实乙", avatar_asset_id: "avatar-b" },
    ],
  });
  mocks.avatar.mockResolvedValue({
    url: "/api/real-avatar",
    expires_at: new Date(Date.now() + 60000).toISOString(),
  });
});
afterEach(cleanup);
it("按用户合并多个连接并保持自己在前", () => {
  expect(participantUserIDs("a", peers)).toEqual(["a", "b"]);
  expect(
    participantUserIDs("a", [peer("c", "1"), peer("b", "2"), peer("c", "3")]),
  ).toEqual(["a", "b", "c"]);
});
it("普通成员使用授权目录读取真实姓名头像，光标更新不重复取资料", async () => {
  render(view());
  const trigger = rosterTrigger();
  await screen.findByTitle("真实乙");
  expect(
    screen.getByRole("button", { name: "查看 2 位在线参与者" }),
  ).toBeTruthy();
  expect(trigger.querySelector('[data-slot="avatar-group"]')).toBeTruthy();
  expect(trigger.querySelector("button")).toBeNull();
  await waitFor(() =>
    expect(mocks.avatar).toHaveBeenCalledWith({ id: "team", uid: "b" }),
  );
  fireEvent.click(trigger);
  const dialog = await screen.findByRole("dialog", { name: /^在线参与者/ });
  expect(within(dialog).getByText("真实乙")).toBeTruthy();
  expect(within(dialog).getAllByText("在线")).toHaveLength(2);
  act(() => {
    peers = peers.map((p) => ({ ...p, cursor: { x: 2, y: 4 } }));
    subscribers.forEach((fn) => fn());
  });
  expect(mocks.list).toHaveBeenCalledTimes(1);
  expect(mocks.avatar).toHaveBeenCalledTimes(1);
  fireEvent.keyDown(dialog, { key: "Escape" });
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  await waitFor(() => expect(document.activeElement).toBe(trigger));
});
it("显示三人及溢出数量，点击可查看全部，离开后立即更新", async () => {
  peers = [peer("b", "1"), peer("c", "2"), peer("d", "3"), peer("e", "4")];
  mocks.list.mockResolvedValue({
    items: ["a", "b", "c", "d", "e"].map((id) => ({
      user_id: id,
      display_name: `用户${id}`,
      avatar_asset_id: "",
    })),
  });
  render(view());
  await screen.findByTitle("用户b");
  expect(screen.getByText("+2")).toBeTruthy();
  await openRoster();
  const list = await screen.findByRole("dialog", { name: /^在线参与者/ });
  expect(within(list).getAllByRole("listitem")).toHaveLength(5);
  act(() => {
    peers = [peer("b", "1")];
    subscribers.forEach((fn) => fn());
  });
  expect(
    screen.getByRole("button", { name: "查看 2 位在线参与者" }),
  ).toBeTruthy();
  expect(screen.queryByText("+2")).toBeNull();
});
it("紧凑头像入口打开名单，并区分实际编辑、只读和席位", async () => {
  peers = [{ ...peer("b", "b-1"), writable: false }];
  localActivity = { kind: "edit", nodeIds: ["scene"] };
  render(
    <CanvasParticipants
      client={client}
      actorID="a"
      scopeID="scope"
      connected
      compact
      showSelf={false}
      writable
      editorCapacity={{ count: 1, limit: 8, waiting: false }}
    />,
  );
  await screen.findByTitle("真实乙");
  expect(screen.queryByTitle("真实甲")).toBeNull();
  const roster = await openRoster();
  expect(roster.getAttribute("data-slot")).toBe("sheet-content");
  expect(within(roster).getByText("项目编辑席位 1 / 8")).toBeTruthy();
  expect(within(roster).getByText("真实甲（你）")).toBeTruthy();
  expect(within(roster).getByText("正在编辑")).toBeTruthy();
  expect(within(roster).getByText("只读在线")).toBeTruthy();
});

it("光标消失和重新挂载不触发目录查询，只有参与者变化才加载新名单", async () => {
  const presence = (id: string, visible: boolean) => {
    peers = [
      {
        ...peer(id, id),
        writable: true,
        cursor: visible ? { x: 20, y: 30 } : null,
      },
    ];
    subscribers.forEach((fn) => fn());
  };
  presence("b", true);
  render(
    <SWRConfig value={{ dedupingInterval: 0 }}>
      <YjsPresence
        client={client}
        actorID="a"
        scopeID="scope"
        nodes={new Map()}
        bounds={{ left: 0, top: 0, right: 500, bottom: 500 }}
      />
    </SWRConfig>,
  );
  await screen.findByText("真实乙");
  expect(mocks.list).toHaveBeenCalledTimes(1);
  act(() => presence("b", false));
  expect(screen.queryByText("真实乙")).toBeNull();
  await act(async () => {
    await new Promise(requestAnimationFrame);
  });
  act(() => presence("b", true));
  await act(async () => {
    await new Promise(requestAnimationFrame);
  });
  await screen.findByText("真实乙");
  expect(mocks.list).toHaveBeenCalledTimes(1);
  mocks.list.mockResolvedValue({
    items: [{ user_id: "c", display_name: "真实丙", avatar_asset_id: "" }],
  });
  act(() => presence("c", true));
  await screen.findByText("真实丙");
  expect(mocks.list).toHaveBeenCalledTimes(2);
});
it("断线不把旧参与者当作在线", async () => {
  const mounted = render(view());
  await screen.findByTitle("真实乙");
  mounted.rerender(view(false));
  expect(
    screen.queryByRole("button", { name: "查看 2 位在线参与者" }),
  ).toBeNull();
  expect(screen.getByRole("status").textContent).toContain("在线状态未知");
});
it("目录分页查找在线用户，并且不展示邮箱或原始ID", async () => {
  mocks.list
    .mockResolvedValueOnce({ items: [], next_cursor: "next" })
    .mockResolvedValueOnce({
      items: [
        {
          user_id: "b",
          display_name: "乙分页",
          email: "private@example.test",
          avatar_asset_id: "",
        },
      ],
    });
  render(view());
  await openRoster();
  expect(mocks.list).toHaveBeenLastCalledWith({
    id: "team",
    limit: 100,
    status: "active",
    cursor: "next",
  });
  expect(screen.queryByText("private@example.test")).toBeNull();
});
it("读取失败显示默认头像和正文重试，重试后恢复真实信息", async () => {
  mocks.list.mockRejectedValueOnce(new Error("denied"));
  render(view());
  await openRoster();
  const alert = await screen.findByRole("alert");
  expect(alert.textContent).toContain("暂时无法读取参与者信息");
  fireEvent.click(screen.getByRole("button", { name: "重新读取" }));
  await screen.findByTitle("真实乙");
  expect(screen.queryByRole("alert")).toBeNull();
});

it("strict lifecycle and reconnect preserve the participant cache and interactive details", async () => {
  const mounted = render(<StrictMode>{view()}</StrictMode>);
  await screen.findByTitle("真实乙");
  mounted.rerender(<StrictMode>{view(false)}</StrictMode>);
  mounted.rerender(<StrictMode>{view()}</StrictMode>);
  await openRoster();
  expect(
    await screen.findByRole("dialog", { name: /^在线参与者/ }),
  ).toBeTruthy();
});

it("Activity hide/reveal retains a usable SWR lifecycle", async () => {
  const mounted = render(<Activity mode="visible">{view()}</Activity>);
  await screen.findByTitle("真实乙");
  mounted.rerender(<Activity mode="hidden">{view()}</Activity>);
  mounted.rerender(<Activity mode="visible">{view()}</Activity>);
  await openRoster();
  expect(
    await screen.findByRole("dialog", { name: /^在线参与者/ }),
  ).toBeTruthy();
});

it("Suspense hide/reveal restores interactive participants without a disposed provider", async () => {
  let suspended = false;
  const pending = new Promise<never>(() => {});
  function Content() {
    if (suspended) throw pending;
    return view();
  }
  const mounted = render(
    <Suspense fallback={<p>loading</p>}>
      <Content />
    </Suspense>,
  );
  await screen.findByTitle("真实乙");
  suspended = true;
  mounted.rerender(
    <Suspense fallback={<p>loading</p>}>
      <Content />
    </Suspense>,
  );
  expect(screen.getByText("loading")).toBeTruthy();
  suspended = false;
  mounted.rerender(
    <Suspense fallback={<p>loading</p>}>
      <Content />
    </Suspense>,
  );
  await openRoster();
  expect(
    await screen.findByRole("dialog", { name: /^在线参与者/ }),
  ).toBeTruthy();
});

it("a new session cannot display cached profiles or a late response from the old session", async () => {
  let finishOld!: (value: unknown) => void;
  mocks.list.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finishOld = resolve;
      }),
  );
  const mounted = render(view());
  await waitFor(() => expect(mocks.list).toHaveBeenCalledTimes(1));
  mocks.session = { ...mocks.session, session_id: "replacement-session" };
  mocks.list.mockResolvedValue({
    items: [{ user_id: "b", display_name: "新会话乙", avatar_asset_id: "" }],
  });
  mounted.rerender(view());
  await screen.findByTitle("新会话乙");
  await act(async () =>
    finishOld({
      items: [
        {
          user_id: "b",
          display_name: "旧私有姓名",
          avatar_asset_id: "old-avatar",
        },
      ],
    }),
  );
  expect(screen.queryByTitle("旧私有姓名")).toBeNull();
  expect(screen.getByTitle("新会话乙")).toBeTruthy();
  expect(mocks.avatar).not.toHaveBeenCalled();
});

it("scope and actor changes do not expose cached names or avatar requests", async () => {
  const mounted = render(view());
  await screen.findByTitle("真实乙");
  let finishNew!: (value: unknown) => void;
  mocks.list.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finishNew = resolve;
      }),
  );
  mocks.spaces = [{ id: "new-scope", team_id: "new-team" }];
  mocks.session = {
    ...mocks.session,
    actor: { id: "z", display_name: "新用户", avatar_asset_id: "" },
  };
  mounted.rerender(
    <CanvasParticipants
      client={client}
      actorID="z"
      scopeID="new-scope"
      connected
    />,
  );
  expect(screen.queryByTitle("真实乙")).toBeNull();
  expect(screen.queryByTitle("真实甲")).toBeNull();
  await act(async () =>
    finishNew({
      items: [{ user_id: "b", display_name: "新空间乙", avatar_asset_id: "" }],
    }),
  );
  await screen.findByTitle("新空间乙");
  expect(mocks.list).toHaveBeenLastCalledWith({
    id: "new-team",
    limit: 100,
    status: "active",
    cursor: undefined,
  });
});

it("permission failure during revalidation removes readable cached collaborator details", async () => {
  render(view());
  const trigger = rosterTrigger();
  await screen.findByTitle("真实乙");
  fireEvent.click(trigger);
  expect(
    within(
      await screen.findByRole("dialog", { name: /^在线参与者/ }),
    ).getByText("真实乙"),
  ).toBeTruthy();
  mocks.list.mockRejectedValue(new Error("forbidden"));
  await act(async () => {
    await mutate(
      (key) =>
        Array.isArray(key) &&
        key[0] === "canvas-participants" &&
        key.includes(mocks.session.session_id),
    );
  });
  expect(screen.queryByTitle("真实乙")).toBeNull();
  expect(screen.queryByText("真实乙")).toBeNull();
  expect(screen.getByRole("alert").textContent).toContain(
    "暂时无法读取参与者信息",
  );
});

it("the same avatar identity is fetched anew in a different session", async () => {
  const mounted = render(view());
  await screen.findByTitle("真实乙");
  await waitFor(() => expect(mocks.avatar).toHaveBeenCalledTimes(1));
  mocks.session = { ...mocks.session, session_id: "another-session" };
  mounted.rerender(view());
  await screen.findByTitle("真实乙");
  await waitFor(() => expect(mocks.avatar).toHaveBeenCalledTimes(2));
  expect(mocks.list).toHaveBeenCalledTimes(2);
});

it("a scope-only switch cannot reuse the same actor and session's old private directory", async () => {
  const mounted = render(view());
  await screen.findByTitle("真实乙");
  let finish!: (value: unknown) => void;
  mocks.list.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  mocks.spaces = [{ id: "second-scope", team_id: "second-team" }];
  mounted.rerender(
    <CanvasParticipants
      client={client}
      actorID="a"
      scopeID="second-scope"
      connected
    />,
  );
  expect(screen.queryByTitle("真实乙")).toBeNull();
  await act(async () =>
    finish({
      items: [
        { user_id: "b", display_name: "其他空间成员", avatar_asset_id: "" },
      ],
    }),
  );
  await screen.findByTitle("其他空间成员");
  expect(mocks.list).toHaveBeenCalledTimes(2);
});

it("a request resolving while Activity is hidden can be revealed and opened safely", async () => {
  let finish!: (value: unknown) => void;
  mocks.list.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const mounted = render(<Activity mode="visible">{view()}</Activity>);
  await waitFor(() => expect(mocks.list).toHaveBeenCalledTimes(1));
  mounted.rerender(<Activity mode="hidden">{view()}</Activity>);
  await act(async () =>
    finish({
      items: [
        { user_id: "b", display_name: "隐藏期间就绪", avatar_asset_id: "" },
      ],
    }),
  );
  mounted.rerender(<Activity mode="visible">{view()}</Activity>);
  await openRoster();
  expect(
    within(
      await screen.findByRole("dialog", { name: /^在线参与者/ }),
    ).getByText("隐藏期间就绪"),
  ).toBeTruthy();
});

it("成员面板可定位当前目标，动作标签贴着节点，实际指针独立移动", async () => {
  const node: CanvasNodeData = {
    id: "scene",
    type: "text",
    title: "分镜",
    position: { x: 100, y: 100 },
    width: 200,
    height: 100,
  };
  peers = [
    {
      ...peer("b", "b-1"),
      writable: true,
      cursor: { x: 5, y: 10 },
      activity: { kind: "edit", nodeIds: [node.id] },
    },
    {
      ...peer("13", "c-1"),
      writable: true,
      cursor: { x: 20, y: 30 },
    },
  ];
  mocks.list.mockResolvedValue({
    items: [
      { user_id: "b", display_name: "真实乙", avatar_asset_id: "" },
      { user_id: "13", display_name: "真实丙", avatar_asset_id: "" },
    ],
  });
  const locate = mockFn();
  const { container } = render(
    <>
      <CanvasParticipants
        actorID="a"
        scopeID="scope"
        client={client}
        connected
        nodes={new Map([[node.id, node]])}
        onLocate={locate}
      />
      <YjsPresence
        client={client}
        actorID="a"
        scopeID="scope"
        nodes={new Map([[node.id, node]])}
        bounds={{ left: 0, top: 0, right: 500, bottom: 500 }}
      />
    </>,
  );
  const caption = "真实乙 · 正在编辑 · 分镜";
  const pointer = (label: HTMLElement) =>
    label.closest("[data-canvas-collaborator-pointer]");
  const anchor = (label: HTMLElement) =>
    label.closest<HTMLElement>("[data-canvas-activity-anchor]");
  expect(anchor(await screen.findByText(caption))?.style.left).toBe("100px");
  const badge = screen
    .getByText(caption)
    .closest<HTMLElement>('[data-slot="badge"]');
  expect(Number.parseFloat(badge!.style.top)).toBeGreaterThan(node.height);
  const active = container.querySelector(
    '[data-canvas-collaborator-pointer="b-1"]',
  );
  expect(active?.parentElement?.style.left).toBe("5px");
  const other = pointer(await screen.findByText("真实丙"));
  expect(
    [
      active?.querySelector("svg")?.style.color,
      other?.querySelector("svg")?.style.color,
    ].sort(),
  ).toEqual(["var(--canvas-presence-3)", "var(--canvas-presence-4)"]);

  await openRoster();
  const details = await screen.findByRole("dialog", { name: /^在线参与者/ });
  expect(within(details).getByText("正在编辑")).toBeTruthy();
  expect(within(details).getByText("分镜")).toBeTruthy();
  fireEvent.click(
    within(details).getByRole("button", { name: /定位到真实乙的分镜/ }),
  );
  expect(locate).toHaveBeenCalledWith("b-1");
  expect(screen.queryByRole("dialog")).toBeNull();

  act(() => {
    peers = peers.map((p) => (p.actorId === "b" ? { ...p, cursor: null } : p));
    subscribers.forEach((fn) => fn());
  });
  expect(anchor(screen.getByText(caption))?.style.left).toBe("100px");
  act(() => {
    peers = peers.map((p) =>
      p.actorId === "b" ? { ...p, activity: undefined } : p,
    );
    subscribers.forEach((fn) => fn());
  });
  expect(screen.queryByText(caption)).toBeNull();
});

it.each([
  { x: 10, zoom: 2, left: "408px", transform: "" },
  { x: 520, zoom: 1, left: "-8px", transform: "translateX(-100%)" },
  { x: 500, zoom: 0.5, left: "108px", transform: "" },
])(
  "缩放 $zoom 倍时编辑标签避开节点标题和生成状态",
  async ({ x, zoom, left, transform }) => {
    const node: CanvasNodeData = {
      id: "scene",
      type: "text",
      title: "分镜",
      position: { x, y: 120 },
      width: 200,
      height: 100,
    };
    peers = [
      {
        ...peer("b", "b-1"),
        writable: true,
        activity: { kind: "edit", nodeIds: [node.id] },
      },
    ];
    mocks.list.mockResolvedValue({
      items: [{ user_id: "b", display_name: "同伴", avatar_asset_id: "" }],
    });
    render(
      <YjsPresence
        client={client}
        actorID="a"
        scopeID="scope"
        nodes={new Map([[node.id, node]])}
        bounds={{ left: 0, top: 0, right: 800 / zoom, bottom: 600 / zoom }}
        zoom={zoom}
      />,
    );
    const label = await screen.findByText("同伴 · 正在编辑 · 分镜");
    const badge = label.closest<HTMLElement>('[data-slot="badge"]');
    expect(badge?.style.left).toBe(left);
    expect(badge?.style.transform).toBe(transform);
    expect(badge?.style.top).toBe("4px");
  },
);

it("同伴姓名让开居中排队状态，指针不漂移，任务完成后恢复", async () => {
  const node: CanvasNodeData = {
    id: "scene",
    type: "text",
    title: "分镜",
    position: { x: 100, y: 100 },
    width: 240,
    height: 150,
  };
  peers = [{ ...peer("b", "b-1"), cursor: { x: 180, y: 155 } }];
  mocks.list.mockResolvedValue({
    items: [{ user_id: "b", display_name: "同伴", avatar_asset_id: "" }],
  });
  const overlay = (tasks: Record<string, string>) => (
    <YjsPresence
      client={client}
      actorID="a"
      scopeID="scope"
      nodes={new Map([[node.id, node]])}
      bounds={{ left: 0, top: 0, right: 800, bottom: 600 }}
      tasks={tasks}
    />
  );
  const { rerender } = render(overlay({ scene: "pending" }));
  const label = await screen.findByText("同伴");
  const pointer = label.closest<HTMLElement>(
    "[data-canvas-collaborator-pointer]",
  );
  const badge = label.closest<HTMLElement>('[data-slot="badge"]');
  expect(pointer?.parentElement?.style.top).toBe("155px");
  expect(badge?.style.top).toBe("-24px");
  rerender(overlay({}));
  expect(badge?.style.top).toBe("0px");
});

it("在共同操作的节点旁只显示一条提示，指针保持真实位置", async () => {
  const node: CanvasNodeData = {
    id: "scene",
    type: "text",
    title: "分镜",
    position: { x: 100, y: 100 },
    width: 200,
    height: 100,
  };
  const otherNode = { ...node, id: "notes", position: { x: 100, y: 250 } };
  peers = [
    {
      ...peer("b", "b-1"),
      writable: true,
      cursor: { x: 25, y: 40 },
      activity: { kind: "edit", nodeIds: [node.id] },
    },
  ];
  localActivity = { kind: "edit", nodeIds: [node.id] };
  const overlay = (nodes: CanvasNodeData[]) => (
    <div>
      <YjsPresence
        client={client}
        actorID="a"
        scopeID="scope"
        nodes={new Map(nodes.map((item) => [item.id, item]))}
        bounds={{ left: 0, top: 0, right: 700, bottom: 500 }}
      />
      {nodes.map((item) => (
        <div key={item.id} data-node-id={item.id} />
      ))}
    </div>
  );
  const { container, rerender } = render(overlay([node, otherNode]));
  const label = await screen.findByText("你、真实乙 · 同时操作");
  const anchor = label.closest<HTMLElement>("[data-canvas-shared-activity]");
  expect(anchor?.dataset.canvasSharedActivity).toBe(node.id);
  expect(anchor?.style.right).toBe("4px");
  expect(anchor?.style.top).toBe("4px");
  expect(anchor?.parentElement?.dataset.nodeId).toBe(node.id);
  const pointer = container.querySelector("[data-canvas-collaborator-pointer]");
  expect(pointer?.parentElement?.style.left).toBe("25px");
  expect(pointer?.querySelector('[data-slot="badge"]')).toBeNull();

  act(() => {
    localActivity = { kind: "edit", nodeIds: [otherNode.id] };
    subscribers.forEach((fn) => fn());
  });
  expect(screen.queryByText(/同时操作/)).toBeNull();
  expect(screen.getByText("真实乙 · 正在编辑 · 分镜")).toBeTruthy();

  act(() => {
    localActivity = { kind: "edit", nodeIds: [node.id] };
    subscribers.forEach((fn) => fn());
  });
  rerender(overlay([otherNode]));
  expect(screen.queryByText(/同时操作/)).toBeNull();
});

it.each([
  { footerTop: 244, visibleLabels: 2 },
  { footerTop: 92, visibleLabels: 1 },
  { footerTop: 85, visibleLabels: 0 },
])(
  "fits $visibleLabels coincident cursor labels above the toolbar",
  async ({ footerTop, visibleLabels }) => {
    const cursor = { x: 198, y: 148 };
    peers = [
      { ...peer("b", "b-1"), writable: true, cursor },
      { ...peer("c", "c-1"), writable: true, cursor },
    ];
    mocks.list.mockResolvedValue({
      items: ["b", "c"].map((id) => ({
        user_id: id,
        display_name: `协作者${id}`,
        avatar_asset_id: "",
      })),
    });
    const rects = jest
      .spyOn(HTMLElement.prototype, "getBoundingClientRect")
      .mockImplementation(function (this: HTMLElement) {
        if (this.tagName === "HEADER") return new DOMRect(0, 0, 400, 60);
        if (this.tagName === "FOOTER")
          return new DOMRect(0, footerTop, 400, 300 - footerTop);
        return new DOMRect(0, 0, 400, 300);
      });
    try {
      const { container } = render(
        <section>
          <div data-canvas-viewport>
            <YjsPresence
              client={client}
              actorID="a"
              scopeID="scope"
              nodes={new Map()}
              bounds={{ left: 0, top: 0, right: 200, bottom: 150 }}
              zoom={2}
            />
          </div>
          <div data-canvas-controls>
            <header />
            <footer />
          </div>
        </section>,
      );
      if (visibleLabels > 0) await screen.findByText("协作者b");
      expect(
        container.querySelectorAll("[data-canvas-collaborator-pointer] svg"),
      ).toHaveLength(2);
      const labels = Array.from(
        container.querySelectorAll<HTMLElement>('[data-slot="badge"]'),
      );
      expect(labels).toHaveLength(visibleLabels);

      if (labels.length === 2) {
        expect(
          Math.abs(
            Number.parseFloat(labels[0].style.top) -
              Number.parseFloat(labels[1].style.top),
          ),
        ).toBeGreaterThanOrEqual(24);
      }
      for (const label of labels) {
        expect(label.style.left).toBe("-4px");
        expect(label.style.transform).toBe("translateX(-100%)");
        expect(
          cursor.y * 2 + Number.parseFloat(label.style.top) + 22,
        ).toBeLessThanOrEqual(footerTop - 4);
        expect(
          label.closest("[data-canvas-collaborator-pointer]")?.parentElement
            ?.style.left,
        ).toBe("198px");
      }
    } finally {
      rects.mockRestore();
    }
  },
);

it("移动预览只改变远端轮廓，取消后恢复已确认坐标", async () => {
  const node: CanvasNodeData = {
    id: "scene",
    type: "text",
    title: "分镜",
    position: { x: 10, y: 20 },
    width: 80,
    height: 80,
  };
  peers = [
    {
      ...peer("b", "b-1"),
      writable: true,
      activity: {
        kind: "move",
        nodeIds: [node.id],
        positions: [{ x: 150, y: 250 }],
      },
    },
  ];
  const { container } = render(
    <YjsPresence
      client={client}
      actorID="a"
      scopeID="scope"
      nodes={new Map([[node.id, node]])}
      bounds={{ left: 0, top: 0, right: 500, bottom: 500 }}
    />,
  );
  await screen.findByText("真实乙 · 正在移动 · 分镜");
  const outline = container.querySelector<HTMLElement>(
    "[data-canvas-peer-outline]",
  )!;
  expect(outline.style.transform).toBe("translate(150px, 250px)");
  expect(container.querySelector("[data-canvas-move-source]")).toBeTruthy();
  expect(node.position).toEqual({ x: 10, y: 20 });
  act(() => {
    peers = [{ ...peers[0], activity: { kind: "select", nodeIds: [node.id] } }];
    subscribers.forEach((fn) => fn());
  });
  expect(outline.style.transform).toBe("translate(10px, 20px)");
  expect(container.querySelector("[data-canvas-move-source]")).toBeNull();
});

it("只按需定位屏外活动，可返回原视图，不追踪光标或已离开的成员", async () => {
  const node: CanvasNodeData = {
    id: "far",
    title: "远景",
    type: "text",
    position: { x: 2500, y: 400 },
    width: 220,
    height: 120,
  };
  const controls = createRef<CanvasActivityControls>();
  const navigate = mockFn().mockReturnValue(true);
  const p = { ...peer("b", "b-1"), writable: true };
  const update = (value: YjsPeer[]) =>
    act(() => {
      peers = value;
      subscribers.forEach((fn) => fn());
    });
  peers = [{ ...p, activity: { kind: "select", nodeIds: [node.id] } }];
  render(
    <div data-canvas-viewport>
      <YjsPresence
        client={client}
        actorID="a"
        scopeID="scope"
        nodes={new Map([[node.id, node]])}
        bounds={{ left: -30, top: -40, right: 970, bottom: 760 }}
        zoom={0.75}
        controls={controls}
        navigate={navigate}
      />
    </div>,
  );
  expect(screen.queryByRole("button", { name: /定位/ })).toBeNull();
  update([{ ...p, activity: { kind: "edit", nodeIds: [node.id] } }]);
  const go = await screen.findByRole("button", { name: /定位到真实乙的远景/ });
  expect(navigate).not.toHaveBeenCalled();
  expect(controls.current?.blocked(new Set([node.id]), "geometry")).toBe(false);
  expect(controls.current?.blocked(new Set([node.id]), "delete")).toBe(true);
  fireEvent.click(go);
  expect(navigate).toHaveBeenCalledTimes(1);
  const v = navigate.mock.calls[0][0] as { x: number; y: number; k: number };
  expect(v.x + (node.position.x + 110) * v.k).toBeCloseTo(375);
  // The shared framing algorithm centers in the usable area between
  // the responsive header and the bottom dock.
  expect(v.k).toBe(1);
  expect(v.y + node.position.y * v.k).toBeGreaterThanOrEqual(96);
  expect(v.y + (node.position.y + node.height) * v.k).toBeLessThanOrEqual(
    600 - 64,
  );
  update([]);
  expect(screen.queryByRole("button", { name: /定位/ })).toBeNull();
  expect(controls.current?.blocked(new Set([node.id]), "delete")).toBe(false);
  controls.current?.locate("b-1");
  expect(navigate).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole("button", { name: "返回原视图" }));
  expect(navigate).toHaveBeenLastCalledWith({ x: 22.5, y: 30, k: 0.75 });
  expect(screen.queryByRole("button", { name: "返回原视图" })).toBeNull();
});
