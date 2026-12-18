import {
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";

import { SWRConfig } from "swr";

import { afterEach, beforeEach, expect, it, jest } from "@jest/globals";

import { mockFn } from "../../../test-mocks";

const send = (() => mockFn())();

const actor = (() => ({ role: "platform_admin" }))();

jest.doMock("@/lib/request", () => ({
  ...jest.requireActual<typeof import("@/lib/request")>("@/lib/request"),
  request: send,
}));

jest.doMock("@/components/auth/session", () => ({
  useOptionalSession: () => ({
    actor: { id: "admin", platform_role: actor.role },
  }),
}));

const { render: renderWithFeedback, findFeedback } =
  require("../../../feedback") as typeof import("../../../feedback");
const { RequestError } =
  require("@/lib/request") as typeof import("@/lib/request");
const { AiServiceAdmin } =
  require("@/components/ai-service/ai-service-admin") as typeof import("@/components/ai-service/ai-service-admin");
const { default: ModelsPage } =
  require("@/app/admin/models/page") as typeof import("@/app/admin/models/page");
const { default: SuppliersPage } =
  require("@/app/admin/models/suppliers/page") as typeof import("@/app/admin/models/suppliers/page");
const { default: ProvidersPage } =
  require("@/app/admin/providers/page") as typeof import("@/app/admin/providers/page");
const { default: PlatformBillingPage } =
  require("@/app/admin/billing/page") as typeof import("@/app/admin/billing/page");
const { SpaceContext } =
  require("@/components/spaces/space-context") as typeof import("@/components/spaces/space-context");
const {
  arkEmbedding,
  prepareModel,
  prepareRoute,
  submitCreditGrant,
  loadAiServiceConfiguration,
  loadOnboarding,
  rollbackOnboarding,
  setCredentialState,
  reconcileGateway,
} =
  require("@/lib/ai-service-admin") as typeof import("@/lib/ai-service-admin");

const supplier = "11111111-1111-4111-8111-111111111111";
function render(ui: React.ReactNode) {
  const space = {
    id: supplier,
    name: "验收空间",
    kind: "personal",
    role: "owner",
    team_id: "",
    writable: true,
  };
  return renderWithFeedback(
    <SWRConfig value={{ provider: () => new Map() }}>
      <SpaceContext.Provider
        value={{
          selected: space,
          spaces: [space],
          pending: false,
          error: "",
          refresh: async () => {},
          select: async () => {},
        }}
      >
        {ui}
      </SpaceContext.Provider>
    </SWRConfig>,
  );
}
const credential = "22222222-2222-4222-8222-222222222222";
const modelID = "33333333-3333-4333-8333-333333333333";
const verificationID = "44444444-4444-4444-8444-444444444444";
const review = {
  id: verificationID,
  model_id: modelID,
  state: "prepared",
  upstream_model: "supplier-sku",
  scope_id: supplier,
  project_id: credential,
  plan: {
    credits: 2,
    purchase_micros: 500,
    probes: [{ name: "非流式", input: { model: "text/default" } }],
  },
  progress: [],
};
const price = {
  input: 1000000,
  cache_read: 0,
  cache_write: 0,
  output: 2000000,
  request: 0,
  currency: "CNY",
  fx: "1",
  multiplier: "1",
  discount: "1",
};
const model = {
  id: modelID,
  name: "text/default",
  protocol: "chat",
  price,
  max_input: 4096,
  max_output: 1024,
  purchase_cap: 10000000,
  tools: false,
  stream: false,
};
const mediaDriver = {
  adapter_key: "openai",
  base_url: "https://api.openai.com/v1",
  region: "overseas",
  capabilities: ["image"],
  timeout_seconds: 60,
  concurrency_limit: 1,
  rate_limit_per_min: 60,
};
const mediaRoute = {
  model_id: modelID,
  supplier,
  credential,
  group: "image-account",
  base_url: mediaDriver.base_url,
  upstream_model: "gpt-image-1",
  protocol: "media",
  purchase: { ...price, input: 0, output: 0, request: 1000 },
  priority: 0,
  driver_config: mediaDriver,
};
type PreparedBody = {
  project_id?: string;
  model: { id: string; protocol: string; preset_key?: string };
  route: { id: string; upstream_model: string };
};

const emptyProject = "00000000-0000-0000-0000-000000000000";
function reviewPreparedModel(data: PreparedBody, upstream?: string) {
  return {
    ...review,
    id: data.route.id,
    model_id: data.model.id,
    upstream_model:
      data.route.upstream_model ?? upstream ?? review.upstream_model,
    scope_id: supplier,
    project_id: data.project_id ?? emptyProject,
    sale_example: { label: "样例用量", credits: 7 },
    plan:
      data.model.protocol === arkEmbedding.protocol
        ? {
            credits: 1,
            purchase_micros: 150,
            probes: [{ name: "文本向量", input: { text: "测试向量" } }],
          }
        : {
            method: "read_only_key",
            credits: 0,
            purchase_micros: 0,
            probes: [],
          },
  };
}

function serveOnboardingConfiguration(configuration: {
  model_presets?: { key: string; upstream: string; [key: string]: unknown }[];
  [key: string]: unknown;
}) {
  let prepared: ReturnType<typeof reviewPreparedModel> | undefined;
  send.mockImplementation(
    async (path: string, options?: { data: PreparedBody }) => {
      if (path.endsWith("/configuration")) return configuration;
      if (path === "/api/ai/admin/onboarding" && options) {
        prepared = reviewPreparedModel(
          options.data,
          configuration.model_presets?.find(
            (p) => p.key === options.data.model.preset_key,
          )?.upstream,
        );
        return prepared;
      }
      if (prepared && path.endsWith(prepared.id)) return prepared;
      if (path === "/api/projects") return [];
      throw new Error("Unexpected request: " + path);
    },
  );
}

const creditAccounts = {
  as_of: "2026-12-04T02:00:00Z",
  platform_wide: true,
  total: 1,
  items: [
    {
      user_id: credential,
      scope_id: supplier,
      label: "测试用户",
      login: "credit-test",
      status: "active",
      deleted: false,
      available: "1000",
      held: "20",
      spent: "10",
    },
  ],
};
beforeEach(() => {
  jest.clearAllMocks();
  actor.role = "platform_admin";
  send.mockImplementation(async (path: string) =>
    path.endsWith("configuration")
      ? {
          models: [{ model, enabled: true }],
          routes: [],
          credentials: [
            {
              id: credential,
              supplier_id: supplier,
              state: "active",
              key: "must-not-render",
            },
          ],
          quotas: [],
          unknown: [],
        }
      : path.endsWith("/routes") ||
          path.endsWith("/onboarding") ||
          path.endsWith(verificationID)
        ? review
        : undefined,
  );
});
afterEach(cleanup);

async function chooseOption(label: string, name: string | RegExp) {
  const trigger = screen.getByRole("combobox", { name: label });
  fireEvent.keyDown(trigger, { key: "ArrowDown" });
  const option = await screen.findByRole("option", { name });
  fireEvent.keyDown(option, { key: "Enter" });
}

async function submitPresetChannel() {
  expect(screen.queryByLabelText("单次采购上限（元）")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "继续配置渠道" }));
  expect(screen.queryByLabelText("创作空间 ID")).toBeNull();
  expect(screen.queryByLabelText("共享配额组")).toBeNull();
  expect(screen.queryByLabelText("采购输入价")).toBeNull();
  expect(
    send.mock.calls.some(([, options]) => options?.method === "POST"),
  ).toBe(false);
  const submit = screen.getByRole("button", { name: "准备接入" });
  await waitFor(() => expect(submit.matches(":disabled")).toBe(false));
  fireEvent.click(submit);
  await waitFor(() =>
    expect(
      send.mock.calls.filter(([path]) => path === "/api/ai/admin/onboarding"),
    ).toHaveLength(1),
  );
  expect(await screen.findByLabelText("API Key")).toBeTruthy();
  return send.mock.calls.find(
    ([path]) => path === "/api/ai/admin/onboarding",
  )![1].data;
}

it("keeps a first-load retry in the content state and uses Sonner for a failed refresh", async () => {
  send.mockRejectedValueOnce(new RequestError("temporarily_unavailable", 503));
  render(<AiServiceAdmin />);

  const failure = await screen.findByRole("alert");
  expect(failure.querySelector('[data-slot="empty-title"]')?.textContent).toBe(
    "暂时无法读取 AI 服务",
  );
  fireEvent.click(within(failure).getByRole("button", { name: "重试" }));
  expect(await screen.findByText(/暂无(?:已接入|可用)模型/)).toBeTruthy();
  expect(screen.queryByRole("alert")).toBeNull();

  send.mockRejectedValueOnce(new RequestError("temporarily_unavailable", 503));
  fireEvent.click(screen.getByRole("button", { name: "刷新配置" }));
  expect(await findFeedback("AI 服务刷新失败")).toBeTruthy();
  expect(screen.getByText(/暂无(?:已接入|可用)模型/)).toBeTruthy();
  expect(screen.getByRole("button", { name: "刷新配置" })).toBeTruthy();
});

it("opens a prepared model at API Key verification without requesting manual pricing", async () => {
  send.mockResolvedValueOnce({
    models: [{ model, enabled: false, draft: true }],
    onboarding: [review],
    routes: [],
    credentials: [],
    quotas: [],
    unknown: [],
  });
  render(<AiServiceAdmin entry="providers" />);
  fireEvent.click(await screen.findByRole("button", { name: "新增接入" }));
  const dialog = screen.getByRole("dialog", { name: "新增接入" });
  fireEvent.click(
    within(dialog).getByRole("option", { name: /^text\/default/ }),
  );

  expect(await within(dialog).findByLabelText("API Key")).toBeTruthy();
  expect(screen.getByRole("dialog", { name: "新增接入" })).toBe(dialog);
  expect(document.querySelector('[aria-current="step"]')).toBeNull();
  expect(
    within(dialog).queryByRole("listbox", { name: "模型列表" }),
  ).toBeNull();
  expect(within(dialog).getByText("待验证")).toBeTruthy();
  expect(within(dialog).queryByRole("button", { name: "验证详情" })).toBeNull();
  expect(
    within(dialog).getByRole("checkbox", {
      name: "确认生成试跑，平台最多支付 ¥0.0005",
    }),
  ).toBeTruthy();
  expect(screen.queryByLabelText("销售输入价")).toBeNull();
  expect(screen.queryByLabelText("采购输入价")).toBeNull();
  expect(
    screen.getByRole<HTMLButtonElement>("button", {
      name: "确认并试跑",
    }).disabled,
  ).toBe(true);
  expect(send.mock.calls.map(([path]) => path)).toEqual([
    "/api/ai/admin/configuration",
    `/api/ai/admin/onboarding/${verificationID}`,
  ]);
  fireEvent.click(within(dialog).getByRole("button", { name: "更换型号" }));
  expect(
    within(dialog).getByRole("listbox", { name: "模型列表" }),
  ).toBeTruthy();
  expect(within(dialog).queryByLabelText("API Key")).toBeNull();
});

it("reuses a serving supplier model without requesting a key or sending a probe", async () => {
  const active = { ...review, state: "active", available: true };
  send
    .mockResolvedValueOnce({
      models: [{ model, enabled: true }],
      onboarding: [active],
      routes: [
        {
          route: {
            id: verificationID,
            model_id: modelID,
            upstream_model: review.upstream_model,
            credential,
            group: "account",
            purchase: price,
          },
          enabled: true,
        },
      ],
      credentials: [{ id: credential, supplier_id: supplier, state: "active" }],
    })
    .mockResolvedValueOnce(active);
  render(<AiServiceAdmin entry="providers" />);
  fireEvent.click(await screen.findByRole("button", { name: "新增接入" }));
  const dialog = screen.getByRole("dialog", { name: "新增接入" });
  fireEvent.click(
    within(dialog).getByRole("option", { name: /^text\/default.*可用/ }),
  );
  expect(await within(dialog).findByText("可用")).toBeTruthy();
  expect(within(dialog).queryByLabelText("API Key")).toBeNull();
  expect(send.mock.calls.map(([path]) => path)).toEqual([
    "/api/ai/admin/configuration",
    `/api/ai/admin/onboarding/${verificationID}`,
  ]);
});

