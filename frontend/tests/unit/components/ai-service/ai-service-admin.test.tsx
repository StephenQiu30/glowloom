import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest,
} from "@jest/globals";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { SWRConfig } from "swr";
import { TooltipProvider } from "@/components/ui/tooltip";
import { mockFn, mockedFunction, resetTestMocks } from "../../../test-mocks";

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
    resetTestMocks();
  });

  function stubRequests(
    handler: (url: string, method: string, body: unknown) => unknown,
  ) {
    mockedFunction(request).mockImplementation(async (url, config) => {
      const method = (config?.method ?? "GET").toUpperCase();
      const body = config?.data;
      calls.push({ url, method, body });
      return handler(url, method, body);
    });
  }

  it("limits bulk updates to visible, eligible models and confirms before writing", async () => {
    const models = ["active", "disabled", "no_route", "pending_pricing"].map(
      (status, i) => ({
        id: "id" + i,
        name: "同名模型",
        code: (i === 0 ? "other" : "match") + "/" + i,
        status,
        enabled: i === 0,
        capability: "chat",
      }),
    );
    stubRequests((url) => (url.endsWith("/models") ? { models } : {}));
    renderWithSWR(<UnifiedGatewayConsole actorID="admin-1" entry="models" />);
    await screen.findByRole("checkbox", { name: "选择 other/0" });
    fireEvent.click(screen.getByRole("checkbox", { name: "选择 other/0" }));
    expect(
      screen
        .getByRole("checkbox", { name: "全选当前筛选结果" })
        .getAttribute("aria-checked"),
    ).toBe("mixed");
    fireEvent.change(screen.getByRole("searchbox"), {
      target: { value: "match" },
    });
    expect(screen.queryByRole("button", { name: "删除" })).toBeNull();
    fireEvent.click(screen.getByRole("checkbox", { name: "全选当前筛选结果" }));
    fireEvent.click(screen.getByRole("button", { name: "启用" }));
    const confirm = await screen.findByRole("button", {
      name: "启用 1 个模型",
    });
    expect(calls.filter((c) => c.method === "PUT")).toHaveLength(0);
    fireEvent.click(confirm);
    await waitFor(() =>
      expect(calls.filter((c) => c.method === "PUT")).toEqual([
        {
          url: "/api/ai/admin/models/id1",
          method: "PUT",
          body: { enabled: true },
        },
      ]),
    );
  });
  it("cancels bulk deletion and only retries the failed model", async () => {
    const { RequestError } =
      jest.requireActual<typeof import("@/lib/request")>("@/lib/request");
    let fail = true;
    stubRequests((url, method) => {
      if (method === "DELETE" && url.endsWith("/b") && fail) {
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
      calls.filter((c) => c.method === "DELETE").map((c) => c.url);
    fireEvent.click(screen.getByRole("checkbox", { name: "全选当前筛选结果" }));
    await click("删除");
    await screen.findByRole("button", { name: "删除 2 个模型" });
    await click("取消");
    expect(deletes()).toEqual([]);
    await click("删除");
    await click("删除 2 个模型");
    await click("重试失败项（1）");
    await click("删除 1 个模型");
    await waitFor(() =>
      expect(deletes()).toEqual(
        ["a", "b", "b"].map((id) => "/api/ai/admin/models/" + id),
      ),
    );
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
    expect(screen.getByRole("button", { name: "计费基准" })).toBeTruthy();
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
    expect(screen.getByRole("tab", { name: /路由与号池/ })).toBeTruthy();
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
