import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  act,
} from "@testing-library/react";
import { SWRConfig, unstable_serialize } from "swr";

import { afterEach, beforeEach, expect, it, jest } from "@jest/globals";

import { resetTestMocks, mockFn, mockedFunction } from "../../../test-mocks";

const state = (() => ({
  resolving: false,
  session: { actor: { id: "user-a" }, session_id: "session-a" } as {
    actor: { id: string };
    session_id: string;
  } | null,
}))();

jest.doMock("@/components/auth/session", () => ({
  useOptionalSession: () => state.session,
  useOptionalSessionStatus: () => ({ resolving: state.resolving }),
}));

jest.doMock("@/api/notifications", () => ({
  getNotificationSummary: mockFn(),
  getNotificationDisplay: mockFn(),
  getPublicAnnouncements: mockFn(),
  ackNotificationDisplay: mockFn(),
  validateNotificationDisplay: mockFn(),
  readAllNotifications: mockFn(),
}));

const { NotificationProvider } =
  require("@/components/notifications/notification-provider") as typeof import("@/components/notifications/notification-provider");
const { useNotificationCenter } =
  require("@/components/notifications/notification-center") as typeof import("@/components/notifications/notification-center");
const api =
  require("@/api/notifications") as typeof import("@/api/notifications");
const { RequestError, setCreationScope } =
  require("@/lib/request") as typeof import("@/lib/request");

const original = {
  data_epoch: "epoch-a",
  mailbox_version: "1",
  max_inbox_seq: "2",
  unread_count: 2,
};

function Probe() {
  const value = useNotificationCenter()!;
  return (
    <>
      <span data-testid="count">
        {value.summary?.unread_count ?? "unknown"}
      </span>
      <span data-testid="identity">{value.identity}</span>
      <button onClick={() => void value.readAll()}>全部已读</button>
      <button onClick={() => void value.refresh()}>刷新</button>
      <span>{value.readAllError ? "失败" : ""}</span>
    </>
  );
}
function tree() {
  return (
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
      <NotificationProvider>
        <Probe />
      </NotificationProvider>
    </SWRConfig>
  );
}
beforeEach(() => {
  state.resolving = false;
  state.session = { actor: { id: "user-a" }, session_id: "session-a" };
  mockedFunction(api.getNotificationSummary).mockResolvedValue(original);
  mockedFunction(api.getNotificationDisplay).mockResolvedValue({});
  mockedFunction(api.getPublicAnnouncements).mockResolvedValue({});
  mockedFunction(api.ackNotificationDisplay).mockResolvedValue(undefined);
});
afterEach(() => {
  cleanup();
  jest.useRealTimers();
  resetTestMocks();
});

it("会话续期期间不抢发公共公告，身份恢复后只读取账号公告", async () => {
  jest.useFakeTimers();
  state.session = null;
  state.resolving = true;
  const { rerender } = render(tree());
  act(() => setCreationScope("renewal-in-progress"));
  await act(async () => jest.advanceTimersByTime(30000));
  expect(api.getPublicAnnouncements).not.toHaveBeenCalled();
  expect(api.getNotificationDisplay).not.toHaveBeenCalled();
  state.session = { actor: { id: "user-a" }, session_id: "session-a" };
  state.resolving = false;
  rerender(tree());
  await act(async () => jest.advanceTimersByTime(0));
  expect(api.getNotificationDisplay).toHaveBeenCalledTimes(1);
  expect(api.getNotificationSummary).toHaveBeenCalledTimes(1);
  expect(api.getPublicAnnouncements).not.toHaveBeenCalled();
});

it("确认访客身份后才读取一次公共公告", async () => {
  state.session = null;
  state.resolving = true;
  const { rerender } = render(tree());
  expect(api.getPublicAnnouncements).not.toHaveBeenCalled();
  state.resolving = false;
  rerender(tree());
  await waitFor(() =>
    expect(api.getPublicAnnouncements).toHaveBeenCalledTimes(1),
  );
  expect(api.getPublicAnnouncements).toHaveBeenCalledWith({
    sessionRecovery: "never",
  });
  expect(api.getNotificationDisplay).not.toHaveBeenCalled();
  expect(api.getNotificationSummary).not.toHaveBeenCalled();
});

it("首次请求失败后，切换创作范围会自动恢复摘要和公告", async () => {
  mockedFunction(api.getNotificationSummary)
    .mockRejectedValueOnce(new Error("scope cancelled"))
    .mockResolvedValue(original);
  mockedFunction(api.getNotificationDisplay)
    .mockRejectedValueOnce(new Error("scope cancelled"))
    .mockResolvedValue({});
  render(tree());
  await waitFor(() =>
    expect(api.getNotificationSummary).toHaveBeenCalledTimes(1),
  );
  act(() => setCreationScope("notification-recovery-test"));
  await waitFor(() =>
    expect(screen.getByTestId("count").textContent).toBe("2"),
  );
  expect(api.getNotificationDisplay).toHaveBeenCalledTimes(2);
});

