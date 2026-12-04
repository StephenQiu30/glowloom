import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, it, jest } from "@jest/globals";
import { mockFn, resetTestMocks } from "../../../test-mocks";

const readLogs = mockFn();
const readAudit = mockFn();
const changeInvestigation = mockFn();
let role = "platform_admin";
const session = () => ({
  actor: { id: "reader", revision: "1", platform_role: role },
  session_id: "session",
});

jest.doMock("@/components/auth/session", () => ({
  useSession: session,
  useOptionalSession: session,
  SessionGate: ({
    children,
    admin,
  }: {
    children: React.ReactNode;
    admin?: boolean;
  }) => (admin && role !== "platform_admin" ? <p>无权访问</p> : children),
}));
jest.doMock("@/api/logCenter", () => ({
  readLogCenter: readLogs,
  changeLogInvestigation: changeInvestigation,
}));
jest.doMock("@/api/identity", () => ({ getPlatformSecurityEvents: readAudit }));

const { LogCenter } =
  require("@/app/admin/logs/log-center") as typeof import("@/app/admin/logs/log-center");

const now = "2026-12-04T10:00:00Z";
const issue: API.CenterIssue = {
  fingerprint: "issue-1",
  service: "backend",
  operation: "http.request",
  outcome: "error",
  first_at: now,
  last_at: now,
  attempts: 1,
  tasks: 1,
  events: 2,
  revision: 1,
  state: "new",
};
const page: API.CenterPage = {
  role: "platform",
  environment: "local",
  from: now,
  to: now,
  retained_from: now,
  issues: [issue],
  events: [],
  sources: [],
};

beforeEach(() => {
  role = "platform_admin";
  readLogs.mockResolvedValue(page);
  readAudit.mockResolvedValue({ items: [], next_cursor: "" });
});
afterEach(() => {
  cleanup();
  resetTestMocks();
  window.history.replaceState(null, "", "/");
});

function choose(name: string) {
  fireEvent.mouseDown(screen.getByRole("tab", { name }), {
    button: 0,
    ctrlKey: false,
  });
}

it("keeps audit and diagnostics in the admin log navigation and swaps the toolbar", async () => {
  render(<LogCenter initial={{}} />);
  expect(await screen.findByRole("table", { name: "待认领问题" })).toBeTruthy();
  expect(readAudit).not.toHaveBeenCalled();
  choose("审计日志");
  expect(await screen.findByRole("region", { name: "审计日志" })).toBeTruthy();
  expect(screen.getByRole("group", { name: "审计工具栏" })).toBeTruthy();
  expect(screen.queryByRole("group", { name: "日志服务工具栏" })).toBeNull();
  expect(screen.queryByRole("table", { name: "待认领问题" })).toBeNull();
  expect(new URLSearchParams(location.search).get("tab")).toBe("audit");
});

it("does not request audit data when a delegated reader opens an audit link", async () => {
  role = "member";
  readLogs.mockResolvedValue({ ...page, role: "oncall" });
  render(<LogCenter initial={{}} initialTab="audit" />);
  expect(await screen.findByText("没有匹配的可见事件。")).toBeTruthy();
  expect(screen.queryByRole("tab", { name: "审计日志" })).toBeNull();
  expect(screen.queryByRole("tab", { name: "运行诊断" })).toBeNull();
  expect(readAudit).not.toHaveBeenCalled();
});

it("uses the existing claim command and shows the refreshed row in its new status tab", async () => {
  readLogs.mockResolvedValueOnce(page).mockResolvedValue({
    ...page,
    issues: [{ ...issue, state: "investigating", revision: 2 }],
  });
  changeInvestigation.mockResolvedValue({});
  render(<LogCenter initial={{}} />);
  const waiting = await screen.findByRole("table", { name: "待认领问题" });
  fireEvent.click(within(waiting).getByRole("button", { name: "认领调查" }));
  expect(await screen.findByRole("table", { name: "处理中问题" })).toBeTruthy();
  expect(changeInvestigation).toHaveBeenCalledWith({
    group: issue.fingerprint,
    state: "investigating",
    revision: 1,
  });
  expect(screen.getByRole("button", { name: "提交恢复验证" })).toBeTruthy();
  choose("已恢复");
  expect(screen.getByText("此状态暂无问题")).toBeTruthy();
});