it("groups channels by supplier and keeps reconciliation in platform billing", async () => {
  const configuration = {
    models: [{ model, enabled: true }],
    routes: [
      {
        route: {
          ...mediaRoute,
          id: verificationID,
          group: `quick-ark/${supplier}`,
        },
        provider_key: "volcengine_ark",
        enabled: true,
      },
    ],
    onboarding: [
      {
        ...review,
        id: "pending",
        state: "failed",
        upstream_model: "pending-model",
        provider_key: "volcengine_ark",
        supplier_id: supplier,
        group: "image-account",
      },
      {
        ...review,
        id: "unassigned",
        state: "stale",
        upstream_model: "unassigned-model",
        supplier_id: "00000000-0000-0000-0000-000000000000",
      },
    ],
    quotas: [{ name: "image-account", concurrency: 2, rpm: 60 }],
    credentials: [],
    unknown: [
      {
        request_id: modelID,
        attempt_id: verificationID,
        scope_id: supplier,
        state: "unknown",
      },
    ],
  };
  send.mockImplementation(async (url: string) =>
    url.endsWith("/accounts")
      ? creditAccounts
      : url.endsWith("/orders")
        ? { items: [], total: 0, states: [] }
        : configuration,
  );
  const entry = render(<AiServiceAdmin entry="providers" />);
  const table = await screen.findByRole("table", { name: "供应商" });
  expect(
    within(table).getByRole("link", { name: "火山方舟" }).getAttribute("href"),
  ).toBe("/admin/providers?provider=volcengine_ark");
  fireEvent.click(within(table).getByRole("button", { name: "编辑采购价" }));
  const overviewEditor = await screen.findByRole("dialog", {
    name: "编辑采购价",
  });
  expect(within(overviewEditor).getByLabelText("倍率")).toBeTruthy();
  expect(overviewEditor.textContent).not.toContain(supplier);
  expect(within(overviewEditor).queryByRole("combobox")).toBeNull();
  fireEvent.keyDown(overviewEditor, { key: "Escape" });
  await waitFor(() =>
    expect(document.activeElement).toBe(
      within(table).getByRole("button", { name: "编辑采购价" }),
    ),
  );
  expect(within(table).getAllByRole("row")).toHaveLength(2);
  const nav = screen.getByRole("navigation", { name: "AI 网关" });
  expect(
    within(nav)
      .getAllByRole("link")
      .map((link) => link.textContent),
  ).toEqual(["模型", "供应商", "请求记录"]);
  expect(screen.queryByRole("tab", { name: "对账" })).toBeNull();
  expect(screen.getAllByRole("table")).toHaveLength(1);
  const recordLink = within(
    screen.getByRole("navigation", { name: "渠道视图" }),
  ).getByRole("link", { name: "接入记录" });
  expect(recordLink.getAttribute("href")).toBe("/admin/providers?view=records");
  entry.rerender(<AiServiceAdmin entry="providers" channelView="records" />);
  const pending = await screen.findByRole("table", { name: "接入记录" });
  expect(within(pending).getByTitle("pending-model")).toBeTruthy();
  expect(within(pending).getByTitle("unassigned-model")).toBeTruthy();
  expect(within(pending).getByText("线上版本已更新")).toBeTruthy();
  expect(screen.getAllByRole("table")).toHaveLength(1);
  expect(screen.queryByRole("table", { name: "供应商" })).toBeNull();

  entry.rerender(
    <AiServiceAdmin entry="providers" initialProvider="volcengine_ark" />,
  );
  const routes = await screen.findByRole("table", { name: "供应商路由" });
  fireEvent.click(within(routes).getByRole("button", { name: "编辑采购价" }));
  const routeEditor = await screen.findByRole("dialog", { name: "编辑采购价" });
  expect(
    within(routeEditor).getByRole("button", { name: "发布采购价" }),
  ).toBeTruthy();
  expect(
    within(routeEditor).queryByRole("button", { name: "发布售价" }),
  ).toBeNull();
  fireEvent.keyDown(routeEditor, { key: "Escape" });
  await waitFor(() =>
    expect(document.activeElement).toBe(
      within(routes).getByRole("button", { name: "编辑采购价" }),
    ),
  );
  expect(screen.getAllByRole("table")).toHaveLength(1);
  expect(screen.queryByRole("table", { name: "接入记录" })).toBeNull();
  entry.rerender(
    <AiServiceAdmin
      entry="providers"
      initialProvider="volcengine_ark"
      channelView="records"
    />,
  );
  expect(await screen.findByRole("table", { name: "接入记录" })).toBeTruthy();
  expect(screen.getAllByRole("table")).toHaveLength(1);
  expect(screen.queryByTitle("unassigned-model")).toBeNull();
  expect(screen.getByTitle("pending-model")).toBeTruthy();
  expect(screen.getByRole("button", { name: "查看回执" })).toBeTruthy();

  for (const [view, name] of [
    ["credentials", "供应商凭据"],
    ["bindings", "待处理型号"],
  ]) {
    entry.rerender(
      <AiServiceAdmin
        entry="providers"
        initialProvider="volcengine_ark"
        channelView={view}
      />,
    );
    expect(await screen.findByRole("table", { name })).toBeTruthy();
    expect(screen.getAllByRole("table")).toHaveLength(1);
  }

  entry.rerender(<AiServiceAdmin entry="billing" />);
  const wallets = await screen.findByRole("table", { name: "用户积分账户" });
  expect(within(wallets).getByText("1,000")).toBeTruthy();
  expect(
    screen.getByRole("link", { name: "积分分析" }).getAttribute("href"),
  ).toBe("/admin/analytics?view=credits");
  expect(screen.queryByRole("heading", { name: "发放趋势" })).toBeNull();
  fireEvent.mouseDown(screen.getByRole("tab", { name: "赠送单" }), {
    button: 0,
    ctrlKey: false,
  });
  expect(await screen.findByRole("table", { name: "积分赠送单" })).toBeTruthy();
  expect(screen.queryByRole("heading", { name: "赠送单状态" })).toBeNull();
  expect(screen.queryByRole("navigation", { name: "AI 网关" })).toBeNull();
  fireEvent.mouseDown(screen.getByRole("tab", { name: "对账" }), {
    button: 0,
    ctrlKey: false,
  });
  fireEvent.click(await screen.findByRole("button", { name: "核对账单" }));
  expect(screen.getByLabelText<HTMLInputElement>("原请求 ID").value).toBe(
    modelID,
  );
  expect(screen.getByLabelText<HTMLInputElement>("原尝试 ID").value).toBe(
    verificationID,
  );
});

it("publishes procurement for the selected supplier route and refreshes its price", async () => {
  const secondID = "55555555-5555-4555-8555-555555555555";
  const path = `/api/ai/admin/routes/${secondID}/price`;
  let published = false;
  send.mockImplementation(async (url: string) => {
    if (url === path) {
      published = true;
      return {};
    }
    if (!url.endsWith("/configuration"))
      throw new Error("Unexpected request " + url);
    return {
      models: [{ model, enabled: true }],
      routes: [
        {
          route: { ...mediaRoute, id: verificationID, group: "主渠道" },
          provider_key: "volcengine_ark",
          enabled: true,
        },
        {
          route: {
            ...mediaRoute,
            id: secondID,
            group: "备用渠道",
            purchase_version: published ? 4 : 3,
            purchase: {
              ...mediaRoute.purchase,
              multiplier: published ? "1.5" : "2",
            },
          },
          provider_key: "volcengine_ark",
          enabled: true,
        },
      ],
    };
  });
  render(<AiServiceAdmin entry="providers" />);
  const table = await screen.findByRole("table", { name: "供应商" });
  const open = () =>
    fireEvent.click(within(table).getByRole("button", { name: "编辑采购价" }));
  open();
  const editor = await screen.findByRole("dialog", { name: "编辑采购价" });
  expect(
    within(editor).queryByRole("button", { name: "发布采购价" }),
  ).toBeNull();
  await chooseOption("渠道型号", /主渠道/);
  fireEvent.change(within(editor).getByLabelText("倍率"), {
    target: { value: "9" },
  });
  await chooseOption("渠道型号", /备用渠道/);
  const multiplier = within(editor).getByLabelText<HTMLInputElement>("倍率");
  expect(multiplier.value).toBe("2");
  fireEvent.change(multiplier, { target: { value: "1.5" } });
  const publish = within(editor).getByRole("button", { name: "发布采购价" });
  fireEvent.click(publish);
  const confirmation = await screen.findByRole("alertdialog");
  fireEvent.click(within(confirmation).getByRole("button", { name: "取消" }));
  expect(send.mock.calls.filter(([url]) => url === path)).toHaveLength(0);
  fireEvent.click(publish);
  const confirm = within(
    await screen.findByRole("alertdialog"),
  ).getByRole<HTMLButtonElement>("button", { name: "确认发布" });
  await waitFor(() => expect(confirm.disabled).toBe(false));
  fireEvent.click(confirm);
  await findFeedback("采购价已发布。");
  expect(
    send.mock.calls.filter(([url]) => url !== "/api/ai/admin/configuration"),
  ).toEqual([
    [
      path,
      expect.objectContaining({
        method: "PUT",
        data: {
          version: 3,
          price: { ...mediaRoute.purchase, multiplier: "1.5" },
        },
      }),
    ],
  ]);
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  open();
  await chooseOption("渠道型号", /备用渠道/);
  expect(screen.getByLabelText<HTMLInputElement>("倍率").value).toBe("1.5");
});

it("does not request gateway configuration for a non-admin account", () => {
  actor.role = "member";
  render(<AiServiceAdmin />);
  expect(screen.getByText("暂无访问权限")).toBeTruthy();
  expect(send).not.toHaveBeenCalled();
});