it("无效公告不会中断应用页面或通知摘要", async () => {
  mockedFunction(api.getNotificationDisplay).mockResolvedValue({
    banner: { id: "invalid-announcement", title: "无效公告" },
  });
  render(tree());
  await waitFor(() =>
    expect(screen.getByTestId("count").textContent).toBe("2"),
  );
  expect(api.getNotificationDisplay).toHaveBeenCalledTimes(1);
  expect(screen.queryByText("无效公告")).toBeNull();
});

it("暂时断网后的周期重试不被SWR错误缓存停止", async () => {
  jest.useFakeTimers();
  mockedFunction(api.getNotificationSummary)
    .mockRejectedValueOnce(new Error("network"))
    .mockResolvedValue(original);
  render(tree());
  await act(async () => jest.advanceTimersByTime(0));
  expect(screen.getByTestId("count").textContent).toBe("unknown");
  await act(async () => jest.advanceTimersByTime(30000));
  expect(screen.getByTestId("count").textContent).toBe("2");
});

it("一键已读使用点击时水位，迟到结果不覆盖新消息计数", async () => {
  let complete!: (value: API.NotificationSummary) => void;
  mockedFunction(api.readAllNotifications).mockImplementation(
    () =>
      new Promise((resolve) => {
        complete = resolve;
      }),
  );
  render(tree());
  await waitFor(() =>
    expect(screen.getByTestId("count").textContent).toBe("2"),
  );
  fireEvent.click(screen.getByRole("button", { name: "全部已读" }));
  expect(api.readAllNotifications).toHaveBeenCalledWith(
    expect.objectContaining({ data_epoch: "epoch-a", through_seq: "2" }),
  );
  mockedFunction(api.getNotificationSummary).mockResolvedValue({
    ...original,
    mailbox_version: "3",
    max_inbox_seq: "3",
    unread_count: 3,
  });
  fireEvent.click(screen.getByRole("button", { name: "刷新" }));
  await waitFor(() =>
    expect(screen.getByTestId("count").textContent).toBe("3"),
  );
  await act(async () =>
    complete({ ...original, mailbox_version: "2", unread_count: 0 }),
  );
  expect(screen.getByTestId("count").textContent).toBe("3");
});

it("失败保留未读数，重试保留原命令和水位", async () => {
  mockedFunction(api.readAllNotifications)
    .mockRejectedValueOnce(new Error("network"))
    .mockResolvedValueOnce({
      ...original,
      mailbox_version: "2",
      unread_count: 0,
    });
  render(tree());
  await waitFor(() =>
    expect(screen.getByTestId("count").textContent).toBe("2"),
  );
  fireEvent.click(screen.getByRole("button", { name: "全部已读" }));
  await screen.findByText("失败");
  expect(screen.getByTestId("count").textContent).toBe("2");
  fireEvent.click(screen.getByRole("button", { name: "全部已读" }));
  await waitFor(() =>
    expect(screen.getByTestId("count").textContent).toBe("0"),
  );
  expect(mockedFunction(api.readAllNotifications).mock.calls[0][0]).toEqual(
    mockedFunction(api.readAllNotifications).mock.calls[1][0],
  );
});

it("切换账号丢弃旧请求和私有摘要", async () => {
  let complete!: (value: API.NotificationSummary) => void;
  mockedFunction(api.readAllNotifications).mockImplementation(
    () =>
      new Promise((resolve) => {
        complete = resolve;
      }),
  );
  const { rerender } = render(tree());
  await waitFor(() =>
    expect(screen.getByTestId("count").textContent).toBe("2"),
  );
  fireEvent.click(screen.getByRole("button", { name: "全部已读" }));
  state.session = { actor: { id: "user-b" }, session_id: "session-b" };
  mockedFunction(api.getNotificationSummary).mockResolvedValue({
    ...original,
    data_epoch: "epoch-b",
    unread_count: 7,
  });
  rerender(tree());
  await waitFor(() =>
    expect(screen.getByTestId("count").textContent).toBe("7"),
  );
  await act(async () =>
    complete({ ...original, mailbox_version: "9", unread_count: 0 }),
  );
  expect(screen.getByTestId("count").textContent).toBe("7");
});

it("自动弹窗先取得服务端展示回执，抢占失败不显示", async () => {
  const popup = {
    id: "notice",
    revision: "1",
    title: "版本更新",
    body: "正文",
    placement: "modal",
    duration_seconds: 5,
    starts_at: new Date(Date.now() - 1000).toISOString(),
    ends_at: new Date(Date.now() + 60000).toISOString(),
    action_path: "",
    notification_id: "inbox",
  };
  mockedFunction(api.getNotificationDisplay).mockResolvedValue({ popup });
  mockedFunction(api.ackNotificationDisplay).mockRejectedValue(
    new Error("claimed"),
  );
  render(tree());
  await waitFor(() =>
    expect(api.ackNotificationDisplay).toHaveBeenCalledWith({
      announcement_id: "notice",
      revision: "1",
      kind: "shown",
    }),
  );
  expect(screen.queryByRole("dialog", { name: "版本更新" })).toBeNull();
});

