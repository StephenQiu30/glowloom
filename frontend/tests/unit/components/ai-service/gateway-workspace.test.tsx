import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest,
} from "@jest/globals";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { SWRConfig } from "swr";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  mockFn,
  mockedFunction,
  resetTestMocks,
  restoreGlobals,
} from "../../../test-mocks";

import {
  gatewaySearch,
  trafficHref,
  dayRange,
  gatewayView,
  gatewayLinks,
} from "@/components/ai-service/gateway/navigation";
import { after, queryFor } from "@/components/ai-service/gateway/traffic-data";
import {
  currentSettings,
  validatePolicy,
} from "@/components/ai-service/gateway/route-settings";
const release = "ab126bb1-7baa-48b5-a332-2cf6b1c68424";
const secondary = "c3c00a3e-f101-4344-9887-ecd6d77c91af";
const requestID = "9442db06-b8c3-4b42-944a-3c17c53baadd";
const service: API.GatewayService = {
  model_id: requestID,
  code: "text-pro",
  name: "工作区对话",
  enabled: true,
  primary_member_id: release,
  configured: true,
  strategy: "capacity",
  max_attempts: 1,
  members: 1,
  eligible_members: 1,
  capability: "chat",
};
const query = gatewaySearch({});
jest.doMock("@/lib/request", () => ({
  ...jest.requireActual<typeof import("@/lib/request")>("@/lib/request"),
  request: mockFn(),
}));

const { GatewayWorkspace } =
  require("@/components/ai-service/gateway/workspace") as typeof import("@/components/ai-service/gateway/workspace");
const { configuration, recentOutcome } =
  require("@/components/ai-service/gateway/services") as typeof import("@/components/ai-service/gateway/services");
const { request, setCreationScope, getCreationScope } =
  require("@/lib/request") as typeof import("@/lib/request");

type RequestCall = { url: string; method: string; body?: unknown };

function renderWithSWR(ui: React.ReactElement) {
  return render(
    <TooltipProvider>
      <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
        {ui}
      </SWRConfig>
    </TooltipProvider>,
  );
}

