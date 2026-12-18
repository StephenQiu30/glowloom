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
import { mockFn, mockedFunction, resetTestMocks } from "../../../test-mocks";

jest.doMock("@/lib/request", () => ({
  ...jest.requireActual<typeof import("@/lib/request")>("@/lib/request"),
  request: mockFn(),
}));

const { AiServiceAdmin } =
  require("@/components/ai-service/ai-service-admin") as typeof import("@/components/ai-service/ai-service-admin");
const { UnifiedGatewayConsole } =
  require("@/components/ai-service/unified-gateway-console") as typeof import("@/components/ai-service/unified-gateway-console");
const { request } =
  require("@/lib/request") as typeof import("@/lib/request");

type RequestCall = { url: string; method: string; body?: unknown };

function renderWithSWR(ui: React.ReactElement) {
  return render(
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
      {ui}
    </SWRConfig>,
  );
}

describe("Unified AI Gateway Console (BeefTV-style)", () => {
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

  it("blocks non-admin or unauthenticated visitors on AiServiceAdmin", () => {
    renderWithSWR(<AiServiceAdmin entry="providers" />);
    expect(screen.getByText("暂无访问权限")).toBeTruthy();
  });

  it("supports foolproof 2-step add provider -> enter API Key -> fetch models -> select & save", async () => {
    stubRequests((url, method) => {
      if (url.endsWith("/api/ai/admin/presets")) {
        return {
          presets: [
            {
              id: "openrouter",
              name: "OpenRouter",
              subtitle: "全球模型统一聚合",
              category: "aggregator",
              icon: "openrouter",
              api_format: "openai",
              default_base_url: "https://openrouter.ai/api/v1",
              auth_mode: "api_key",
              supports_live_fetch: true,
              supports_manual_models: true,
              curated_models: [],
            },
          ],
        };
      }
      if (url.endsWith("/api/ai/admin/channels") && method === "GET") {
        return { channels: [] };
      }
      if (url.endsWith("/api/ai/admin/channels/fetch-models")) {
        return {
          verified: true,
          source: "live",
          supports_manual_models: true,
          models: [
            {
              id: "anthropic/claude-sonnet-4",
              logical_code: "anthropic/claude-sonnet-4",
              display_name: "Claude Sonnet 4",
              capability: "chat",
              protocol: "openai_chat",
              context_window: 200000,
              source: "live",
            },
          ],
        };
      }
      if (url.endsWith("/api/ai/admin/channels") && method === "POST") {
        return { id: "ch-1", name: "OpenRouter" };
      }
      return {};
    });

    renderWithSWR(
      <UnifiedGatewayConsole actorID="admin-1" entry="providers" />,
    );

    const addBtn = await screen.findByRole("button", { name: /添加供应商/ });
    fireEvent.click(addBtn);

    // Step 0: Pick OpenRouter card
    const orCard = await screen.findByText("OpenRouter");
    fireEvent.click(orCard);

    // Step 1: Enter API Key and click 获取模型
    const keyInput = await screen.findByLabelText("API Key");
    fireEvent.change(keyInput, { target: { value: "sk-or-test-1234" } });
    fireEvent.click(screen.getByRole("button", { name: /获取模型/ }));

    // Select discovered model
    const modelLabel = await screen.findByText("Claude Sonnet 4");
    fireEvent.click(modelLabel);

    // Save channel
    fireEvent.click(screen.getByRole("button", { name: /保存接入/ }));
    await waitFor(() => {
      const post = calls.find(
        (c) => c.url.endsWith("/api/ai/admin/channels") && c.method === "POST",
      );
      expect(post).toBeTruthy();
      expect(post?.body).toMatchObject({
        preset_id: "openrouter",
        api_key: "sk-or-test-1234",
        selected_models: [
          expect.objectContaining({
            upstream_model_id: "anthropic/claude-sonnet-4",
            enabled: true,
          }),
        ],
      });
    });
  });

  it("renders logical models (1 row per logical model) with global Switch and priority badges", async () => {
    stubRequests((url, method) => {
      if (url.endsWith("/api/ai/admin/presets")) {
        return { presets: [] };
      }
      if (url.endsWith("/api/ai/admin/channels")) {
        return { channels: [] };
      }
      if (url.endsWith("/api/ai/admin/models") && method === "GET") {
        return {
          models: [
            {
              id: "lm-1",
              code: "anthropic/claude-sonnet-4",
              name: "Claude Sonnet 4",
              capability: "chat",
              enabled: true,
              sort_order: 0,
              pricing_mode: "catalog_default",
              available: true,
              created_at: "2026-12-18T00:00:00Z",
              updated_at: "2026-12-18T00:00:00Z",
              routes: [
                {
                  id: "rt-1",
                  revision_id: "rev-1",
                  channel_id: "ch-1",
                  channel_name: "OpenRouter",
                  channel_enabled: true,
                  upstream_model_id: "anthropic/claude-sonnet-4",
                  protocol: "openai_chat",
                  priority: 0,
                  weight: 100,
                  enabled: true,
                  upstream_delisted: false,
                },
                {
                  id: "rt-2",
                  revision_id: "rev-1",
                  channel_id: "ch-2",
                  channel_name: "Anthropic",
                  channel_enabled: true,
                  upstream_model_id: "claude-sonnet-4-20250514",
                  protocol: "anthropic",
                  priority: 1,
                  weight: 100,
                  enabled: true,
                  upstream_delisted: false,
                },
              ],
            },
          ],
        };
      }
      if (url.endsWith("/api/ai/admin/models/lm-1") && method === "PUT") {
        return null;
      }
      return {};
    });

    renderWithSWR(<UnifiedGatewayConsole actorID="admin-1" entry="models" />);
    expect(await screen.findByText("Claude Sonnet 4")).toBeTruthy();
    expect(screen.getByText("OpenRouter · P0")).toBeTruthy();
    expect(screen.getByText("Anthropic · P1")).toBeTruthy();

    fireEvent.click(
      screen.getByRole("switch", { name: "启用模型 Claude Sonnet 4" }),
    );
    await waitFor(() => {
      const put = calls.find(
        (c) =>
          c.url.endsWith("/api/ai/admin/models/lm-1") && c.method === "PUT",
      );
      expect(put?.body).toEqual({ enabled: false });
    });
  });

  it("renders request logs and opens attempt trace detail sheet", async () => {
    const reqID = "00000000-0000-4000-8000-000000000999";
    stubRequests((url) => {
      if (url.endsWith("/api/ai/admin/presets")) {
        return { presets: [] };
      }
      if (url.endsWith(`/api/ai/admin/requests/${reqID}`)) {
        return {
          id: reqID,
          created_at: "2026-12-18T12:00:00Z",
          model_code: "anthropic/claude-sonnet-4",
          capability: "chat",
          origin: "agent",
          stream: true,
          state: "settled",
          charged_credits: 3,
          total_latency_ms: 820,
          attempt_count: 1,
          channels: "OpenRouter",
          attempts: [
            {
              id: "att-1",
              request_id: reqID,
              attempt_no: 1,
              channel_name: "OpenRouter",
              resolved_upstream_model: "anthropic/claude-sonnet-4",
              protocol: "openai_chat",
              state: "succeeded",
              latency_ms: 810,
              ttft_ms: 210,
              usage: {
                input_tokens: 100,
                output_tokens: 50,
                total_tokens: 150,
                source: "provider_usage",
              },
              purchase_micros: 0,
              started_at: "2026-12-18T12:00:00Z",
            },
          ],
        };
      }
      if (url.includes("/api/ai/admin/requests")) {
        return {
          requests: [
            {
              id: reqID,
              created_at: "2026-12-18T12:00:00Z",
              model_code: "anthropic/claude-sonnet-4",
              capability: "chat",
              origin: "agent",
              stream: true,
              state: "settled",
              charged_credits: 3,
              total_latency_ms: 820,
              attempt_count: 1,
              channels: "OpenRouter",
            },
          ],
        };
      }
      return {};
    });

    renderWithSWR(<UnifiedGatewayConsole actorID="admin-1" entry="requests" />);
    expect(
      await screen.findByText("anthropic/claude-sonnet-4"),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "查看链路" }));
    expect(await screen.findByText("请求链路详情")).toBeTruthy();
    expect(await screen.findByText(/首字 210 ms/)).toBeTruthy();
  });
});