it("空间切换中的本地409不会永久丢弃自动公告", async () => {
  jest.useFakeTimers();
  mockedFunction(api.getNotificationDisplay).mockResolvedValue({
    popup: {
      id: "notice",
      revision: "1",
      title: "版本更新",
      body: "正文",
      placement: "modal",
      duration_seconds: 5,
      starts_at: new Date(Date.now() - 1000).toISOString(),
      ends_at: new Date(Date.now() + 60000).toISOString(),
      action_path: "",
      notification_id: "",
    },
  });
  mockedFunction(api.ackNotificationDisplay)
    .mockRejectedValueOnce(new RequestError("scope_switch_pending", 409))
    .mockResolvedValue(undefined);
  mockedFunction(api.validateNotificationDisplay).mockResolvedValue({
    valid: true,
  });
  render(tree());
  await act(async () => jest.advanceTimersByTime(0));
  await act(async () => jest.advanceTimersByTime(0));
  expect(screen.queryByRole("dialog")).toBeNull();
  await act(async () => jest.advanceTimersByTime(5000));
  expect(screen.getByRole("dialog", { name: "版本更新" })).toBeTruthy();
  expect(api.ackNotificationDisplay).toHaveBeenCalledTimes(2);
});

it("从SWR缓存恢复的公告也会排队并重新验证，不依赖首次请求回调", async () => {
  const popup = {
    id: "cached",
    revision: "1",
    title: "缓存中的公告",
    body: "正文",
    placement: "modal",
    duration_seconds: 5,
    starts_at: new Date(Date.now() - 1000).toISOString(),
    ends_at: new Date(Date.now() + 60000).toISOString(),
    action_path: "",
    notification_id: "",
  };
  mockedFunction(api.getNotificationDisplay).mockImplementation(
    () => new Promise(() => {}),
  );
  mockedFunction(api.validateNotificationDisplay).mockResolvedValue({
    valid: true,
  });
  render(
    <SWRConfig
      value={{
        provider: () => new Map(),
        fallback: {
          [unstable_serialize(["notification-display", "user-a:session-a"])]: {
            popup,
          },
        },
      }}
    >
      <NotificationProvider>
        <Probe />
      </NotificationProvider>
    </SWRConfig>,
  );
  await screen.findByRole("dialog", { name: "缓存中的公告" });
  expect(api.validateNotificationDisplay).toHaveBeenCalledWith({
    id: "cached",
    revision: "1",
  });
});

it("当前弹窗关闭后不连续补弹期间到达的下一条候选", async () => {
  const popup = {
    id: "a",
    revision: "1",
    title: "公告A",
    body: "正文",
    placement: "modal",
    duration_seconds: 5,
    starts_at: new Date(Date.now() - 1000).toISOString(),
    ends_at: new Date(Date.now() + 60000).toISOString(),
    action_path: "",
    notification_id: "",
  };
  mockedFunction(api.getNotificationDisplay).mockResolvedValue({ popup });
  mockedFunction(api.validateNotificationDisplay).mockResolvedValue({
    valid: true,
  });
  render(tree());
  await screen.findByRole("dialog", { name: "公告A" });
  mockedFunction(api.getNotificationDisplay).mockResolvedValue({
    popup: { ...popup, id: "b", title: "公告B" },
  });
  fireEvent.click(screen.getByRole("button", { name: "刷新", hidden: true }));
  await waitFor(() =>
    expect(api.getNotificationDisplay).toHaveBeenCalledTimes(2),
  );
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(screen.queryByRole("dialog", { name: "公告B" })).toBeNull();
  expect(api.ackNotificationDisplay).toHaveBeenCalledTimes(1);
});

it("领取回执延迟期间刷新候选，仍展示原公告且不重复领取", async () => {
  const popup = {
    id: "a",
    revision: "1",
    title: "公告A",
    body: "正文",
    placement: "modal",
    duration_seconds: 5,
    starts_at: new Date(Date.now() - 1000).toISOString(),
    ends_at: new Date(Date.now() + 60000).toISOString(),
    action_path: "",
    notification_id: "",
  };
  let release!: () => void;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  mockedFunction(api.ackNotificationDisplay)
    .mockImplementationOnce(() => pending)
    .mockRejectedValueOnce(new RequestError("notification_conflict", 409));
  mockedFunction(api.getNotificationDisplay).mockResolvedValue({ popup });
  mockedFunction(api.validateNotificationDisplay).mockResolvedValue({
    valid: true,
  });
  render(tree());
  await waitFor(() =>
    expect(api.ackNotificationDisplay).toHaveBeenCalledTimes(1),
  );
  mockedFunction(api.getNotificationDisplay).mockResolvedValue({
    popup: { ...popup, id: "b", title: "公告B" },
  });
  fireEvent.click(screen.getByRole("button", { name: "刷新" }));
  await waitFor(() =>
    expect(api.getNotificationDisplay).toHaveBeenCalledTimes(2),
  );
  await act(async () => release());
  await screen.findByRole("dialog", { name: "公告A" });
  expect(api.ackNotificationDisplay).toHaveBeenCalledTimes(1);
});