describe("独立 AI 网关控制台", () => {
  let calls: RequestCall[];

  beforeEach(() => {
    calls = [];
    mockedFunction(request).mockReset();
  });

  afterEach(() => {
    cleanup();
    setCreationScope(null);
    restoreGlobals();
    resetTestMocks();
  });

  function stubRequests(
    handler: (url: string, method: string, body: unknown) => unknown,
  ) {
    mockedFunction(request).mockImplementation(async (url, config) => {
      const method = (config?.method ?? "GET").toUpperCase();
      const body = config?.data ?? config?.params;
      calls.push({ url, method, body });
      return handler(url, method, body);
    });
  }

  it("edits the execution group limit and confirms it with a new sample", async () => {
    let rpm = 240;
    stubRequests((url, method, body) => {
      if (url.endsWith("/services")) return [service];
      if (url.endsWith("/execution-limit") && method === "PUT") {
        rpm = (body as { rpm: number }).rpm;
        return { rpm };
      }
      if (url.endsWith("/diagnostics"))
        return {
          admittedMinute: 104,
          protection: { callerLimit: 600, executionLimit: rpm, resetMs: 30000 },
          circuits: [
            {
              target: "test",
              state: "open",
              lastChange: "2026-12-30T00:00:00Z",
            },
          ],
        };
      throw Error(url);
    });
    renderWithSWR(
      <GatewayWorkspace actorID="admin" view="services" query={query} />,
    );
    fireEvent.click(await screen.findByText(/调整执行限流/));
    expect(screen.getByText(/预计可试探/)).toBeTruthy();
    const input = screen.getByLabelText("每分钟请求数");
    fireEvent.change(input, { target: { value: "601" } });
    expect((screen.getByText("保存限额") as HTMLButtonElement).disabled).toBe(
      true,
    );
    fireEvent.change(input, { target: { value: "180" } });
    fireEvent.click(screen.getByText("保存限额"));
    expect(await screen.findByText(/每组 180 次/)).toBeTruthy();
    expect(calls.filter((c) => c.method === "PUT").map((c) => c.body)).toEqual([
      { rpm: 180 },
    ]);
  });
  it("stops recurring catalog checks when the supplier is unmounted", async () => {
    stubRequests((url) =>
      url.endsWith("/channels")
        ? { channels: [{ id: "one", name: "Alpha", enabled: true }] }
        : url.endsWith("/fetch-models")
          ? { source: "live", verified: true }
          : { presets: [] },
    );
    const view = renderWithSWR(
      <GatewayWorkspace actorID="admin" view="channels" query={query} />,
    );
    fireEvent.click(await screen.findByLabelText("探测供应商目录 Alpha"));
    const auto = await screen.findByLabelText("自动探活 Alpha");
    const runs = () => calls.filter((c) => c.method === "POST").length;
    jest.useFakeTimers();
    try {
      fireEvent.click(auto);
      await act(async () => {
        await jest.advanceTimersByTimeAsync(300000);
      });
      expect(runs()).toBe(2);
      view.unmount();
      await act(async () => {
        await jest.advanceTimersByTimeAsync(300000);
      });
      expect(runs()).toBe(2);
    } finally {
      jest.useRealTimers();
    }
  });
  it("probes the stored supplier without sending credentials or treating auth-only as live", async () => {
    stubRequests((url) =>
      url.endsWith("/channels")
        ? { channels: [{ id: "one", name: "Alpha", enabled: true }] }
        : url.endsWith("/fetch-models")
          ? { source: "auth_only" }
          : { presets: [] },
    );
    renderWithSWR(
      <GatewayWorkspace actorID="admin" view="channels" query={query} />,
    );
    fireEvent.click(await screen.findByLabelText("探测供应商目录 Alpha"));
    expect(await screen.findByText("不支持目录")).toBeTruthy();
    expect(calls.filter((c) => c.method === "POST").map((c) => c.body)).toEqual(
      [{ channel_id: "one" }],
    );
  });
  it("hides provider secrets and separates disabled providers without writing", async () => {
    stubRequests((url) =>
      url.endsWith("/channels")
        ? {
            channels: [
              {
                id: "one",
                name: "Alpha",
                enabled: true,
                base_url:
                  "https://user:private@example.test/path?secret=unsafe",
                credentials: [{ state: "active", key_last4: "8765" }],
              },
              { id: "two", name: "Beta", enabled: false },
            ],
          }
        : { presets: [] },
    );
    renderWithSWR(
      <GatewayWorkspace actorID="admin" view="channels" query={query} />,
    );
    expect(await screen.findByText("example.test")).toBeTruthy();
    expect(screen.queryByText(/8765|private|unsafe|Beta/)).toBeNull();
    fireEvent.click(screen.getByText("显示密钥尾号"));
    expect(screen.getByText(/••••8765/)).toBeTruthy();
    fireEvent.click(screen.getByText("隐藏密钥尾号"));
    fireEvent.click(screen.getByText(/已停用 1/));
    expect(screen.getByText("Beta")).toBeTruthy();
    expect(screen.queryByText(/8765/)).toBeNull();
    expect(calls.every((c) => c.method === "GET")).toBe(true);
  });
  it("maps old filters without echoing arbitrary link parameters or credentials", () => {
    const s = gatewaySearch({
      request: requestID,
      channel_id: secondary,
      model_code: "text-pro",
      key: "hidden",
      source: "sk-private",
      day: "2026-02-30",
      run_id: ["a", "b"],
    });
    expect(s).toEqual({
      filters: {
        request_id: requestID,
        channel_id: secondary,
        model: "text-pro",
      },
      ignored: true,
    });
    expect(trafficHref({ ...s.filters, model: "sk-fixture" })).toBe(
      "/admin/ai-gateway/requests?request_id=" +
        requestID +
        "&channel_id=" +
        secondary,
    );
    expect(gatewayLinks.map((x) => x.id)).toEqual([
      "requests",
      "services",
      "groups",
      "channels",
      "models",
      "usage",
    ]);
    expect(gatewayView(undefined)).toBe("requests");
    expect(gatewayView(["health"])).toBe("services");
    expect(gatewayView(["__proto__"])).toBeUndefined();
    expect(gatewayView(["services", "another"])).toBeUndefined();
    expect(dayRange("2026-12-31")).toEqual({
      since: "2026-12-30T16:00:00.000Z",
      until: "2026-12-31T16:00:00.000Z",
    });
    expect(dayRange("2026-02-29")).toEqual({});
  });
  it("pins the aggregate interval and both parts of the exclusive cursor", () => {
    const when = "2026-12-30T15:01:02.345678Z";
    const interval = dayRange("2026-12-30");
    const cursor = after({
      items: [{ id: requestID, updated_at: when }],
      summary: interval,
      has_more: true,
    });
    expect(queryFor({ origin: "sdk" }, false, 20, cursor!)).toEqual({
      origin: "sdk",
      limit: 20,
      window: "range",
      ...interval,
      before: when,
      before_id: requestID,
    });
    expect(
      queryFor({ grant_id: secondary }, false, 20, {}).window,
    ).toBeUndefined();
    expect(after({ has_more: false, items: [{}] })).toBeUndefined();
  });
  it("keeps duplicate credentials and unsigned members out of the route settings", () => {
    const settings = currentSettings({ service });
    expect(validatePolicy(settings, [])).toMatch(/失效/);
    const items = [release, secondary].map((member_id) => ({
      member_id,
      credential_id: "same",
      eligible: true,
    }));
    expect(validatePolicy(settings, items)).toBe("");
    settings.members.push({ ...settings.members[0], member_id: secondary });
    expect(validatePolicy(settings, items)).toMatch(/密钥/);
  });
  it("combines unavailable runtime and catalog in one retry", async () => {
    stubRequests(() => {
      throw Error("offline");
    });
    renderWithSWR(
      <GatewayWorkspace actorID="admin" view="services" query={query} />,
    );
    expect(await screen.findByText("服务目录和实时状态均不可用")).toBeTruthy();
    expect(screen.getAllByRole("button", { name: "重试" })).toHaveLength(1);
  });
  it("continues displaying the catalog on a diagnostic failure without marking readiness green", async () => {
    stubRequests((url) => {
      if (url.endsWith("/services")) return [service];
      throw new Error("unreachable");
    });
    renderWithSWR(
      <GatewayWorkspace actorID="admin" view="services" query={query} />,
    );
    expect(await screen.findByText("工作区对话")).toBeTruthy();
    expect(await screen.findByText(/无法读取网关实时状态/)).toBeTruthy();
    expect(screen.queryByText("就绪")).toBeNull();
    expect(calls.every((c) => c.method === "GET")).toBe(true);
  });
  it("keeps approval eligibility distinct from stale, missing and recent execution samples", () => {
    const degraded = {
      ...service,
      members: 2,
      preferred_priority: 0,
      available_priority: 10,
    };
    expect(configuration(degraded)).toBe("backup");
    expect(configuration({ ...degraded, eligible_members: 0 })).toBe("empty");
    expect(recentOutcome(degraded)).toBe("暂无样本");
    const sample = {
      ...degraded,
      sample_at: "2026-12-01T08:30:00Z",
      sample_result: "receipt",
    };
    expect(recentOutcome({ ...sample, sample_fresh: false })).toBe(
      "样本已过期",
    );
    expect(recentOutcome({ ...sample, sample_fresh: true })).toBe("已获回执");
    expect(
      recentOutcome({
        ...sample,
        sample_fresh: true,
        sample_result: "rejected",
        sample_failure: "provider_rate_limited",
      }),
    ).toBe("上游限流");
  });
  it("waits for a space and retires the previous application's editor and data on switch", async () => {
    stubRequests((url) => {
      if (url.endsWith("/services")) return [service];
      if (url.endsWith("/consumers"))
        return getCreationScope() === release
          ? [
              {
                name: "studio",
                grant_id: requestID,
                application_id: secondary,
                state: "active",
              },
            ]
          : [];
      if (url.endsWith("/protection/" + secondary))
        return {
          impact: { name: "studio", rpm_limit: 40 },
          caller_limit: 80,
          capacity: { total: 4, reserved: 1 },
          available: true,
        };
      throw Error(url);
    });
    renderWithSWR(
      <GatewayWorkspace
        actorID="admin"
        view="services"
        query={{ ...query, panel: "consumers" }}
      />,
    );
    expect(screen.getByText(/请选择创作空间/)).toBeTruthy();
    expect(calls.some((c) => c.url.endsWith("/consumers"))).toBe(false);
    act(() => setCreationScope(release));
    fireEvent.click(await screen.findByLabelText("配置 studio 的流量保护"));
    expect(await screen.findByLabelText("每分钟请求数")).toBeTruthy();
    act(() => setCreationScope(secondary));
    expect(screen.queryByLabelText("每分钟请求数")).toBeNull();
    expect(screen.queryByText("studio")).toBeNull();
    await waitFor(() =>
      expect(calls.filter((c) => c.url.endsWith("/consumers"))).toHaveLength(2),
    );
    expect(calls.every((c) => c.method === "GET")).toBe(true);
  });

  it("shows the shared limit and saves only current application settings", async () => {
    setCreationScope(release);
    let saved = false;
    stubRequests((url, method) => {
      if (url.endsWith("/services")) return [service];
      if (url.endsWith("/consumers"))
        return [
          {
            name: "studio",
            grant_id: requestID,
            application_id: secondary,
            model_code: "text-pro",
            state: "active",
            traffic_class: "interactive",
          },
        ];
      if (url.endsWith("/protection/" + secondary))
        return {
          impact: {
            name: "studio",
            active_grants: 3,
            services: 2,
            rpm_limit: saved ? 12 : 40,
            traffic_class: saved ? "batch" : "interactive",
          },
          caller_limit: 80,
          capacity: { total: 4, reserved: 1 },
          available: true,
        };
      if (url.endsWith("/protection") && method === "PUT") {
        saved = true;
        return { rpm_limit: 12, traffic_class: "batch" };
      }
      throw Error(url);
    });
    renderWithSWR(
      <GatewayWorkspace
        actorID="admin"
        view="services"
        query={{ ...query, panel: "consumers" }}
      />,
    );
    fireEvent.click(await screen.findByLabelText("配置 studio 的流量保护"));
    const input = await screen.findByLabelText("每分钟请求数");
    fireEvent.change(screen.getByLabelText("流量类别"), {
      target: { value: "batch" },
    });
    expect(screen.getByText(/3 份.*2 个服务/)).toBeTruthy();
    fireEvent.change(input, { target: { value: "81" } });
    const save = screen.getByText("保存流量设置") as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    fireEvent.change(input, { target: { value: "12" } });
    expect(calls.every((c) => c.method === "GET")).toBe(true);
    fireEvent.click(save);
    await waitFor(() =>
      expect(calls.filter((c) => c.method === "PUT")).toHaveLength(1),
    );
    expect(calls.find((c) => c.method === "PUT")?.body).toEqual({
      application_id: secondary,
      rpm_limit: 12,
      traffic_class: "batch",
    });
    expect(await screen.findByText(/批量 · 12 次/)).toBeTruthy();
    expect(screen.queryByText(/发布历史|载入旧版/)).toBeNull();
  });
  it("traces limited arrivals with zero dispatch and does not count an upstream 429 as admission rejection", async () => {
    const arrival = {
      id: requestID,
      instance: release,
      callerService: "integration",
      applicationId: secondary,
      trafficClass: "batch",
      httpStatus: 429,
      outcome: "limited",
      effectiveRpm: 10,
      protectionVersion: 2,
      retryAfterSeconds: 16,
    };
    stubRequests((url, _, body) => {
      if (url.endsWith("/services")) return [service];
      if (!url.endsWith("/diagnostics")) throw Error(url);
      if ((body as API.inspectGatewayParams).request_id)
        return { recent: [arrival], dispatches: [], journalAvailable: true };
      return {
        recent: [arrival],
        counts: [
          { httpStatus: 429, count: 1, outcome: "limited" },
          { httpStatus: 429, count: 4, outcome: "admitted" },
        ],
        journalAvailable: true,
        readiness: {
          ready: true,
          checks: [{ dependency: "redis", ok: true, durationMs: 4 }],
        },
      };
    });
    renderWithSWR(
      <GatewayWorkspace actorID="admin" view="services" query={query} />,
    );
    expect(
      (await screen.findByText("入口限流")).nextElementSibling?.textContent,
    ).toBe("1");
    fireEvent.click(screen.getByLabelText("查看实例与入口证据"));
    expect(await screen.findByText("可用 · 4 ms")).toBeTruthy();
    fireEvent.click(screen.getByText("入口 " + requestID.slice(0, 8)));
    expect(await screen.findByText("0 · 准入前拒绝")).toBeTruthy();
    expect(screen.getByText("拒绝时建议等待 16 秒")).toBeTruthy();
    expect(
      calls.some(
        (c) =>
          c.method === "GET" &&
          (c.body as API.inspectGatewayParams)?.request_id === requestID,
      ),
    ).toBe(true);
    expect(calls.every((c) => c.method === "GET")).toBe(true);
  });
  it("separates the target, upstream declaration and unresolved result without another model call", async () => {
    const row: API.GatewayTrafficRow = {
      id: requestID,
      origin: "sdk",
      consumer_name: "Studio app",
      stream: true,
      state: "unknown",
      model_code: "text-pro",
      release_id: release,
      hold_closed: false,
      attempts: [
        {
          id: secondary,
          channel_name: "A",
          state: "not_sent",
          proof_kind: "rejected",
          failure_code: "provider_rate_limited",
        },
        {
          id: release,
          channel_name: "B",
          state: "unknown",

          target_model: "vendor-text",
          response_model: "vendor-snapshot",
        },
      ],
    };
    stubRequests((url) =>
      url.endsWith("/traffic")
        ? {
            items: [row],
            summary: { requests: 1, settled: 0, uncertain: 1, rerouted: 1 },
          }
        : {
            dispatches: [
              {
                freezeId: requestID,
                attempts: [{ id: release, firstContentMs: 215 }],
              },
            ],
          },
    );
    renderWithSWR(
      <GatewayWorkspace actorID="admin" view="requests" query={query} />,
    );
    expect(await screen.findByText(/发送 vendor-text/)).toBeTruthy();
    await screen.findByText(/首内容 215 ms/);
    expect(screen.getByLabelText("当前请求路径").textContent).toMatch(
      /A.*上游限流.*B.*首内容 215 ms/,
    );
    expect(screen.getByText(/服务声明 vendor-snapshot/)).toBeTruthy();
    const metrics = screen.getByRole("button", { name: "请求指标" });
    expect(metrics.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(metrics);
    expect(screen.getByLabelText("请求概览")).toBeTruthy();
    fireEvent.click(metrics);
    expect(screen.queryByLabelText("请求概览")).toBeNull();
    fireEvent.click(screen.getByLabelText("查看请求 " + requestID.slice(0, 8)));
    expect(await screen.findByText(/请按原单和实际回执对账/)).toBeTruthy();
    expect(screen.getByText("持有中")).toBeTruthy();
    expect(await screen.findByText(/未找到该单的选择快照/)).toBeTruthy();
    expect(
      calls.every(
        (c) =>
          c.method === "GET" && /gateway\/(traffic|diagnostics)$/.test(c.url),
      ),
    ).toBe(true);
  });
  it("groups current accounts by channel and separates sampled retries from switches", async () => {
    const attempts = [
      { channel_id: "a", credential_id: release, member_release_id: release },
      { channel_id: "b", member_release_id: secondary },
    ];
    stubRequests((url) => {
      if (url.endsWith("/services")) return [service];
      if (url.endsWith("/services/" + requestID))
        return {
          service,
          members: [release, secondary].map((member_id) => ({
            member_id,
            priority: 0,
            preference: 100,
          })),
          reviewed: [release, secondary].map((member_id) => ({
            member_id,
            channel_id: "a",
            channel_name: "同一线路",
            credential_id: member_id,
            eligible: true,
          })),
        };
      if (url.endsWith("/preview"))
        return {
          entries: [
            {
              member: release,
              binding: "circuit_open",
              status: "excluded",
              share: 0,
            },
            { member: secondary, share: 1 },
          ],
        };
      if (url.endsWith("/diagnostics")) return {};
      if (url.endsWith("/traffic"))
        return {
          items: [
            { id: "one", model_id: requestID, attempts },
            {
              id: "two",
              model_id: requestID,
              attempts: [attempts[0], attempts[0]],
            },
            { id: "other", model_id: secondary, attempts },
          ],
        };
      throw Error(url);
    });
    renderWithSWR(
      <GatewayWorkspace
        actorID="admin"
        view="services"
        query={gatewaySearch({ service: requestID })}
      />,
    );
    expect(await screen.findByText("1 个成员熔断中")).toBeTruthy();
    expect(screen.getAllByText("同一线路")).toHaveLength(1);
    expect(screen.getAllByText("跨线路切换")).toHaveLength(1);
    expect(screen.getByText("同账号重试")).toBeTruthy();
  });

  it("creates a group with two provider models and edits it into an automatic group", async () => {
    let groups: API.RoutingGroup[] = [];
    stubRequests((url, method, body) => {
      if (url.endsWith("/services"))
        return [
          service,
          { ...service, model_id: secondary, code: "other/chat" },
        ];
      if (method === "POST" || method === "PUT") {
        groups = [body as API.RoutingGroup];
        return body;
      }
      return groups;
    });
    renderWithSWR(
      <GatewayWorkspace actorID="admin" view="groups" query={query} />,
    );
    fireEvent.click(await screen.findByText("新建路由组"));
    fireEvent.change(screen.getByLabelText("名称"), {
      target: { value: "编剧" },
    });
    fireEvent.change(screen.getByLabelText("组标识"), {
      target: { value: "group/script" },
    });
    for (const code of ["text-pro", "other/chat"])
      fireEvent.click(await screen.findByLabelText("选择 " + code));
    fireEvent.submit(screen.getByText("保存路由组").closest("form")!);
    fireEvent.click(await screen.findByText("编辑路由组"));
    expect(groups[0].members?.map((m) => m.model_id)).toEqual([
      requestID,
      secondary,
    ]);
    fireEvent.click(screen.getByLabelText("自动成组"));
    fireEvent.change(screen.getByLabelText("模型标识包含"), {
      target: { value: "chat" },
    });
    fireEvent.submit(screen.getByText("保存路由组").closest("form")!);
    await waitFor(() =>
      expect(groups[0]).toMatchObject({
        code: "group/script",
        members: [],
        pattern: "chat",
      }),
    );
  });
  it("separates saved groups from default routes and excludes media", async () => {
    stubRequests((url) =>
      url.endsWith("/groups")
        ? []
        : [
            service,
            {
              ...service,
              model_id: secondary,
              code: "default-chat",
              configured: false,
            },
            { ...service, code: "image-only", capability: "image" },
          ],
    );
    renderWithSWR(
      <GatewayWorkspace actorID="admin" view="groups" query={query} />,
    );
    expect(await screen.findByText("text-pro")).toBeTruthy();
    expect(screen.queryByText("default-chat")).toBeNull();
    expect(screen.queryByText("image-only")).toBeNull();
    fireEvent.change(screen.getByLabelText("搜索路由组和模型"), {
      target: { value: "default" },
    });
    expect(screen.getByText("default-chat")).toBeTruthy();
    expect(screen.queryByText("text-pro")).toBeNull();
  });
  it("keeps the simulation optional and saves edited settings without a second preview", async () => {
    const directory: API.GatewayDirectory = {
      service,
      reviewed: [
        {
          member_id: release,
          credential_id: secondary,
          channel_name: "通道 A",
          eligible: true,
        },
      ],
      members: [{ member_id: release, priority: 0, preference: 100 }],
    };
    stubRequests((url) => {
      if (url.endsWith("/services")) return [service];
      if (url.endsWith("/services/" + requestID)) return directory;
      if (url.endsWith("/preview"))
        return {
          order: [release],
          entries: [
            { member: release, priority: 0, status: "eligible", share: 1 },
          ],
        };
      if (url.endsWith("/policies")) return { strategy: "capacity" };
      throw Error(url);
    });
    renderWithSWR(
      <GatewayWorkspace actorID="admin" view="services" query={query} />,
    );
    fireEvent.click(await screen.findByLabelText("配置 text-pro 的路由策略"));
    const details = await screen.findByText("线路详情");
    const dialog = details.closest("[role=dialog]")!;
    expect(dialog.getAttribute("data-slot")).toBe("dialog-content");
    expect(dialog.textContent).not.toContain(release.slice(0, 8));
    expect(dialog.textContent).not.toContain(requestID.slice(0, 8));
    expect(screen.queryByLabelText("分配方式")).toBeNull();
    fireEvent.click(details);
    const weight = await screen.findByLabelText("权重");
    fireEvent.click(screen.getByText("试算分配"));
    expect(await screen.findByText(/分配试算/)).toBeTruthy();
    fireEvent.change(weight, { target: { value: "200" } });
    expect(screen.queryByText(/分配试算/)).toBeNull();
    fireEvent.click(screen.getByText("保存路由"));
    await waitFor(() =>
      expect(calls.filter((c) => c.method === "PUT")).toHaveLength(1),
    );
    expect(calls.filter((c) => c.method === "POST")).toHaveLength(1);
    expect(calls.find((c) => c.method === "PUT")?.body).toEqual({
      model_id: requestID,
      strategy: "capacity",
      max_attempts: 1,
      members: [{ member_id: release, priority: 0, preference: 200 }],
    });
    expect(screen.queryByText(/发布历史|最近发布|旧版|回滚/)).toBeNull();
  });
});