it("starts the provider entry on procurement and asks before discarding an edited form", async () => {
  render(<AiServiceAdmin entry="providers" />);
  const procurement = await screen.findByRole("link", { name: "供应商" });
  expect(procurement.getAttribute("aria-current")).toBe("page");
  fireEvent.click(screen.getByRole("button", { name: "新增接入" }));
  fireEvent.click(screen.getByRole("button", { name: "使用已有模型" }));
  expect(screen.queryByLabelText("验证付款空间 ID")).toBeNull();
  fireEvent.change(screen.getByLabelText("供应商模型号"), {
    target: { value: "edited-model" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  expect(screen.getByRole("alertdialog")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "继续填写" }));
  expect(screen.getByLabelText<HTMLInputElement>("供应商模型号").value).toBe(
    "edited-model",
  );
  expect(send.mock.calls.some(([path]) => path.endsWith("/routes"))).toBe(
    false,
  );
});

it("publishes immutable sale versions only through the new gateway, preserving decimal strings", async () => {
  await prepareModel(model);
  await prepareModel(model);
  const first = send.mock.calls[0];
  const second = send.mock.calls[1];
  expect(first[0]).toBe("/api/ai/admin/models");
  expect(first[1].data.price.fx).toBe("1");
  expect(first[1].data.id).not.toBe(modelID);
  expect(second[1].data.id).not.toBe(first[1].data.id);
  await expect(
    prepareModel({ ...model, max_output: 1048577 }),
  ).rejects.toThrow();
  await expect(
    prepareModel({ ...model, price: { ...price, discount: "1.1" } }),
  ).rejects.toThrow();
  await expect(
    prepareModel({ ...model, price: { ...price, input: 0, output: 0 } }),
  ).rejects.toThrow();
});

it.each([
  { concurrency: 1, rpm: 60 },
  { concurrency: 2, rpm: 1 },
])(
  "explains when a serving quota group cannot admit a verification (%j)",
  async (limits) => {
    const group = "serving-account";
    send.mockResolvedValueOnce({
      models: [{ model, enabled: true }],
      routes: [
        {
          enabled: true,
          route: {
            id: verificationID,
            model_id: modelID,
            supplier,
            credential,
            group,
            base_url: "https://api.example.com/v1",
            upstream_model: "supplier-sku",
            protocol: "chat",
            purchase: price,
            priority: 0,
          },
        },
      ],
      credentials: [{ id: credential, supplier_id: supplier, state: "active" }],
      quotas: [{ name: group, ...limits }],
    });
    render(<AiServiceAdmin entry="providers" />);
    fireEvent.click(await screen.findByRole("button", { name: "新增接入" }));
    fireEvent.click(screen.getByRole("button", { name: "使用已有模型" }));
    const save = screen.getByRole<HTMLButtonElement>("button", {
      name: "准备验证",
    });
    await chooseOption("供应商账号", /11111111/);
    expect(screen.getByText("共享配额暂时无法验证")).toBeTruthy();
    expect(save.disabled).toBe(true);

    await chooseOption("供应商账号", "新建供应商账号");
    expect(screen.queryByText("共享配额暂时无法验证")).toBeNull();
    expect(save.disabled).toBe(false);
  },
);

it("keeps supplier procurement independent from sale and refuses invalid amounts/endpoints", async () => {
  const route = {
    model_id: modelID,
    supplier,
    credential,
    group: "account-a",
    base_url: "https://api.example.com/v1",
    upstream_model: "supplier-sku",
    protocol: "chat",
    purchase: { ...price, input: 200000, output: 500000 },
    priority: 0,
  };
  await prepareRoute(route, { scope: supplier, concurrency: 3, rpm: 60 });
  expect(send.mock.calls[0][0]).toBe("/api/ai/admin/routes");
  expect(send.mock.calls[0][1].data.route.purchase.input).toBe(200000);
  expect(send.mock.calls[0][1].data.route).not.toHaveProperty("price");
  expect(send.mock.calls[0][1].data).not.toHaveProperty("key");
  await expect(
    prepareRoute(
      { ...route, base_url: "http://localhost:1122" },
      { scope: supplier, concurrency: 1, rpm: 1 },
    ),
  ).rejects.toThrow();
  await expect(
    submitCreditGrant({
      scope_id: supplier,
      key: "order-1",
      reason: "test",
      credits: 1000000001,
    }),
  ).rejects.toThrow();
  await submitCreditGrant({
    scope_id: supplier,
    key: "order-1",
    reason: "test",
    credits: 100,
  });
  expect(send.mock.lastCall?.[0]).toBe("/api/ai/admin/credits/issue");
});

it("saves the keyless procurement plan before showing API Key and budget confirmation", async () => {
  render(<AiServiceAdmin entry="providers" />);
  await screen.findByRole("table", { name: "供应商" });
  expect(send.mock.calls[0][0]).toBe("/api/ai/admin/configuration");
  expect(screen.queryByText("must-not-render")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "新增接入" }));
  fireEvent.click(screen.getByRole("button", { name: "使用已有模型" }));
  expect(screen.queryByLabelText("API Key")).toBeNull();
  for (const [label, value] of [
    ["供应商地址", "https://api.example.com/v1"],
    ["供应商模型号", "supplier-sku"],
    ["采购输入价", "0.20"],
  ])
    fireEvent.change(screen.getByLabelText(label), { target: { value } });
  const dialog = screen.getByRole("dialog", { name: "新增接入" });
  fireEvent.click(screen.getByRole("button", { name: "准备验证" }));
  const secret =
    await within(dialog).findByLabelText<HTMLInputElement>("API Key");
  expect(screen.getByRole("dialog", { name: "新增接入" })).toBe(dialog);
  expect(
    screen.getByRole("checkbox", {
      name: "确认生成试跑，平台最多支付 ¥0.0005",
    }),
  ).toBeTruthy();
  expect(
    send.mock.calls.find(([path]) => path.endsWith("/routes"))?.[1].data,
  ).not.toHaveProperty("key");
  const verify = screen.getByRole<HTMLButtonElement>("button", {
    name: "确认并试跑",
  });
  expect(verify.disabled).toBe(true);
  fireEvent.change(secret, { target: { value: "secret-once" } });
  expect(verify.disabled).toBe(true);
  fireEvent.click(
    screen.getByRole("checkbox", {
      name: "确认生成试跑，平台最多支付 ¥0.0005",
    }),
  );
  expect(verify.disabled).toBe(false);
  send.mockImplementation(async (path: string) => {
    if (path.endsWith("/verify")) throw new Error("cannot-save");
    return review;
  });
  fireEvent.click(verify);
  await waitFor(() => expect(secret.value).toBe(""));
  expect(send).toHaveBeenCalledWith(
    `/api/ai/admin/onboarding/${verificationID}/verify`,
    expect.objectContaining({
      data: {
        key: "secret-once",
        purchase_micros: 500,
        confirm_trial: true,
      },
    }),
  );
  expect(localStorage.length).toBe(0);
  expect(sessionStorage.length).toBe(0);
  expect(screen.queryByText("secret-once")).toBeNull();
  await findFeedback("cannot-save");
  fireEvent.click(within(dialog).getByRole("button", { name: "Close" }));
  expect(screen.queryByRole("alertdialog")).toBeNull();
  expect(screen.queryByRole("dialog", { name: "新增接入" })).toBeNull();
});

it("preserves cancellation, validates the onboarding receipt and sends credential and rollback commands to their generated routes", async () => {
  const signal = new AbortController().signal;
  const path = `/api/ai/admin/onboarding/${verificationID}`;
  send.mockResolvedValueOnce({ ...review, progress: null });
  await expect(loadOnboarding(verificationID, signal)).rejects.toThrow(
    "接入计划响应无效",
  );
  expect(send).toHaveBeenCalledWith(
    path,
    expect.objectContaining({ method: "GET", signal }),
  );
  await rollbackOnboarding(verificationID);
  expect(send).toHaveBeenCalledWith(
    `${path}/rollback`,
    expect.objectContaining({ method: "POST" }),
  );
  await setCredentialState(credential, "draining");
  expect(send).toHaveBeenCalledWith(
    `/api/ai/admin/credentials/${credential}`,
    expect.objectContaining({ method: "PUT", data: { state: "draining" } }),
  );
});

it("normalizes empty configuration and discards any credential read-back fields", async () => {
  send.mockResolvedValueOnce({
    models: null,
    routes: null,
    credentials: null,
    quotas: null,
    unknown: null,
  });
  expect(await loadAiServiceConfiguration()).toEqual({
    model_presets: [],
    key_endpoints: [],
    credit_grants: [],
    models: [],
    routes: [],
    onboarding: [],
    credentials: [],
    quotas: [],
    unknown: [],
    media_drivers: [],
  });
  const configuration = await loadAiServiceConfiguration();
  expect(configuration.credentials[0]).toEqual({
    id: credential,
    supplier_id: supplier,
    state: "active",
  });
});

it("submits a promotional grant with an automatically generated reference and immediately issues it", async () => {
  const recipients = [
    { scope_id: modelID, label: "首选账户", login: "first", kind: "personal" },
    {
      scope_id: supplier,
      label: "测试收款人",
      login: "credit-test",
      kind: "personal",
    },
  ];
  send.mockImplementation(async (path: string) => {
    if (path.endsWith("/preview")) return { key: credential };
    if (path.endsWith("/recipients")) return recipients;
    if (path.endsWith("/accounts")) return creditAccounts;
    if (path.endsWith("/issue"))
      return {
        id: verificationID,
        event_id: credential,
        state: "issued",
        credits: 100,
        recipient_label: "测试收款人",
        recipient_kind: "personal",
        scope_id: supplier,
      };
    throw new Error(path);
  });
  render(<AiServiceAdmin entry="billing" />);
  fireEvent.click(await screen.findByRole("button", { name: "赠送积分" }));
  fireEvent.click(await screen.findByRole("option", { name: /首选账户/ }));
  fireEvent.click(screen.getByRole("button", { name: /首选账户|发放对象/ }));
  expect(
    screen.getByRole<HTMLButtonElement>("button", { name: "确认发放" })
      .disabled,
  ).toBe(true);
  fireEvent.click(await screen.findByRole("option", { name: /测试收款人/ }));
  fireEvent.change(screen.getByRole("spinbutton", { name: "赠送积分" }), {
    target: { value: "100" },
  });
  fireEvent.change(screen.getByLabelText("赠送原因"), {
    target: { value: "测试积分" },
  });
  expect(screen.queryByLabelText("唯一业务凭据")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "确认发放" }));
  await waitFor(() =>
    expect(send).toHaveBeenCalledWith(
      "/api/ai/admin/credits/issue",
      expect.objectContaining({
        data: {
          scope_id: supplier,
          key: expect.stringMatching(/^[0-9a-f-]{36}$/),
          credits: 100,
          reason: "测试积分",
        },
      }),
    ),
  );
  expect(await screen.findByText("测试收款人 已到账 100 积分")).toBeTruthy();
});

it("切换团队发放会清空已选个人对象，团队到账后展示对应回执", async () => {
  send.mockImplementation(
    async (path: string, request?: { params?: { kind?: string } }) => {
      if (path.endsWith("/recipients"))
        return request?.params?.kind === "team"
          ? [{ scope_id: supplier, kind: "team", label: "验收团队" }]
          : [{ scope_id: modelID, kind: "personal", label: "验收个人" }];
      if (path.endsWith("/accounts")) return creditAccounts;
      if (path.endsWith("/preview")) return { key: credential };
      if (path.endsWith("/issue"))
        return {
          id: verificationID,
          event_id: credential,
          state: "issued",
          credits: 20,
          scope_id: supplier,
          recipient_kind: "team",
          recipient_label: "验收团队",
        };
      throw new Error(path);
    },
  );
  render(<AiServiceAdmin entry="billing" />);
  fireEvent.click(await screen.findByRole("button", { name: "赠送积分" }));
  fireEvent.click(await screen.findByRole("option", { name: /验收个人/ }));
  fireEvent.click(screen.getByRole("radio", { name: "团队" }));
  expect(
    screen.getByRole<HTMLButtonElement>("button", { name: "确认发放" })
      .disabled,
  ).toBe(true);
  fireEvent.click(await screen.findByRole("option", { name: /验收团队/ }));
  fireEvent.change(screen.getByRole("spinbutton", { name: "赠送积分" }), {
    target: { value: "20" },
  });
  fireEvent.change(screen.getByLabelText("赠送原因"), {
    target: { value: "团队验收" },
  });
  fireEvent.click(screen.getByRole("button", { name: "确认发放" }));
  expect(await screen.findByText("验收团队 已到账 20 积分")).toBeTruthy();
});
it("从用户积分账户回查同一时段和截止时间的个人流水", async () => {
  send.mockImplementation(async (path: string) => {
    if (path.endsWith("/accounts")) return creditAccounts;
    if (path.endsWith("/movements")) return { items: [] };
    throw new Error(path);
  });
  render(<AiServiceAdmin entry="billing" />);
  fireEvent.click(
    await screen.findByRole("button", { name: "查看 测试用户 的积分流水" }),
  );
  expect(
    await screen.findByRole("dialog", { name: "测试用户的积分流水" }),
  ).toBeTruthy();
  expect(await screen.findByText("所选时段暂无匹配流水")).toBeTruthy();
  expect(send).toHaveBeenCalledWith(
    "/api/ai/admin/credits/accounts/movements",
    expect.objectContaining({
      params: expect.objectContaining({
        scope_id: supplier,
        days: 30,
        as_of: creditAccounts.as_of,
      }),
    }),
  );
});

