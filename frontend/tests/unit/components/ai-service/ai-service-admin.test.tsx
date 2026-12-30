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
  stubGlobal,
  restoreGlobals,
} from "../../../test-mocks";

jest.doMock("@/lib/request", () => ({
  ...jest.requireActual<typeof import("@/lib/request")>("@/lib/request"),
  request: mockFn(),
}));

const { UnifiedGatewayConsole } =
  require("@/components/ai-service/unified-gateway-console") as typeof import("@/components/ai-service/unified-gateway-console");
const { request } = require("@/lib/request") as typeof import("@/lib/request");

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

describe("Unified AI Gateway Console", () => {
  let calls: RequestCall[];

  beforeEach(() => {
    calls = [];
    mockedFunction(request).mockReset();
  });

  afterEach(() => {
    cleanup();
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

  it("pages a discovered directory without resending the key or submitting reference prices", async () => {
    const { ChannelEditorDialog } =
      require("@/components/ai-service/channel-editor-dialog") as typeof import("@/components/ai-service/channel-editor-dialog");
    const models = Array.from({ length: 21 }, (_, i) => ({
      id: "fixture-" + i,
      capability: "chat",
      price_reference: { currency: "USD", input_per_million: 999 },
    }));
    stubRequests((url) =>
      url.endsWith("/fetch-models")
        ? { verified: true, source: "live", models }
        : {},
    );
    renderWithSWR(
      <ChannelEditorDialog
        open
        presets={[
          {
            id: "deepseek",
            name: "DeepSeek",
            api_format: "openai",
            default_base_url: "https://api.deepseek.com/v1",
          },
        ]}
        onOpenChange={() => {}}
        onSaved={() => {}}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: /DeepSeek/ }));
    fireEvent.change(screen.getByLabelText("API Key"), {
      target: { value: "test-only" },
    });
    fireEvent.click(screen.getByRole("button", { name: "拉取并自选模型" }));
    fireEvent.click(await screen.findByRole("button", { name: "全选当前页" }));
    fireEvent.click(screen.getByRole("button", { name: "下一页" }));
    expect(screen.getAllByRole("checkbox")).toHaveLength(1);
    fireEvent.click(screen.getByRole("checkbox"));
    fireEvent.click(screen.getByRole("button", { name: "保存并生效" }));
    await waitFor(() =>
      expect(calls.some((c) => c.url.endsWith("/channels"))).toBe(true),
    );
    expect(calls.filter((c) => c.url.endsWith("/fetch-models"))).toHaveLength(
      1,
    );
    const body = calls.find((c) => c.url.endsWith("/channels"))!.body as {
      selected_models: unknown[];
    };
    expect(body.selected_models).toHaveLength(21);
    expect(JSON.stringify(body.selected_models)).not.toContain(
      "purchase_price",
    );
  });

  it("requests server pages, clears selection and resets search to page one", async () => {
    stubRequests((url, _, params) => {
      if (!url.endsWith("/models")) return {};
      const { page, search, page_size } =
        params as API.listAiGatewayModelsParams;
      return {
        page,
        page_size,
        total: search ? 1 : 21,
        models: [
          {
            id: "m" + page,
            code: search || "page-" + page,
            name: "示例",
            status: "disabled",
            can_toggle: true,
          },
        ],
      };
    });
    renderWithSWR(
      <UnifiedGatewayConsole actorID="admin-page" entry="models" />,
    );
    fireEvent.click(
      await screen.findByRole("checkbox", { name: "选择 page-1" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "下一页" }));
    await screen.findByRole("checkbox", { name: "选择 page-2" });
    expect(screen.queryByRole("button", { name: "删除" })).toBeNull();
    fireEvent.click(
      screen.getByRole("button", { name: "搜索模型名称、统一 ID 或供应商" }),
    );
    fireEvent.change(screen.getByRole("searchbox"), {
      target: { value: "needle" },
    });
    fireEvent.keyDown(screen.getByRole("searchbox"), { key: "Enter" });
    await screen.findByRole("checkbox", { name: "选择 needle" });
    expect(
      calls.filter((c) => c.url.endsWith("/models")).map((c) => c.body),
    ).toEqual([
      { page: 1, page_size: 20 },
      { page: 2, page_size: 20 },
      { page: 1, page_size: 20, search: "needle" },
    ]);
  });

  it("limits bulk updates to visible, eligible models and confirms before writing", async () => {
    const models = ["active", "disabled", "no_route", "pending_pricing"].map(
      (status, i) => ({
        id: "id" + i,
        name: "同名模型",
        code: (i === 0 ? "other" : "match") + "/" + i,
        status,
        can_toggle: i < 2,
        enable_skip_reason: ["已启用", undefined, "无有效线路", "待定价"][i],
        enabled: i === 0,
        capability: "chat",
      }),
    );
    stubRequests((url, _, params) =>
      url.endsWith("/models")
        ? {
            models: (params as { search?: string }).search
              ? models.slice(1)
              : models,
          }
        : {},
    );
    renderWithSWR(<UnifiedGatewayConsole actorID="admin-1" entry="models" />);
    await screen.findByRole("checkbox", { name: "选择 other/0" });
    fireEvent.click(screen.getByRole("checkbox", { name: "选择 other/0" }));
    expect(
      screen
        .getByRole("checkbox", { name: "全选当前页" })
        .getAttribute("aria-checked"),
    ).toBe("mixed");
    fireEvent.click(
      screen.getByRole("button", { name: "搜索模型名称、统一 ID 或供应商" }),
    );
    fireEvent.change(screen.getByRole("searchbox"), {
      target: { value: "match" },
    });
    fireEvent.keyDown(screen.getByRole("searchbox"), { key: "Enter" });
    await screen.findByRole("checkbox", { name: "选择 match/1" });
    expect(screen.queryByRole("button", { name: "删除" })).toBeNull();
    fireEvent.click(screen.getByRole("checkbox", { name: "全选当前页" }));
    fireEvent.click(screen.getByRole("button", { name: "启用" }));
    const confirm = await screen.findByRole("button", {
      name: "启用 1 个模型",
    });
    expect(calls.filter((c) => c.method === "PUT")).toHaveLength(0);
    fireEvent.click(confirm);
    await waitFor(() =>
      expect(calls.filter((c) => c.method === "PUT")).toEqual([
        {
          url: "/api/ai/admin/models/batch-enabled",
          method: "PUT",
          body: { ids: ["id1"], enabled: true },
        },
      ]),
    );
  });
  it.each([
    ["启用", true],
    ["停用", false],
  ] as const)(
    "submits %s once for the entire selection",
    async (verb, enabled) => {
      stubRequests((url) =>
        url.endsWith("/batch-enabled")
          ? {
              models: [{ id: "updated", name: "已更新模型", code: "updated" }],
              page: 1,
              total: 1,
              page_size: 20,
            }
          : url.endsWith("/models")
            ? {
                models: ["a", "b"].map((id) => ({
                  id,
                  name: id,
                  code: id,
                  enabled: !enabled,
                  can_toggle: true,
                })),
              }
            : {},
      );
      renderWithSWR(<UnifiedGatewayConsole actorID="admin-1" entry="models" />);
      await screen.findByRole("checkbox", { name: "选择 a" });
      fireEvent.click(
        await screen.findByRole("checkbox", { name: "全选当前页" }),
      );
      const click = async (name: string) =>
        fireEvent.click(await screen.findByRole("button", { name }));
      await click(verb);
      await click("取消");
      expect(calls.filter((c) => c.method === "PUT")).toHaveLength(0);
      await click(verb);
      const start = calls.length;
      await click(`${verb} 2 个模型`);
      await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
      await screen.findByText("已更新模型");
      expect(calls.slice(start)).toEqual([
        {
          url: "/api/ai/admin/models/batch-enabled",
          method: "PUT",
          body: { ids: ["a", "b"], enabled },
        },
      ]);
    },
  );
  it("uses the returned previous page after deleting the last two rows without revalidation", async () => {
    stubRequests((url, method, params) => {
      if (url.endsWith("/batch-delete"))
        return {
          page: 1,
          page_size: 20,
          total: 20,
          models: [{ id: "remaining", name: "回退后模型", code: "remaining" }],
        };
      if (!url.endsWith("/models")) return {};
      const page = (params as API.listAiGatewayModelsParams).page;
      return {
        page,
        page_size: 20,
        total: 22,
        models: (page === 2 ? ["last-a", "last-b"] : ["first"]).map((id) => ({
          id,
          name: id,
          code: id,
        })),
      };
    });
    renderWithSWR(<UnifiedGatewayConsole actorID="admin-1" entry="models" />);
    await screen.findByRole("checkbox", { name: "选择 first" });
    fireEvent.click(screen.getByRole("button", { name: "下一页" }));
    await screen.findByRole("checkbox", { name: "选择 last-a" });
    fireEvent.click(screen.getByRole("checkbox", { name: "全选当前页" }));
    const start = calls.length;
    fireEvent.click(screen.getByRole("button", { name: "删除" }));
    fireEvent.click(
      await screen.findByRole("button", { name: "删除 2 个模型" }),
    );
    await screen.findByText("回退后模型");
    expect(calls.slice(start)).toEqual([
      {
        method: "POST",
        url: "/api/ai/admin/models/batch-delete",
        body: { ids: ["last-a", "last-b"] },
      },
    ]);
    expect(mockedFunction(request)).toHaveBeenCalledWith(
      "/api/ai/admin/models/batch-delete",
      expect.objectContaining({
        params: expect.objectContaining({ page: 2, page_size: 20 }),
      }),
    );
  });
  it("模型表按容器宽度调整列，保留唯一能力筛选入口和已选行", async () => {
    let resize!: (width: number) => void;
    stubGlobal(
      "ResizeObserver",
      class {
        constructor(
          private readonly receive: (
            entries: { contentRect: { width: number } }[],
          ) => void,
        ) {}
        observe(el: Element) {
          if (el.classList.contains("admin-page")) {
            resize = (width) => this.receive([{ contentRect: { width } }]);
          }
        }
        disconnect() {}
        unobserve() {}
      },
    );
    stubRequests((url) =>
      url.endsWith("/models")
        ? {
            models: [
              {
                id: "a",
                name: "模型甲",
                code: "image/a",
                capability: "image",
                status: "no_route",
              },
            ],
          }
        : {},
    );
    renderWithSWR(<UnifiedGatewayConsole actorID="admin-1" entry="models" />);
    const selected = () =>
      screen.getByRole("checkbox", { name: "选择 image/a" });
    const filter = () => screen.getByRole("button", { name: "模型能力" });
    await screen.findByText("模型甲");
    fireEvent.click(selected());
    act(() => resize(680));
    expect(filter().closest("table")).toBeNull();
    expect(
      screen.queryByRole("columnheader", { name: "原价 × 倍率" }),
    ).toBeNull();
    expect(
      screen.getByRole("button", { name: "路由与定价 · 模型甲" }),
    ).toBeTruthy();
    act(() => resize(740));
    expect(filter().closest("table")).toBe(
      screen.getByRole("table", { name: "模型与路由" }),
    );
    expect(
      screen.getByRole("columnheader", { name: "原价 × 倍率" }),
    ).toBeTruthy();
    expect(selected().getAttribute("aria-checked")).toBe("true");
  });

  it("cancels bulk deletion and retries the entire selection in one request", async () => {
    const { RequestError } =
      jest.requireActual<typeof import("@/lib/request")>("@/lib/request");
    let fail = true;
    stubRequests((url, method) => {
      if (method === "POST" && url.endsWith("/batch-delete") && fail) {
        fail = false;
        throw new RequestError("conflict", 409);
      }
      return url.endsWith("/models")
        ? {
            models: ["a", "b"].map((id) => ({
              id,
              code: "mock/" + id,
              name: id,
              status: "no_route",
            })),
          }
        : {};
    });
    renderWithSWR(<UnifiedGatewayConsole actorID="admin-1" entry="models" />);
    await screen.findByRole("checkbox", { name: "选择 mock/a" });
    const click = async (name: string) =>
      fireEvent.click(await screen.findByRole("button", { name }));
    const deletes = () =>
      calls.filter(
        (c) => c.method === "DELETE" || c.url.endsWith("/batch-delete"),
      );
    fireEvent.click(screen.getByRole("checkbox", { name: "全选当前页" }));
    const actions = screen.getByRole("group", { name: "批量操作模型" });
    expect(actions.getAttribute("data-slot")).toBe("button-group");
    for (const name of ["启用", "停用", "删除"]) {
      expect(screen.getByRole("button", { name }).parentElement).toBe(actions);
    }
    await click("删除");
    await screen.findByRole("button", { name: "删除 2 个模型" });
    expect(screen.queryByText("将执行")).toBeNull();
    await click("取消");
    expect(screen.queryByText("查看批量操作结果")).toBeNull();
    expect(deletes()).toEqual([]);
    await click("删除");
    await click("删除 2 个模型");
    const expected = {
      url: "/api/ai/admin/models/batch-delete",
      method: "POST",
      body: { ids: ["a", "b"] },
    };
    await waitFor(() => expect(deletes()).toEqual([expected]));
    await click("删除 2 个模型");
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(deletes()).toEqual([expected, expected]);
    expect(calls.filter((c) => c.url.endsWith("/models"))).toHaveLength(1);
    expect(screen.queryByRole("checkbox", { name: "选择 mock/a" })).toBeNull();
    expect(screen.queryByText("查看批量操作结果")).toBeNull();
  });
  it("renders global billing benchmark, unambiguous status, icon-only config button, and no duplicate switch in dialog", async () => {
    stubRequests((url) => {
      if (url.endsWith("/billing-config")) {
        return {
          micros_per_credit: 100_000,
          usd_to_cny_rate: "8",
          default_sale_multiplier: "1.1",
        };
      }
      if (url.endsWith("/presets")) return { presets: [] };
      if (url.endsWith("/channels")) return { channels: [] };
      if (url.endsWith("/models")) {
        return {
          models: [
            {
              id: "m-1",
              code: "openai/gpt-6-luna",
              name: "GPT-6 Luna",
              capability: "chat",
              enabled: true,
              available: true,
              pricing_mode: "catalog_default",
              pricing_ready: true,
              status: "active",
              credit_summary: "输入 $1 / 输出 $4 (1M)",
              sale_tariff: {
                kind: "token",
                currency: "USD",
                use_global_fx: true,
                input_per_million: "1",
                output_per_million: "4",
              },
              configured_routes: [
                {
                  id: "r-1",
                  channel_id: "ch-1",
                  channel_name: "OpenAI",
                  channel_preset_id: "openai",
                  channel_enabled: true,
                  has_active_credential: true,
                  upstream_model_id: "gpt-6-luna",
                  protocol: "openai_responses",
                  priority: 0,
                  weight: 100,
                  enabled: true,
                },
              ],
            },
            {
              id: "m-2",
              code: "openai/gpt-image-2",
              name: "gpt-image-2",
              capability: "image",
              enabled: true,
              available: false,
              pricing_mode: "catalog_default",
              pricing_ready: false,
              status: "pending_pricing",
              credit_summary: "待定价",
              configured_routes: [
                {
                  id: "r-2",
                  channel_id: "ch-1",
                  channel_name: "OpenAI",
                  channel_preset_id: "openai",
                  channel_enabled: true,
                  has_active_credential: true,
                  upstream_model_id: "gpt-image-2",
                  protocol: "openai_image",
                  priority: 0,
                  weight: 100,
                  enabled: true,
                },
              ],
            },
          ],
        };
      }
      return {};
    });

    renderWithSWR(<UnifiedGatewayConsole actorID="admin-1" entry="models" />);

    await waitFor(() => {
      expect(screen.getByText("GPT-6 Luna")).toBeTruthy();
    });

    // Global benchmark button is compact icon-only without verbose toolbar text
    const bar = screen
      .getByRole("button", { name: "搜索模型名称、统一 ID 或供应商" })
      .closest(".product-page-bar");
    expect(bar).not.toBeNull();
    expect(
      screen.getByRole("button", { name: "模型能力" }).closest("table"),
    ).toBe(screen.getByRole("table", { name: "模型与路由" }));
    expect(
      screen
        .getByRole("button", { name: "计费基准" })
        .closest(".product-page-bar"),
    ).toBe(bar);
    expect(screen.queryByText(/计费基准 · \$1=¥8/)).toBeNull();

    // Real USD/CNY base price shown with currency icon (credits computed at runtime)
    expect(screen.getAllByLabelText("USD").length).toBeGreaterThanOrEqual(2);
    expect(screen.getByText("(1M)")).toBeTruthy();
    expect(screen.getByText("已生效")).toBeTruthy();
    expect(screen.getAllByText("待定价").length).toBeGreaterThanOrEqual(1);

    // Pending-pricing model switch is disabled (no "Switch ON + 不可用" contradiction)
    const pendingSwitch = screen.getByRole("switch", {
      name: /启用模型 gpt-image-2/,
    });
    expect((pendingSwitch as HTMLButtonElement).disabled).toBe(true);

    // Icon-only button opens dialog without duplicate global Switch
    const configBtn = screen.getByRole("button", {
      name: "路由与定价 · GPT-6 Luna",
    });
    fireEvent.click(configBtn);

    await waitFor(() => {
      expect(screen.getByText("路由与定价 · GPT-6 Luna")).toBeTruthy();
    });
    expect(screen.queryByText("全局启用")).toBeNull();
    expect(screen.getByRole("tab", { name: /供应商线路/ })).toBeTruthy();
    expect(screen.getByRole("tab", { name: "模型定价" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "保存并生效" })).toBeTruthy();
  });

  it("saves both route priorities and custom pricing in a single request", async () => {
    stubRequests((url, method) => {
      if (url.endsWith("/billing-config")) {
        return {
          micros_per_credit: 100_000,
          usd_to_cny_rate: "8",
          default_sale_multiplier: "1.1",
        };
      }
      if (url.endsWith("/presets")) return { presets: [] };
      if (url.endsWith("/channels")) return { channels: [] };
      if (url.endsWith("/models") && method === "GET") {
        return {
          models: [
            {
              id: "m-2",
              code: "openai/gpt-image-2",
              name: "gpt-image-2",
              capability: "image",
              enabled: true,
              available: false,
              pricing_mode: "custom",
              pricing_ready: false,
              status: "pending_pricing",
              sale_tariff: {
                kind: "per_image",
                currency: "CNY",
                use_global_fx: false,
                base_unit_price: "0.25",
              },
              configured_routes: [
                {
                  id: "r-2",
                  channel_id: "ch-1",
                  channel_name: "OpenAI",
                  channel_preset_id: "openai",
                  channel_enabled: true,
                  has_active_credential: true,
                  upstream_model_id: "gpt-image-2",
                  protocol: "openai_image",
                  priority: 0,
                  weight: 100,
                  enabled: true,
                },
              ],
            },
          ],
        };
      }
      return {};
    });

    renderWithSWR(<UnifiedGatewayConsole actorID="admin-1" entry="models" />);
    await waitFor(() => {
      expect(screen.getByText("gpt-image-2")).toBeTruthy();
    });

    fireEvent.click(
      screen.getByRole("button", { name: "路由与定价 · gpt-image-2" }),
    );
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "保存并生效" })).toBeTruthy();
    });
    fireEvent.click(screen.getByRole("button", { name: "保存并生效" }));

    await waitFor(() => {
      const putCall = calls.find(
        (c) => c.method === "PUT" && c.url.endsWith("/api/ai/admin/models/m-2"),
      );
      expect(putCall).toBeTruthy();
      expect((putCall?.body as Record<string, unknown>)?.routes).toHaveLength(
        1,
      );
      expect(
        (putCall?.body as Record<string, unknown>)?.sale_tariff,
      ).toBeTruthy();
    });
  });
});