it("从账务工具栏应用用户和时段筛选，并在管理权限失效后隐藏筛选", async () => {
  send.mockResolvedValue(creditAccounts);
  render(<PlatformBillingPage />);
  await screen.findByRole("table", { name: "用户积分账户" });
  const toolbar = screen.getByRole("group", { name: "积分管理操作" });
  const filter = screen.getByRole("group", { name: "列表查询" });
  fireEvent.change(
    within(filter).getByRole("searchbox", { name: "搜索用户积分账户" }),
    { target: { value: " 测试用户 " } },
  );
  fireEvent.click(within(filter).getByRole("radio", { name: "近 7 天" }));
  fireEvent.click(within(filter).getByRole("button", { name: "查询" }));
  await screen.findByRole("columnheader", { name: "近 7 天实际消耗" });
  expect(send).toHaveBeenLastCalledWith(
    "/api/ai/admin/credits/accounts",
    expect.objectContaining({
      params: expect.objectContaining({ q: "测试用户", days: 7, page: 1 }),
    }),
  );

  send.mockRejectedValue(new RequestError("permission_error", 403));
  fireEvent.click(within(toolbar).getByRole("button", { name: "刷新账务" }));
  await screen.findByText("无权读取此范围");
  expect(
    screen.queryByRole("searchbox", { name: "搜索用户积分账户" }),
  ).toBeNull();
  expect(
    within(toolbar).getByRole("button", { name: "赠送积分" }),
  ).toBeTruthy();
  expect(screen.queryByRole("table", { name: "用户积分账户" })).toBeNull();
});

it("recovers a lost receipt after another issue and requires explicit confirmation to repeat it", async () => {
  const issues: string[] = [];
  const previous = {
    id: verificationID,
    state: "issued",
    event_id: credential,
    credits: 100,
    recipient_label: "收款甲",
    recipient_kind: "personal",
    scope_id: supplier,
    created_at: "2026-12-04T02:00:00Z",
  };
  send.mockImplementation(
    async (path: string, options: { data?: API.CreditGrantInput }) => {
      if (path.endsWith("/recipients"))
        return [{ scope_id: supplier, label: "收款甲", kind: "personal" }];
      if (path.endsWith("/accounts")) return creditAccounts;
      const reason = options.data?.reason;
      if (path.endsWith("/preview"))
        return reason === "A" && issues.includes("A")
          ? { key: supplier, previous }
          : { key: credential };
      if (path.endsWith("/issue") && reason) {
        issues.push(reason);
        if (issues.length === 1) throw new Error("回执暂不可用");
        return previous;
      }
      throw new Error(path);
    },
  );
  async function start(reason: string) {
    const entry = render(<AiServiceAdmin entry="billing" />);
    fireEvent.click(await screen.findByRole("button", { name: "赠送积分" }));
    fireEvent.click(await screen.findByRole("option", { name: /收款甲/ }));
    fireEvent.change(screen.getByLabelText("赠送积分", { selector: "input" }), {
      target: { value: "100" },
    });
    fireEvent.change(screen.getByLabelText("赠送原因"), {
      target: { value: reason },
    });
    fireEvent.click(screen.getByRole("button", { name: "确认发放" }));
    return entry;
  }
  const a = await start("A");
  await findFeedback("回执暂不可用");
  a.unmount();
  const b = await start("B");
  await screen.findByText("收款甲 已到账 100 积分");
  b.unmount();
  const retry = await start("A");
  fireEvent.click(await screen.findByRole("button", { name: "查看原回执" }));
  expect(issues).toEqual(["A", "B"]);
  retry.unmount();
  await start("A");
  fireEvent.click(await screen.findByRole("button", { name: "确认另发一笔" }));
  await screen.findByText("收款甲 已到账 100 积分");
  expect(issues).toEqual(["A", "B", "A"]);
});

it("rejects contradictory supplier evidence and publishes media only with fixed positive pricing", async () => {
  await expect(
    reconcileGateway({
      request_id: modelID,
      attempt_id: credential,
      reference: "statement-original",
      reason: "核对原单",
      not_charged: true,
      usage: { input: 1, cache_read: 0, cache_write: 0, output: 1 },
    }),
  ).rejects.toThrow();
  await expect(
    prepareModel({
      ...model,
      protocol: "media",
      capability: "image.generate",
      modes: ["text2image"],
      parameters: {},
      price: { ...price, input: 0, output: 0, request: 1000 },
    }),
  ).resolves.toBeUndefined();
  await expect(
    prepareModel({
      ...model,
      protocol: "media",
      capability: "image.generate",
      modes: ["text2image"],
      parameters: {},
    }),
  ).rejects.toThrow();
});

it("prepares a supported media driver with an explicit probe and no key", async () => {
  send.mockResolvedValueOnce({
    models: [
      {
        model: {
          ...model,
          name: "image/default",
          protocol: "media",
          price: mediaRoute.purchase,
          capability: "image.generate",
          modes: ["text2image"],
          parameters: {},
        },
        enabled: true,
      },
    ],
    routes: [],
    credentials: [],
    quotas: [],
    unknown: [],
    key_endpoints: [{ provider: "openai", base_url: mediaDriver.base_url }],
    media_drivers: [
      {
        key: "openai",
        name: "OpenAI",
        base_url: mediaDriver.base_url,
        region: "overseas",
        parameters: { "image.generate": ["size"] },
        custom_url: true,
      },
    ],
  });
  render(<AiServiceAdmin entry="providers" />);
  await screen.findByRole("table", { name: "供应商" });
  fireEvent.click(screen.getByRole("button", { name: "新增接入" }));
  fireEvent.click(screen.getByRole("button", { name: "使用已有模型" }));
  await chooseOption("媒体驱动", /OpenAI/i);
  expect(screen.getByRole("button", { name: "准备接入" })).toBeTruthy();
  expect(screen.queryByLabelText("验证项目 ID")).toBeNull();
  await chooseOption("验证方式", "生成试跑");
  for (const [label, value] of [
    ["验证项目 ID", credential],

    ["供应商地址", mediaDriver.base_url],
    ["供应商模型号", mediaRoute.upstream_model],
    ["采购按次价", "0.001"],
  ]) {
    fireEvent.change(screen.getByLabelText(label), { target: { value } });
  }
  expect(screen.queryByLabelText(/配置 JSON/)).toBeNull();
  expect(screen.queryByLabelText(/API Key/)).toBeNull();
  fireEvent.change(screen.getByLabelText("验证提示词"), {
    target: { value: "一张白底图" },
  });
  fireEvent.click(screen.getByRole("button", { name: "准备验证" }));
  await waitFor(() =>
    expect(send).toHaveBeenCalledWith(
      "/api/ai/admin/routes",
      expect.objectContaining({
        method: "POST",
        data: expect.objectContaining({
          project_id: credential,
          verification: "generation_trial",
          media_tests: [
            expect.objectContaining({
              mode: "text2image",
              prompt: "一张白底图",
            }),
          ],
          route: expect.objectContaining({
            protocol: "media",
            driver_config: mediaDriver,
          }),
        }),
      }),
    ),
  );
  expect(
    send.mock.calls.find(([path]) => path.endsWith("/routes"))?.[1].data,
  ).not.toHaveProperty("key");
});

it.each([false, true])(
  "keeps a custom media channel’s purchase rate when a separate sale rate is selected (%s)",
  async (customSale) => {
    serveOnboardingConfiguration({
      models: [],
      key_endpoints: [{ provider: "openai", base_url: mediaDriver.base_url }],
      media_drivers: [
        {
          key: "openai",
          name: "OpenAI",
          base_url: mediaDriver.base_url,
          region: "overseas",
          parameters: { "image.generate": ["watermark"] },
          custom_url: true,
        },
      ],
    });
    render(<AiServiceAdmin entry="providers" />);
    fireEvent.click(await screen.findByRole("button", { name: "新增接入" }));
    fireEvent.change(screen.getByLabelText("销售模型名称"), {
      target: { value: "image/preset" },
    });
    await chooseOption("模型协议", "媒体生成");
    fireEvent.click(screen.getByRole("button", { name: "添加模式" }));
    fireEvent.change(screen.getByLabelText("生成模式 2", { exact: true }), {
      target: { value: "image2image" },
    });
    const advanced = screen.getByRole("button", { name: "生成参数与默认值" });
    fireEvent.click(advanced);
    fireEvent.click(screen.getByRole("button", { name: "添加参数" }));
    fireEvent.change(screen.getByLabelText("参数名称"), {
      target: { value: "watermark" },
    });
    fireEvent.change(screen.getByLabelText("参数类型"), {
      target: { value: "boolean" },
    });
    fireEvent.change(screen.getByLabelText("默认值", { exact: true }), {
      target: { value: "false" },
    });
    fireEvent.click(advanced);
    fireEvent.change(screen.getByLabelText("供应商按次价"), {
      target: { value: "0.001895" },
    });
    expect(screen.queryByLabelText("API Key")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "继续配置渠道" }));
    await screen.findByLabelText("媒体驱动");
    expect(
      send.mock.calls.some(([, options]) => options?.method === "POST"),
    ).toBe(false);
    await chooseOption("媒体驱动", /OpenAI/);
    for (const [label, value] of [["供应商模型号", "custom-image"]]) {
      fireEvent.change(screen.getByLabelText(label), { target: { value } });
    }
    expect(screen.queryByLabelText("采购按次价")).toBeNull();
    const routeForm = screen.getByRole("form", {
      name: "准备供应商路由与采购价",
    });
    expect(within(routeForm).queryByLabelText("销售按次价")).toBeNull();
    if (customSale) {
      fireEvent.click(
        within(routeForm).getByRole("checkbox", { name: "自定义销售基准" }),
      );
      const sale =
        within(routeForm).getByLabelText<HTMLInputElement>("销售按次价");
      expect(sale.value).toBe("0.001895");
      fireEvent.change(sale, { target: { value: "0.00321" } });
    }
    const submit = screen.getByRole("button", { name: "准备接入" });
    await waitFor(() => expect(submit.matches(":disabled")).toBe(false));
    fireEvent.click(submit);
    await waitFor(() =>
      expect(send).toHaveBeenCalledWith(
        "/api/ai/admin/onboarding",
        expect.objectContaining({
          data: expect.objectContaining({
            model: expect.objectContaining({
              protocol: "media",
              capability: "image.generate",
              modes: ["text2image", "image2image"],
              parameters: { watermark: { type: "boolean", default: false } },
            }),
            route: expect.objectContaining({
              purchase: expect.objectContaining({
                request: 1895,
                input: 0,
                output: 0,
              }),
            }),
            multiplier: "1",
            discount: "1",
          }),
        }),
      ),
    );
    const body = send.mock.calls.find(
      ([path]) => path === "/api/ai/admin/onboarding",
    )![1].data;
    if (customSale) {
      expect(body.sale_override).toMatchObject({
        request: 3210,
        currency: "CNY",
        multiplier: "1",
        discount: "1",
      });
    } else {
      expect(body).not.toHaveProperty("sale_override");
    }
    const confirmation = screen.getByRole("dialog", { name: "新增接入" });
    expect(
      await within(confirmation).findByText("售价示例 · 样例用量 · 7 积分"),
    ).toBeTruthy();
    expect(within(confirmation).getByText("只读鉴权 · 0 积分")).toBeTruthy();
    expect(body.model).not.toHaveProperty("price");
  },
);

it.each([
  "apiKey",
  "api_key",
  "key",
  "secret",
  "authorization",
  "password",
  "ciphertext",
])(
  "rejects secret-bearing media configuration field %s before sending",
  async (field) => {
    await expect(
      prepareRoute(
        {
          ...mediaRoute,
          driver_config: { ...mediaDriver, [field]: "synthetic-secret" },
        },
        { scope: supplier, concurrency: 1, rpm: 60 },
      ),
    ).rejects.toThrow();
    expect(send).not.toHaveBeenCalled();
  },
);

it("rejects a secret nested inside a nominally supported driver field", async () => {
  await expect(
    prepareRoute(
      {
        ...mediaRoute,
        driver_config: {
          ...mediaDriver,
          capabilities: [{ apiKey: "synthetic-secret" }],
        },
      },
      { scope: supplier, concurrency: 1, rpm: 60 },
    ),
  ).rejects.toThrow();
  expect(send).not.toHaveBeenCalled();
});

it("stages video Token prices and metering data without using a fixed request price", async () => {
  const videoMetering = {
    resolution: "540p",
    frames_per_second: 30,
    pixels_per_token: 1024,
    minimum_tokens: 10,
    geometries: { "3:2": { width: 810, height: 540 } },
  };
  await prepareModel({
    ...model,
    protocol: "media",
    capability: "video.generate",
    modes: ["text2video"],
    parameters: {
      resolution: { type: "string", default: "540p" },
      ratio: { type: "string", default: "3:2" },
      duration: { type: "integer" },
    },
    output_policy: "provider_success_v1",
    max_output: 86000,
    price: { ...price, input: 0, output: 78000000 },
    video_metering: videoMetering,
  });
  expect(send).toHaveBeenCalledWith(
    "/api/ai/admin/models",
    expect.objectContaining({
      data: expect.objectContaining({
        video_metering: videoMetering,
        max_output: 86000,
        price: expect.objectContaining({ output: 78000000, request: 0 }),
      }),
    }),
  );
});

it("prepares an input-priced Ark embedding release and enforces its fixed supplier route", async () => {
  const inputPrice = { ...price, output: 0 };
  const embedding = {
    ...model,
    protocol: arkEmbedding.protocol,
    price: inputPrice,
    max_output: 1,
  };
  await prepareModel(embedding);
  expect(send.mock.calls[0][1].data).toMatchObject({
    protocol: "ark_embedding",
    capability: "text.embed",
    tools: false,
    stream: false,
    price: inputPrice,
  });
  await expect(prepareModel({ ...embedding, stream: true })).rejects.toThrow();
  const route = {
    model_id: modelID,
    supplier,
    group: "ark",
    base_url: arkEmbedding.baseURL,
    upstream_model: arkEmbedding.model,
    protocol: arkEmbedding.protocol,
    purchase: inputPrice,
    priority: 0,
  };
  const options = {
    scope: supplier,
    project: credential,
    concurrency: 2,
    rpm: 60,
  };
  await expect(
    prepareRoute({ ...route, upstream_model: "different" }, options),
  ).rejects.toThrow();
  await prepareRoute(route, options);
  expect(send.mock.calls[1][1].data.route).toMatchObject({
    protocol: arkEmbedding.protocol,
    upstream_model: arkEmbedding.model,
  });
});

it("uses the native Responses protocol supplied by the direct OpenAI preset", async () => {
  const preset = {
    key: "openai-version/gpt-example",
    adapter: "openai",
    provider: "OpenAI",
    name: "GPT example",
    upstream: "gpt-example",
    base_url: "https://api.openai.com/v1",
    capability: "text.generate",
    protocols: ["responses"],
    modes: ["text_to_text"],
    fields: [],
    rates: [],
    currency: "USD",
    price_fx: "7",
    request_micros: null,
    price_snapshot: "e".repeat(64),
    token_price: { input: 1000000, cache_read: 50000, output: 2000000 },
    concurrency: 2,
    rpm: 60,
  };
  serveOnboardingConfiguration({
    model_presets: [preset],
    key_endpoints: [{ provider: preset.adapter, base_url: preset.base_url }],
  });
  render(<AiServiceAdmin entry="providers" />);
  fireEvent.click(await screen.findByRole("button", { name: "新增接入" }));
  fireEvent.click(screen.getByRole("option", { name: /^GPT example/ }));
  fireEvent.click(screen.getByRole("button", { name: "更多设置" }));
  const protocol = screen.getByRole("combobox", { name: "模型协议" });
  expect(protocol.textContent).toContain("Responses");
  fireEvent.keyDown(protocol, { key: "ArrowDown" });
  expect(screen.queryByRole("option", { name: "Chat Completions" })).toBeNull();
  fireEvent.keyDown(await screen.findByRole("option", { name: "Responses" }), {
    key: "Enter",
  });
  expect(await submitPresetChannel()).toMatchObject({
    model: { protocol: "responses" },
    route: { protocol: "responses" },
    expected_snapshot: preset.price_snapshot,
  });
});

it("reads the reviewed vector input rate and prepares the native embedding trial", async () => {
  const preset = {
    key: "ark-version/embedding",
    adapter: "volcengine_ark",
    provider: "火山方舟",
    name: "豆包文本向量",
    upstream: arkEmbedding.model,
    base_url: arkEmbedding.baseURL,
    capability: "text.embed",
    protocols: [arkEmbedding.protocol],
    modes: [],
    fields: [],
    rates: [],
    currency: "CNY",
    token_price: { input: 700000, output: 0, cache_read: 0, cache_write: 0 },
    price_snapshot: "7".repeat(64),
    concurrency: 2,
    rpm: 60,
  };
  serveOnboardingConfiguration({
    model_presets: [preset],
    key_endpoints: [{ provider: preset.adapter, base_url: preset.base_url }],
  });
  render(<AiServiceAdmin entry="providers" />);
  fireEvent.click(await screen.findByRole("button", { name: "新增接入" }));
  fireEvent.click(screen.getByRole("option", { name: /^豆包文本向量/ }));
  expect(screen.getByLabelText<HTMLInputElement>("销售输入价").value).toBe(
    "0.7",
  );
  expect(screen.queryByLabelText("销售输出价")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "继续配置渠道" }));
  expect(screen.queryByRole("combobox", { name: "验证方式" })).toBeNull();
  await waitFor(() =>
    expect(
      screen.getByRole("button", { name: "准备验证" }).matches(":disabled"),
    ).toBe(false),
  );
  fireEvent.click(screen.getByRole("button", { name: "准备验证" }));
  await waitFor(() =>
    expect(
      send.mock.calls.find(([url]) => url === "/api/ai/admin/onboarding")?.[1]
        .data,
    ).toMatchObject({
      verification: "generation_trial",
      expected_snapshot: preset.price_snapshot,
      model: {
        capability: "text.embed",
        protocol: arkEmbedding.protocol,
        max_output: 1,
      },
      route: {
        protocol: arkEmbedding.protocol,
      },
    }),
  );
  expect(await screen.findByText("文本向量")).toBeTruthy();
  expect(
    screen.getByRole("checkbox", {
      name: /确认生成试跑，平台最多支付 ¥0.00015/,
    }),
  ).toBeTruthy();
});

it("retains unavailable bindings, excludes unfinished ones, and filters by capability", async () => {
  const draftID = "88888888-8888-4888-8888-888888888888";
  const videoID = "55555555-5555-4555-8555-555555555555";
  const routeID = "66666666-6666-4666-8666-666666666666";
  const videoSupplier = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const disabledCredential = "77777777-7777-4777-8777-777777777777";
  send.mockResolvedValueOnce({
    models: [
      {
        model: {
          ...model,
          name: "Image model",
          protocol: "media",
          capability: "image.generate",
        },
        enabled: true,
      },
      {
        model: {
          ...model,
          id: videoID,
          name: "Video model",
          protocol: "media",
          capability: "video.generate",
        },
        enabled: true,
      },
      {
        model: {
          ...model,
          id: draftID,
          name: "Pending model",
          protocol: "media",
          capability: "image.generate",
        },
        enabled: false,
        draft: true,
      },
    ],
    routes: [
      {
        route: { ...mediaRoute, id: routeID },
        enabled: true,
        provider_key: "volcengine_ark",
      },
      {
        route: {
          ...mediaRoute,
          id: verificationID,
          model_id: videoID,
          supplier: videoSupplier,
          credential: disabledCredential,
          upstream_model: "video-upstream",
        },
        enabled: true,
        provider_key: "volcengine_ark",
      },
      {
        route: {
          ...mediaRoute,
          id: "99999999-9999-4999-8999-999999999999",
          upstream_model: "unfinished-upstream",
        },
        enabled: false,
        pending_onboarding: true,
      },
    ],
    credentials: [
      { id: credential, supplier_id: supplier, state: "active" },
      { id: disabledCredential, supplier_id: videoSupplier, state: "draining" },
    ],
    onboarding: [{ ...review, model_id: draftID, provider_key: "byteplus" }],
    quotas: [],
    unknown: [],
  });
  render(<AiServiceAdmin />);
  const table = await screen.findByRole("table", { name: "已接入模型" });
  const toolbar = screen.getByRole("group", { name: "已接入模型工具栏" });
  const abilities = screen.getByRole("tablist", { name: "模型能力" });
  const selectAbility = (label: string) => {
    const tab = within(abilities).getByRole("tab", { name: label });
    fireEvent.mouseDown(tab, { button: 0 });
    expect(tab.getAttribute("aria-selected")).toBe("true");
  };
  expect(
    within(abilities).getByRole("tab", { name: "全部", selected: true }),
  ).toBeTruthy();
  expect(
    within(toolbar).getByRole("button", { name: "刷新配置" }),
  ).toBeTruthy();
  const imageRow = within(table).getByRole("row", { name: /Image model/ });
  expect(screen.queryByText(/个型号，来自/)).toBeNull();
  fireEvent.click(within(imageRow).getByRole("button", { name: "编辑售价" }));
  const editor = await screen.findByRole("dialog", { name: "编辑售价" });
  expect(within(editor).getByText(/Image model/)).toBeTruthy();
  expect(within(editor).getByLabelText("倍率")).toBeTruthy();
  fireEvent.keyDown(editor, { key: "Escape" });
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  await waitFor(() =>
    expect(document.activeElement).toBe(
      within(imageRow).getByRole("button", { name: "编辑售价" }),
    ),
  );
  expect(
    within(imageRow)
      .getByRole("cell", { name: "Image model" })
      .querySelector("img")
      ?.getAttribute("src"),
  ).toBe("/brand/providers/volcengine.svg");
  const videoRow = within(table).getByRole("row", { name: /Video model/ });
  expect(within(videoRow).getByText("不可用")).toBeTruthy();
  expect(within(imageRow).getByText("可用")).toBeTruthy();
  const channelLink = within(imageRow).getByRole("link", { name: "火山方舟" });
  expect(channelLink.textContent).toBe("火山方舟");
  expect(channelLink.firstElementChild?.getAttribute("src")).toBe(
    "/brand/providers/volcengine.svg",
  );
  expect(channelLink.getAttribute("href")).toBe(
    `/admin/providers?provider=volcengine_ark#channel-${supplier}`,
  );
  expect(within(table).queryByText("unfinished-upstream")).toBeNull();
  expect(within(table).queryByText("Pending model")).toBeNull();
  expect(
    within(toolbar).getByRole("button", { name: "新增接入" }),
  ).toBeTruthy();
  selectAbility("视频");
  expect(await screen.findByText("Video model")).toBeTruthy();
  expect(within(table).queryByText("Image model")).toBeNull();
  selectAbility("图片");
  expect(await screen.findByText("Image model")).toBeTruthy();
  expect(within(table).queryByText("Video model")).toBeNull();
  selectAbility("全部");
  expect(await screen.findByText("Video model")).toBeTruthy();
  expect(within(table).getByText("Image model")).toBeTruthy();
  const filters = screen.getByRole("group", { name: "列表查询" });
  const search = within(filters).getByRole("searchbox", {
    name: "搜索模型或渠道",
  });
  fireEvent.change(search, { target: { value: "  VIDEO-UPSTREAM " } });
  expect(within(table).queryByText("Image model")).toBeNull();
  expect(within(table).getByText("Video model")).toBeTruthy();
  await chooseOption("模型可用状态", "可用");
  expect(within(table).queryByText("Video model")).toBeNull();
  await chooseOption("模型可用状态", "不可用");
  expect(within(table).getByText("Video model")).toBeTruthy();
  const gridView = within(toolbar).getByRole("radio", { name: "网格视图" });
  fireEvent.click(gridView);
  expect(gridView.getAttribute("data-state")).toBe("on");
  const grid = await screen.findByRole("list", { name: "已接入模型网格" });
  expect(within(grid).getByText("Video model")).toBeTruthy();
  expect(within(grid).getByText("不可用")).toBeTruthy();
  const gridChannel = within(grid).getByRole("link", { name: "火山方舟" });
  expect(gridChannel.textContent).toBe("火山方舟");
  expect(gridChannel.getAttribute("href")).toBe(
    `/admin/providers?provider=volcengine_ark#channel-${videoSupplier}`,
  );
  fireEvent.click(within(grid).getByRole("button", { name: "查看型号" }));
  const details = await screen.findByRole("dialog", { name: "查看型号" });
  expect(within(details).getByText(/Video model/)).toBeTruthy();
  expect(
    within(details).queryByRole("button", { name: "发布售价" }),
  ).toBeNull();
  fireEvent.keyDown(details, { key: "Escape" });
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(gridView.getAttribute("data-state")).toBe("on");
  fireEvent.click(within(toolbar).getByRole("radio", { name: "列表视图" }));
  expect(await screen.findByRole("table", { name: "已接入模型" })).toBeTruthy();
  fireEvent.click(within(toolbar).getByRole("button", { name: "新增接入" }));
  expect(await screen.findByRole("dialog", { name: "新增接入" })).toBeTruthy();
});

it("defaults text model sale rates to the supplier tariff and saves an override", async () => {
  const preset = {
    key: "version/seed-pro",
    provider: "火山方舟",
    adapter: "volcengine_ark",
    name: "Doubao Seed 2.1 Pro",
    upstream: "doubao-seed-2-1-pro-260915",
    base_url: "https://ark.cn-beijing.volces.com/api/v3",
    capability: "text.generate",
    modes: ["text_to_text"],
    fields: [],
    rates: ["缓存存储 ¥0.017 / 百万 Token / 小时"],
    currency: "CNY",
    request_micros: null,
    price_snapshot: "b".repeat(64),
    token_price: {
      input: 6_000_000,
      cache_read: 1_200_000,
      output: 30_000_000,
    },
    concurrency: 2,
    rpm: 30,
  };
  serveOnboardingConfiguration({
    model_presets: [preset],
    key_endpoints: [{ provider: preset.adapter, base_url: preset.base_url }],
  });
  render(<AiServiceAdmin entry="providers" />);
  fireEvent.click(await screen.findByRole("button", { name: "新增接入" }));
  const dialog = screen.getByRole("dialog", { name: "新增接入" });
  fireEvent.click(
    within(dialog).getByRole("option", { name: /^Doubao Seed 2\.1 Pro/ }),
  );
  expect(
    within(dialog).getByLabelText<HTMLInputElement>("销售输入价").value,
  ).toBe("6");
  expect(
    within(dialog).getByLabelText<HTMLInputElement>("销售输出价").readOnly,
  ).toBe(true);
  fireEvent.click(
    within(dialog).getByRole("checkbox", { name: "自定义销售基准" }),
  );
  const output = within(dialog).getByLabelText<HTMLInputElement>("销售输出价");
  expect(output.value).toBe("30");
  fireEvent.click(within(dialog).getByRole("button", { name: "更多设置" }));
  expect(
    within(dialog).getByLabelText<HTMLInputElement>("销售缓存读取价").value,
  ).toBe("1.2");
  fireEvent.change(output, { target: { value: "31" } });
  const body = await submitPresetChannel();
  expect(body).toMatchObject({
    expected_snapshot: preset.price_snapshot,
    sale_override: {
      input: 6_000_000,
      output: 31_000_000,
      cache_read: 1_200_000,
      currency: "CNY",
    },
  });
  expect(body.route).not.toHaveProperty("purchase");
});

it.each(["1", "1.5"])(
  "keeps the USD supplier snapshot as the sale basis at %s times its rate",
  async (multiplier) => {
    const preset = {
      key: "version/gpt",
      provider: "OpenRouter",
      adapter: "openrouter",
      name: "GPT example",
      onboarding_name: "GPT example · OpenRouter",
      upstream: "openai/gpt-example",
      base_url: "https://openrouter.ai/api/v1",
      capability: "text.generate",
      fields: [],
      rates: [],
      currency: "USD",
      price_fx: "6.7075",
      request_micros: null,
      price_snapshot: "b".repeat(64),
      token_price: { input: 1_000_000, cache_read: 100_000, output: 2_000_000 },
    };
    serveOnboardingConfiguration({
      model_presets: [preset],
      key_endpoints: [{ provider: preset.adapter, base_url: preset.base_url }],
    });
    render(<AiServiceAdmin entry="providers" />);
    fireEvent.click(await screen.findByRole("button", { name: "新增接入" }));
    const dialog = screen.getByRole("dialog", { name: "新增接入" });
    fireEvent.click(
      within(dialog).getByRole("option", { name: /^GPT example/ }),
    );
    expect(
      within(dialog).getByLabelText<HTMLInputElement>("销售输入价").value,
    ).toBe("1");
    fireEvent.click(within(dialog).getByRole("button", { name: "更多设置" }));
    expect(
      within(dialog).getByLabelText<HTMLInputElement>("销售汇率").value,
    ).toBe("6.7075");
    if (multiplier !== "1") {
      fireEvent.change(within(dialog).getByLabelText("销售倍率"), {
        target: { value: multiplier },
      });
    }
    const body = await submitPresetChannel();
    expect(body).toMatchObject({
      model: { name: preset.onboarding_name, preset_key: preset.key },
      expected_snapshot: preset.price_snapshot,
      multiplier,
      discount: "1",
    });
    expect(body).not.toHaveProperty("sale_override");
    expect(body.route).not.toHaveProperty("purchase");
    expect(body.model).not.toHaveProperty("price");
  },
);

it.each([
  { currency: "CNY", fx: "1", message: "该规格暂无可执行的供应商价目。" },
  { currency: "USD", fx: null, message: "缺少有效的人民币汇率。" },
])(
  "keeps the channel and wallet untouched when the $currency supplier price is unavailable",
  async ({ currency, fx, message }) => {
    serveOnboardingConfiguration({
      model_presets: [
        {
          key: "version/pending",
          provider: "示例供应商",
          adapter: "openai",
          name: "待核价型号",
          upstream: "pending-price",
          base_url: mediaDriver.base_url,
          capability: "text.generate",
          fields: [],
          rates: ["参考费率尚待核定"],
          currency,
          price_fx: fx,
          token_price: null,
        },
      ],
    });
    render(<AiServiceAdmin entry="providers" />);
    fireEvent.click(await screen.findByRole("button", { name: "新增接入" }));
    const dialog = screen.getByRole("dialog", { name: "新增接入" });
    fireEvent.click(
      within(dialog).getByRole("option", { name: /^待核价型号/ }),
    );
    expect(within(dialog).getByText(message)).toBeTruthy();
    const next = within(dialog).getByRole<HTMLButtonElement>("button", {
      name: "继续配置渠道",
    });
    expect(next.disabled).toBe(true);
    fireEvent.click(next);
    expect(within(dialog).queryByLabelText("API Key")).toBeNull();
    expect(send.mock.calls.map(([path]) => path)).toEqual([
      "/api/ai/admin/configuration",
    ]);
  },
);

it("uses the supplier video price for the selected output resolution", async () => {
  const preset = {
    key: "version/seedance",
    provider: "火山方舟",
    adapter: "volcengine_ark",
    name: "Seedance 2.5",
    upstream: "doubao-seedance-2-5-260628",
    base_url: "https://ark.cn-beijing.volces.com/api/v3",
    capability: "video.generate",
    modes: ["text2video"],
    fields: [],
    rates: [],
    currency: "CNY",
    request_micros: null,
    price_snapshots: { "720p": "7".repeat(64), "1080p": "8".repeat(64) },
    video_estimate: {
      resolutions: {
        "720p": { cny_per_million_without_video: 70, geometries: {} },
        "1080p": { cny_per_million_without_video: 77, geometries: {} },
      },
    },
    concurrency: 2,
    rpm: 30,
  };
  send.mockResolvedValueOnce({
    model_presets: [preset],
    media_drivers: [
      {
        key: preset.adapter,
        name: preset.provider,
        base_url: preset.base_url,
        region: "domestic",
        parameters: { "video.generate": [] },
        custom_url: false,
      },
    ],
  });
  render(<AiServiceAdmin entry="providers" />);
  fireEvent.click(await screen.findByRole("button", { name: "新增接入" }));
  const dialog = screen.getByRole("dialog", { name: "新增接入" });
  fireEvent.click(
    within(dialog).getByRole("option", { name: /^Seedance 2\.5/ }),
  );
  expect(within(dialog).getByText(/选择供应商支持的分辨率/)).toBeTruthy();
  await chooseOption("输出分辨率", "720p");
  expect(
    within(dialog).getByLabelText<HTMLInputElement>("销售视频 Token 单价")
      .value,
  ).toBe("70");
  await chooseOption("输出分辨率", "1080p");
  expect(
    within(dialog).getByLabelText<HTMLInputElement>("销售视频 Token 单价")
      .value,
  ).toBe("77");
});

it("carries a selected supplier preset through draft and procurement without a key", async () => {
  const preset = {
    key: "version/seed-tts",
    provider: "豆包语音",
    adapter: "volcengine_speech",
    name: "豆包语音合成 2.0",
    upstream: "seed-tts-2.0",
    base_url: "https://openspeech.bytedance.com/api/v3",
    capability: "audio.generate",
    modes: ["text2audio"],
    fields: [
      {
        field: "speaker",
        label: "音色",
        type: "string",
        default: "demo-voice",
      },
    ],
    concurrency: 2,
    rpm: 30,
    rates: ["¥0.123456 / 次"],
    currency: "CNY",
    request_micros: 123456,
    price_snapshot: "f".repeat(64),
    price_source_url: "https://pricing.example.test/speech",
  };
  serveOnboardingConfiguration({
    key_endpoints: [{ provider: preset.adapter, base_url: preset.base_url }],
    model_presets: [preset],
    media_drivers: [
      {
        key: preset.adapter,
        name: preset.provider,
        base_url: preset.base_url,
        region: "domestic",
        parameters: { "audio.generate": ["speaker"] },
        custom_url: false,
      },
    ],
  });
  render(<AiServiceAdmin entry="providers" />);
  fireEvent.click(await screen.findByRole("button", { name: "新增接入" }));
  const dialog = screen.getByRole("dialog", { name: "新增接入" });
  fireEvent.click(
    within(dialog).getByRole("option", { name: new RegExp(preset.name) }),
  );
  expect(screen.getByRole("dialog", { name: "新增接入" })).toBe(dialog);
  const reference = screen.getByRole("button", { name: "供应商参考价" });
  expect(reference.getAttribute("aria-expanded")).toBe("false");
  fireEvent.click(reference);
  expect(screen.getByText("¥0.123456 / 次")).toBeTruthy();
  expect(
    screen.getByRole("link", { name: "供应商价目" }).getAttribute("href"),
  ).toBe(preset.price_source_url);
  expect(screen.getByLabelText<HTMLInputElement>("销售按次价").value).toBe(
    "0.123456",
  );
  const policy = screen.getByRole("checkbox", {
    name: "已审核供应商成功输出策略",
  });
  expect(policy.getAttribute("aria-checked")).toBe("false");
  fireEvent.click(policy);
  const settings = screen.getByRole("button", { name: "更多设置" });
  expect(settings.getAttribute("aria-expanded")).toBe("false");
  fireEvent.click(settings);
  expect(settings.getAttribute("aria-expanded")).toBe("true");
  expect(screen.getByLabelText<HTMLInputElement>("销售模型名称").value).toBe(
    preset.name,
  );
  fireEvent.click(settings);
  const body = await submitPresetChannel();
  expect(body).toMatchObject({
    expected_snapshot: preset.price_snapshot,
    model: {
      preset_key: preset.key,
      modes: ["text2audio"],
      output_policy: "provider_success_v1",
      parameters: { speaker: { type: "string", default: "demo-voice" } },
    },

    multiplier: "1",
    discount: "1",
  });
  for (const field of ["upstream_model", "base_url", "group"])
    expect(body.route).not.toHaveProperty(field);
  expect(body).not.toHaveProperty("scope_id");
  expect(body).not.toHaveProperty("key");
  expect(body).not.toHaveProperty("sale_override");
  expect(body.route).not.toHaveProperty("purchase");
});

it("shows platform validation budget errors in one centered toast and keeps the unsaved key for retry", async () => {
  const draft = { ...review, plan: { ...review.plan, credits: 120 } };
  let confirmed = false;
  send.mockImplementation(async (path: string) => {
    if (path.endsWith("configuration")) {
      return {
        models: [{ model, enabled: false, draft: true }],
        onboarding: [draft],
        routes: [],
        credentials: [],
        quotas: [],
        unknown: [],
      };
    }
    if (path.endsWith("/verify") && !confirmed) {
      throw new RequestError("budget_exceeded", 402);
    }
    return confirmed ? { ...draft, state: "verifying" } : draft;
  });
  render(<AiServiceAdmin entry="providers" />);
  fireEvent.click(await screen.findByRole("button", { name: "新增接入" }));
  const dialog = screen.getByRole("dialog", { name: "新增接入" });
  fireEvent.click(
    within(dialog).getByRole("option", { name: /^text\/default/ }),
  );
  const key = await within(dialog).findByLabelText<HTMLInputElement>("API Key");
  fireEvent.change(key, { target: { value: "fixture-key" } });
  fireEvent.click(
    within(dialog).getByRole("checkbox", {
      name: "确认生成试跑，平台最多支付 ¥0.0005",
    }),
  );
  fireEvent.click(within(dialog).getByRole("button", { name: "确认并试跑" }));
  const feedback = await findFeedback("超出预算上限，请核对后重试");
  expect(
    feedback.closest("[data-sonner-toaster]")?.getAttribute("data-x-position"),
  ).toBe("center");
  expect(within(dialog).queryByText("操作未完成")).toBeNull();
  expect(key.value).toBe("fixture-key");
  expect(localStorage.length).toBe(0);
  expect(sessionStorage.length).toBe(0);
  confirmed = true;
  fireEvent.click(within(dialog).getByRole("button", { name: "确认并试跑" }));
  expect(await within(dialog).findByText("验证中")).toBeTruthy();
  expect(within(dialog).queryByLabelText("API Key")).toBeNull();
  expect(key.value).toBe("");
});

it("enables a Seedance channel after a zero-credit credential check", async () => {
  const draft = {
    ...review,
    plan: {
      method: "read_only_key",
      credits: 0,
      purchase_micros: 0,
      probes: [],
    },
  };
  let live = false;
  send.mockImplementation(async (path: string) => {
    if (path.endsWith("configuration")) {
      return {
        models: [{ model, enabled: live, draft: !live }],
        onboarding: [
          live ? { ...draft, state: "active", available: true } : draft,
        ],
        routes: live
          ? [
              {
                route: { ...mediaRoute, id: verificationID, model_id: modelID },
                enabled: true,
              },
            ]
          : [],
        credentials: live
          ? [{ id: credential, supplier_id: supplier, state: "active" }]
          : [],
        quotas: [],
        unknown: [],
      };
    }
    if (path.endsWith("/verify")) live = true;
    return live ? { ...draft, state: "active", available: true } : draft;
  });
  render(<AiServiceAdmin entry="providers" />);
  fireEvent.click(await screen.findByRole("button", { name: "新增接入" }));
  const dialog = screen.getByRole("dialog", { name: "新增接入" });
  fireEvent.click(
    within(dialog).getByRole("option", { name: /^text\/default/ }),
  );
  const key = await within(dialog).findByLabelText("API Key");
  expect(within(dialog).getByText("只读鉴权 · 0 积分")).toBeTruthy();
  fireEvent.change(key, { target: { value: "simulated-key" } });
  fireEvent.click(within(dialog).getByRole("button", { name: "保存接入" }));
  expect(await within(dialog).findByRole("status")).toBeTruthy();
  await findFeedback("接入已保存");
  expect(send).toHaveBeenCalledWith(
    `/api/ai/admin/onboarding/${verificationID}/verify`,
    expect.objectContaining({
      data: { key: "simulated-key", purchase_micros: 0 },
    }),
  );
  expect(within(dialog).getByRole("status").textContent).toBe("可用");
  expect(
    within(dialog).getByText("已通过只读鉴权，接入时未执行生成试跑。"),
  ).toBeTruthy();
  fireEvent.click(within(dialog).getByRole("button", { name: "更换型号" }));
  fireEvent.click(
    await within(dialog).findByRole("option", { name: /^text\/default.*可用/ }),
  );
  expect(await within(dialog).findByText("可用")).toBeTruthy();
  expect(within(dialog).queryByLabelText("API Key")).toBeNull();
  expect(
    send.mock.calls.filter(([path]) => path.endsWith("/verify")),
  ).toHaveLength(1);
});

it("follows the original paid verification to completion without another confirmation", async () => {
  let submitted = false;
  const path = `/api/ai/admin/onboarding/${verificationID}`;
  send.mockImplementation(async (url: string) => {
    if (url.endsWith("/configuration"))
      return {
        models: [{ model, enabled: submitted, draft: !submitted }],
        onboarding: [review],
      };
    if (url === path + "/verify") {
      submitted = true;
      return { ...review, state: "verifying" };
    }
    if (url === path)
      return submitted
        ? {
            ...review,
            state: "active",
            available: true,
            progress: [{ request_id: credential, state: "settled" }],
          }
        : review;
    throw new Error("Unexpected request " + url);
  });
  render(<AiServiceAdmin entry="providers" />);
  fireEvent.click(await screen.findByRole("button", { name: "新增接入" }));
  const dialog = screen.getByRole("dialog", { name: "新增接入" });
  fireEvent.click(
    within(dialog).getByRole("option", { name: /^text\/default/ }),
  );
  fireEvent.change(await within(dialog).findByLabelText("API Key"), {
    target: { value: "fixture-key" },
  });
  fireEvent.click(
    within(dialog).getByRole("checkbox", { name: /确认生成试跑/ }),
  );
  fireEvent.click(within(dialog).getByRole("button", { name: "确认并试跑" }));
  expect(await within(dialog).findByText("可用")).toBeTruthy();
  expect(
    within(dialog).getByText("生成试跑已完成，已结算 1 次。"),
  ).toBeTruthy();
  expect(
    send.mock.calls.filter(([url]) => url === path + "/verify"),
  ).toHaveLength(1);
});

it("requires a positive availability receipt before declaring a saved connection usable", async () => {
  send.mockImplementation(async (url: string) =>
    url.endsWith("/configuration")
      ? { models: [{ model, enabled: true }], onboarding: [review] }
      : { ...review, state: "active" },
  );
  render(<AiServiceAdmin entry="providers" />);
  fireEvent.click(await screen.findByRole("button", { name: "新增接入" }));
  const dialog = screen.getByRole("dialog", { name: "新增接入" });
  fireEvent.click(
    within(dialog).getByRole("option", { name: /^text\/default/ }),
  );
  expect(await within(dialog).findByText("可用状态待核实")).toBeTruthy();
  expect(within(dialog).queryByText("可用")).toBeNull();
});

it("previews whole credits and publishes only the edited sale price", async () => {
  const route = { ...mediaRoute, id: verificationID };
  const saleURL = `/api/ai/admin/models/${modelID}/price`;
  let published = false;
  send.mockImplementation(async (path: string) => {
    if (path.endsWith("/configuration"))
      return {
        models: [
          {
            model: {
              ...model,
              sale_version: published ? 4 : 3,
              price: { ...price, multiplier: published ? "1.25" : "1" },
            },
            enabled: true,
          },
        ],
        routes: [{ route, provider_key: "volcengine_ark", enabled: true }],
        credentials: [
          { id: credential, supplier_id: supplier, state: "active" },
        ],
      };
    if (path === `${saleURL}/preview`) return { credits: 2 };
    if (path === saleURL) {
      published = true;
      return { ...model, sale_version: 4 };
    }
    throw new Error("Unexpected mutation");
  });
  render(<AiServiceAdmin />);
  const edit = await screen.findByRole("button", { name: "编辑售价" });
  fireEvent.click(edit);
  const editor = await screen.findByRole("dialog", { name: "编辑售价" });
  const multiplier = await screen.findByLabelText("倍率");
  expect(screen.queryByText("采购价")).toBeNull();
  expect(editor.textContent).toContain(model.name);
  fireEvent.change(multiplier, { target: { value: "1.25" } });
  fireEvent.click(screen.getByRole("button", { name: "预览积分" }));
  expect(await screen.findByText("预计 2 积分")).toBeTruthy();
  const editedPrice = { ...price, multiplier: "1.25" };
  expect(send).toHaveBeenCalledWith(
    `${saleURL}/preview`,
    expect.objectContaining({
      data: {
        version: 3,
        price: editedPrice,
        usage: { input: 1000, output: 1000 },
      },
    }),
  );
  expect(send.mock.calls.map(([path]) => path)).toEqual([
    "/api/ai/admin/configuration",
    `${saleURL}/preview`,
  ]);
  fireEvent.click(screen.getByRole("button", { name: "发布售价" }));
  const dialog = screen.getByRole("alertdialog");
  expect(
    within(dialog).getByText(
      "新报价立即使用新售价，已确认的任务仍按原价结算。",
    ),
  ).toBeTruthy();
  const confirm = within(dialog).getByRole<HTMLButtonElement>("button", {
    name: "确认发布",
  });
  await waitFor(() => expect(confirm.disabled).toBe(false));
  fireEvent.click(confirm);
  await findFeedback("售价已发布。");
  expect(send.mock.calls.at(2)).toEqual([
    saleURL,
    expect.objectContaining({
      method: "PUT",
      data: { version: 3, price: editedPrice },
    }),
  ]);
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  fireEvent.click(screen.getByRole("button", { name: "编辑售价" }));
  await waitFor(() =>
    expect(screen.getByLabelText<HTMLInputElement>("倍率").value).toBe("1.25"),
  );
});

it("previews the current supplier snapshot at 1× with no discount and waits for explicit publication", async () => {
  const preset = {
    key: "version/source",
    provider: "火山方舟",
    adapter: "volcengine_ark",
    name: "供应商模型",
    upstream: "supplier-sku",
    base_url: "https://ark.cn-beijing.volces.com/api/v3",
    capability: "text.generate",
    fields: [],
    rates: [],
    currency: "CNY",
    price_snapshot: "3".repeat(64),
  };
  const current = {
    ...model,
    preset_key: preset.key,
    sale_version: 4,
    price: { ...price, multiplier: "1.5", discount: "0.8" },
  };
  const saleURL = `/api/ai/admin/models/${modelID}/price`;
  const route = {
    ...mediaRoute,
    id: verificationID,
    protocol: "chat",
    base_url: preset.base_url,
    upstream_model: preset.upstream,
  };
  send.mockImplementation(async (path: string) => {
    if (path.endsWith("/configuration"))
      return {
        models: [{ model: current, enabled: true }],
        model_presets: [preset],
        routes: [{ route, provider_key: preset.adapter, enabled: true }],
        credentials: [
          { id: credential, supplier_id: supplier, state: "active" },
        ],
      };
    if (path === `${saleURL}/preview`) return { credits: 9 };
    if (path === saleURL) return { ...current, sale_version: 5, price };
    throw new Error("Unexpected request: " + path);
  });
  render(<AiServiceAdmin entityID={modelID} />);
  const restore = await screen.findByRole("button", { name: "恢复默认定价" });
  expect(screen.getByLabelText<HTMLInputElement>("倍率").value).toBe("1.5");
  expect(screen.getByLabelText<HTMLInputElement>("折扣").value).toBe("0.8");
  fireEvent.click(restore);
  const prompt = await screen.findByRole("alertdialog");
  expect(
    within(prompt).getByText(/1 倍和 10 折，本次样例预计 9 积分/),
  ).toBeTruthy();
  const policy = {
    version: 4,
    pricing_mode: "supplier",
    expected_snapshot: preset.price_snapshot,
    price: expect.objectContaining({ multiplier: "1", discount: "1" }),
  };
  expect(send).toHaveBeenCalledWith(
    `${saleURL}/preview`,
    expect.objectContaining({
      data: expect.objectContaining({
        ...policy,
        usage: { input: 1000, output: 1000 },
      }),
    }),
  );
  expect(send.mock.calls.filter(([path]) => path === saleURL)).toHaveLength(0);
  const publish = within(prompt).getByRole<HTMLButtonElement>("button", {
    name: "确认发布",
  });
  await waitFor(() => expect(publish.disabled).toBe(false));
  fireEvent.click(publish);
  await findFeedback("售价已发布。");
  expect(send.mock.calls.filter(([path]) => path === saleURL)).toEqual([
    [
      saleURL,
      expect.objectContaining({
        method: "PUT",
        data: expect.objectContaining(policy),
      }),
    ],
  ]);
});

it("shows provider logos in account onboarding and exposes presets without opening advanced settings", async () => {
  const baseURL = "https://api.deepseek.com";
  send.mockResolvedValueOnce({
    supplier_accounts: [
      {
        id: supplier,
        credential_id: credential,
        name: "主账号",
        provider: "deepseek",
        quota_group: "primary",
        state: "active",
        bindings: [],
      },
    ],
    key_endpoints: [{ provider: "deepseek", base_url: baseURL }],
    model_presets: [
      {
        key: "deepseek/flash",
        provider: "DeepSeek",
        adapter: "deepseek",
        name: "DeepSeek Flash",
        upstream: "deepseek-flash",
        capability: "text.generate",
        fields: [],
        modes: [],
        rates: [],
        base_url: baseURL,
        currency: "CNY",
        request_micros: null,
      },
    ],
  });
  render(<AiServiceAdmin />);
  fireEvent.click(await screen.findByRole("button", { name: "新增接入" }));
  const dialog = within(screen.getByRole("dialog", { name: "新增接入" }));
  for (const label of ["供应商", "供应商账号"]) {
    expect(
      dialog
        .getByRole("combobox", { name: label })
        .querySelector("img")
        ?.getAttribute("src"),
    ).toBe("/brand/providers/deepseek.svg");
  }
  expect(dialog.queryByLabelText("API Key")).toBeNull();
  await chooseOption("供应商账号", "使用新 API Key");
  expect(dialog.queryByRole("checkbox", { name: "DeepSeek Flash" })).toBeNull();
  send.mockResolvedValueOnce({
    ticket: "preview",
    granted: ["deepseek/flash"],
  });
  fireEvent.change(dialog.getByLabelText("API Key"), {
    target: { value: "sample" },
  });
  fireEvent.click(dialog.getByRole("button", { name: "获取模型" }));
  await dialog.findByRole("checkbox", { name: "DeepSeek Flash" });
  expect(dialog.getByLabelText<HTMLInputElement>("API Key").type).toBe(
    "password",
  );
  const advanced = dialog.getByRole("button", {
    name: "高级配置",
  });
  expect(advanced.getAttribute("aria-expanded")).toBe("false");
  fireEvent.click(dialog.getByRole("checkbox", { name: "DeepSeek Flash" }));
  expect(dialog.getByText("模型预设（已选 1 个）")).toBeTruthy();
  fireEvent.click(dialog.getByRole("button", { name: "取消" }));
  expect(
    screen.getByRole("alertdialog", { name: "离开当前表单？" }),
  ).toBeTruthy();
  expect(send.mock.calls.map(([path]) => path)).toEqual([
    "/api/ai/admin/configuration",
    "/api/ai/admin/supplier-accounts/discover",
  ]);
});

it("opens the exact supplier preset with its original rates before preparing a channel", async () => {
  send.mockResolvedValueOnce({
    model_presets: [
      {
        key: "version/seed",
        provider: "火山方舟",
        adapter: "volcengine_ark",
        name: "Seed",
        upstream: "doubao-seed",
        capability: "text.generate",
        rates: ["输入 ¥6、输出 ¥30 / 百万 Token", "缓存命中 ¥1.2 / 百万 Token"],
        fields: [],
        modes: ["text_to_text"],
        currency: "CNY",
        request_micros: null,
        price_snapshot: "b".repeat(64),
        token_price: {
          input: 6_000_000,
          cache_read: 1_200_000,
          output: 30_000_000,
        },
        base_url: "https://ark.cn-beijing.volces.com/api/v3",
        price_source_url: "https://www.volcengine.com/docs/82379",
      },
      {
        key: "version/gpt",
        provider: "OpenAI",
        adapter: "openai",
        name: "GPT Image",
        upstream: "gpt-image",
        capability: "image.generate",
        rates: ["按图像 Token 计费"],
      },
    ],
  });
  render(<SuppliersPage />);
  const table = await screen.findByRole("table", { name: "供应商服务" });
  expect(within(table).getByText("GPT Image")).toBeTruthy();
  expect(
    within(table).getByText("输入 ¥6、输出 ¥30 / 百万 Token"),
  ).toBeTruthy();
  expect(within(table).getByText("缓存命中 ¥1.2 / 百万 Token")).toBeTruthy();
  await chooseOption("供应商", "火山方舟");
  expect(within(table).queryByText("GPT Image")).toBeNull();

  fireEvent.click(within(table).getByRole("button", { name: "查看 Seed" }));
  const dialog = screen.getByRole("dialog", { name: "Seed" });
  expect(
    within(dialog).getByText("输入 ¥6、输出 ¥30 / 百万 Token"),
  ).toBeTruthy();
  expect(
    within(dialog)
      .getByRole("link", { name: "供应商价目" })
      .getAttribute("href"),
  ).toBe("https://www.volcengine.com/docs/82379");
  fireEvent.click(within(dialog).getByRole("button", { name: "接入此预设" }));
  const setup = await screen.findByRole("dialog", { name: "新增接入" });
  const selectedModel = within(setup).getByRole("heading", { name: "Seed" });
  expect(selectedModel.title).toBe("doubao-seed");
  expect(selectedModel.querySelector("img")?.getAttribute("src")).toBe(
    "/brand/providers/volcengine.svg",
  );
  expect(within(setup).queryByText("doubao-seed")).toBeNull();
  const sale = within(setup).getByLabelText<HTMLInputElement>("销售输入价");
  expect(sale.value).toBe("6");
  expect(sale.readOnly).toBe(true);
  expect(send.mock.calls.map(([path]) => path)).toEqual([
    "/api/ai/admin/configuration",
  ]);
});

it("复用同一管理员在 AI 服务页面间已读取的配置，仍支持手动刷新", async () => {
  const reads = () =>
    send.mock.calls.filter(([path]) => path === "/api/ai/admin/configuration");
  const cache = new Map();
  const wrapper = (entry: "models" | "providers") => (
    <SWRConfig value={{ provider: () => cache }}>
      <AiServiceAdmin entry={entry} />
    </SWRConfig>
  );
  const view = renderWithFeedback(wrapper("models"));
  const refresh = await screen.findByRole("button", { name: "刷新配置" });
  await waitFor(() => expect(refresh.hasAttribute("disabled")).toBe(false));
  expect(reads()).toHaveLength(1);
  view.rerender(wrapper("providers"));
  await waitFor(() =>
    expect(
      screen.getByRole("button", { name: "刷新配置" }).hasAttribute("disabled"),
    ).toBe(false),
  );
  expect(reads()).toHaveLength(1);
  fireEvent.click(screen.getByRole("button", { name: "刷新配置" }));
  await waitFor(() => expect(reads()).toHaveLength(2));
});

it("从供应商目录接入时自动勾选对应型号，仅在发现阶段提交密钥", async () => {
  const base_url = "https://api.openai.com/v1";
  const preset = {
    key: "openai/sol",
    provider: "OpenAI",
    adapter: "openai",
    name: "GPT Sol",
    upstream: "gpt-6.1-sol",
    capability: "text.generate",
    fields: [],
    modes: ["text_to_text"],
    rates: [],
    currency: "USD",
    request_micros: null,
    base_url,
    price_snapshot: "a".repeat(64),
  };
  const config = {
    supplier_accounts: [],
    key_endpoints: [{ provider: "openai", base_url }],
    model_presets: [preset],
  };
  send
    .mockResolvedValueOnce(config)
    .mockResolvedValueOnce({ ticket: "verified", granted: [preset.key] })
    .mockResolvedValueOnce([{ key: preset.key, state: "active" }])
    .mockResolvedValueOnce(config);
  render(<AiServiceAdmin entry="suppliers" />);
  fireEvent.click(await screen.findByRole("button", { name: "查看 GPT Sol" }));
  fireEvent.click(screen.getByRole("button", { name: "接入此预设" }));
  const dialog = within(
    await screen.findByRole("dialog", { name: "新增接入" }),
  );
  expect(dialog.queryByLabelText("销售输入价")).toBeNull();
  fireEvent.change(dialog.getByLabelText("API Key"), {
    target: { value: " fixture " },
  });
  fireEvent.click(dialog.getByRole("button", { name: "获取模型" }));
  await dialog.findByText(/已确认 1 个型号权限/);
  expect(dialog.queryByText("单型号配置")).toBeNull();
  expect(send).toHaveBeenCalledWith(
    "/api/ai/admin/supplier-accounts/discover",
    expect.objectContaining({
      data: expect.objectContaining({ key: "fixture", preset: preset.key }),
    }),
  );
  expect((dialog.getByLabelText("API Key") as HTMLInputElement).value).toBe("");
  expect(
    dialog
      .getByRole("checkbox", { name: "GPT Sol" })
      .getAttribute("aria-checked"),
  ).toBe("true");
  fireEvent.click(dialog.getByRole("button", { name: "保存接入" }));
  await waitFor(() =>
    expect(send).toHaveBeenCalledWith(
      "/api/ai/admin/supplier-accounts/onboard",
      expect.objectContaining({
        data: expect.objectContaining({
          provider: "openai",
          ticket: "verified",
          presets: [{ key: preset.key, snapshot: preset.price_snapshot }],
        }),
      }),
    ),
  );
});

it("shows each persisted route without collapsing separate channel records", async () => {
  send.mockResolvedValueOnce({
    models: [
      {
        model: { ...model, protocol: "media", capability: "image.generate" },
        enabled: true,
      },
    ],
    routes: [false, true].map((enabled, index) => ({
      route: {
        ...mediaRoute,
        id: index ? "66666666-6666-4666-8666-666666666666" : verificationID,
        group: index ? "primary" : "legacy",
      },
      enabled,
      provider_key: "openai",
    })),
    credentials: [{ id: credential, supplier_id: supplier, state: "active" }],
    quotas: [],
    unknown: [],
    onboarding: [],
  });
  render(<ModelsPage />);
  const table = await screen.findByRole("table", { name: "已接入模型" });
  expect(within(table).getAllByText("gpt-image-1")).toHaveLength(2);
  expect(within(table).getByText("可用")).toBeTruthy();
  expect(within(table).getByText("不可用")).toBeTruthy();
});

it("keeps channel overview and account navigation beside the page controls", async () => {
  const { PageToolsProvider } =
    require("@/components/layout/page-toolbar") as typeof import("@/components/layout/page-toolbar");
  send.mockResolvedValue({
    models: [
      {
        model: { ...model, protocol: "media", capability: "image.generate" },
        enabled: true,
      },
    ],
    routes: [
      {
        route: { ...mediaRoute, id: verificationID },
        enabled: true,
        provider_key: "openai",
      },
    ],
    credentials: [{ id: credential, supplier_id: supplier, state: "active" }],
    quotas: [],
    unknown: [],
    onboarding: [],
  });
  for (const provider of [undefined, "openai"]) {
    const page = await ProvidersPage({
      searchParams: Promise.resolve({ provider }),
    });
    const result = render(<PageToolsProvider>{page}</PageToolsProvider>);
    await screen.findByRole("table", {
      name: provider ? "供应商路由" : "供应商",
    });
    const nav = await screen.findByRole("navigation", { name: "渠道视图" });
    const active = within(nav).getByRole("link", {
      name: provider ? "模型路由" : "账号",
      current: "page",
    });
    expect(active.classList.contains("workspace-tab")).toBe(true);
    expect(
      within(nav)
        .getByRole("link", { name: "接入记录" })
        .classList.contains("workspace-tab"),
    ).toBe(true);
    const tools = screen.getByRole("group", { name: "渠道操作" });
    expect(nav.closest(".product-page-bar")).toBeTruthy();
    expect(nav.closest(".product-page-bar")).toBe(
      tools.closest(".product-page-bar"),
    );
    result.unmount();
  }
});
