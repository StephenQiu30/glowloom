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
const { ChannelPricingReview } =
  require("@/components/ai-service/channel-pricing-review") as typeof import("@/components/ai-service/channel-pricing-review");
const { UnifiedGatewayConsole } =
  require("@/components/ai-service/unified-gateway-console") as typeof import("@/components/ai-service/unified-gateway-console");
const { request } = require("@/lib/request") as typeof import("@/lib/request");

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

  it("scopes onboarding review to the saved route and keeps Ark estimates separate from sales", async () => {
    const id = "doubao-seedance-2-5-260628";
    stubRequests((url) =>
      url.endsWith("/models")
        ? {
            models: [
              {
                capability: "video",
                published_media: { route_id: "other" },
                configured_routes: [
                  {
                    channel_id: "ch",
                    id: "candidate",
                    channel_preset_id: "volcengine_ark",
                    upstream_model_id: id,
                  },
                ],
              },
            ],
          }
        : { amount_cny: "22.68" },
    );
    renderWithSWR(
      <ChannelPricingReview
        channelID="ch"
        selections={[{ upstream_model_id: id }]}
        onClose={() => {}}
        onSaved={() => {}}
      />,
    );
    expect(await screen.findByText("本渠道尚未发布价格")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "试算方舟参考价" }));
    expect(await screen.findByText(/官方预估 ¥22.68/)).toBeTruthy();
    expect(calls.filter((c) => c.method === "POST").map((c) => c.body)).toEqual(
      [
        {
          model: id,
          resolution: "720p",
          ratio: "16:9",
          reference_seconds: 5,
          output_seconds: 15,
          count: 1,
        },
      ],
    );
  });
  it.each(["image", "video"])(
    "reviews %s prices before publishing only the signed selection",
    async (capability) => {
      const confirmation = { proof: "signed", expires: 234 };
      stubRequests((url) => {
        if (url.endsWith("/models"))
          return {
            models: [
              {
                id: "m",
                capability,
                enabled: true,
                configured_routes: [
                  {
                    channel_id: "ch",
                    id: "candidate",
                    enabled: true,
                    channel_enabled: true,
                    has_active_credential: true,
                    channel_preset_id: "volcengine_ark",
                    can_review_media: true,
                    upstream_model_id: "model",
                  },
                ],
              },
            ],
          };
        if (url.endsWith("/preview"))
          return {
            confirmation,
            example: "样本",
            credits: 25,
            purchase_micros: 2000000,
            sale_micros: 2500000,
            rates: [
              {
                metric:
                  capability === "image"
                    ? "image.output.0"
                    : "video.output.720p",
                purchase: "2",
                sale: "2.5",
              },
            ],
          };
        if (url.endsWith("/confirm")) return { release_id: "published" };
        return {};
      });
      renderWithSWR(
        <ChannelPricingReview
          channelID="ch"
          selections={[{ upstream_model_id: "model" }]}
          onClose={() => {}}
          onSaved={() => {}}
        />,
      );
      const quote = () =>
        screen.findByRole("button", { name: "试算价格与积分" });
      fireEvent.click(await quote());
      expect(await screen.findByText("预计 25 积分")).toBeTruthy();
      fireEvent.change(screen.getByLabelText("销售倍率"), {
        target: { value: "1.25" },
      });
      expect(screen.queryByText("确认计费并发布")).toBeNull();
      expect(calls.some((c) => c.url.endsWith("/confirm"))).toBe(false);
      fireEvent.click(await quote());
      fireEvent.click(
        await screen.findByRole("button", { name: "确认计费并发布" }),
      );
      await waitFor(() =>
        expect(
          calls
            .filter((c) => c.url.endsWith("/media-releases/confirm"))
            .map((c) => c.body),
        ).toEqual([confirmation]),
      );
      expect(
        calls.filter((c) => c.url.endsWith("/preview")).at(-1)?.body,
      ).toEqual({ model_id: "m", route_id: "candidate", multiplier: "1.25" });
    },
  );
  it.each(["USD", "CNY"])(
    "requires a fresh %s preview before publishing a configured direct route",
    async (currency) => {
      const confirmation = { proof: "signed-preview", expires: 123 };
      stubRequests((url) => {
        if (url.endsWith("/api/ai/admin/models"))
          return {
            models: [
              {
                id: "ds",
                name: "Flash",
                enabled: true,
                code: "deepseek/deepseek-flash",
                capability: "chat",
                configured_routes: [
                  {
                    id: "route",
                    channel_name: "DeepSeek",
                    channel_preset_id: "deepseek",
                    channel_enabled: true,
                    enabled: true,
                    can_review_text: true,
                    review_currency: currency,
                    has_active_credential: true,
                  },
                ],
              },
            ],
          };
        if (url.endsWith("/preview"))
          return {
            confirmation,
            peak: { credits: 2 },
            off_peak: { credits: 1 },
          };
        return {};
      });
      renderWithSWR(<UnifiedGatewayConsole actorID="admin-1" entry="models" />);
      expect(await screen.findByText("按 Token 计费 · 待核价")).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: "路由与定价" }));
      const preview = screen.getByRole("button", { name: "价格试算" });
      if (currency === "USD") {
        expect(preview).toHaveProperty("disabled", true);
        fireEvent.change(screen.getByLabelText(/美元汇率/), {
          target: { value: "7" },
        });
      }
      fireEvent.click(preview);
      expect(
        await screen.findByText(
          currency === "USD" ? "标准价 · 2 积分" : "高峰 · 2 积分",
        ),
      ).toBeTruthy();
      if (currency === "USD") expect(screen.queryByText(/空闲 ·/)).toBeNull();
      fireEvent.change(screen.getByLabelText("销售倍率"), {
        target: { value: "1.5" },
      });
      expect(screen.queryByText("核验账号并确认发布")).toBeNull();
      expect(calls.some((c) => c.url.endsWith("/confirm"))).toBe(false);
      fireEvent.click(preview);
      fireEvent.click(await screen.findByText("核验账号并确认发布"));
      await waitFor(() =>
        expect(
          calls.filter((c) => c.url.endsWith("/confirm")).map((c) => c.body),
        ).toEqual([confirmation]),
      );
    },
  );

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
              curated_models: [{ id: "preset-only", display_name: "内置模型" }],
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
              price_reference: {
                currency: "USD",
                input_per_million: 0.0125,
                cached_per_million: 0.00025,
                output_per_million: 0.075,
              },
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

    const search = await screen.findByRole("searchbox", { name: "搜索供应商" });
    fireEvent.change(search, { target: { value: "no-match-xyz" } });
    expect(screen.getByText("未找到供应商")).toBeTruthy();
    fireEvent.change(search, { target: { value: "" } });
    fireEvent.click(screen.getByRole("radio", { name: "聚合平台" }));
    expect(
      screen
        .getByRole("radio", { name: "聚合平台" })
        .getAttribute("aria-checked"),
    ).toBe("true");

    // Step 0: Pick OpenRouter card
    const orCard = await screen.findByText("OpenRouter");
    fireEvent.click(orCard);

    // Step 1: Enter API Key and click 获取模型
    const keyInput = await screen.findByLabelText("API Key");
    expect(screen.queryByText("内置模型")).toBeNull();
    expect(screen.queryByText(/保存接入/)).toBeNull();
    expect(
      screen.getByRole("button", { name: "获取模型" }).hasAttribute("disabled"),
    ).toBe(true);
    fireEvent.change(keyInput, { target: { value: "sk-or-test-1234" } });
    fireEvent.click(screen.getByRole("button", { name: /获取模型/ }));

    // Select discovered model
    const modelLabel = await screen.findByText("Claude Sonnet 4");
    fireEvent.click(modelLabel);

    expect(
      screen.getByText(
        "参考价 · USD / 百万 Token · 输入 0.0125 · 缓存 0.00025 · 输出 0.075",
      ),
    ).toBeTruthy();
    fireEvent.change(keyInput, { target: { value: "sk-replacement" } });
    expect(screen.queryByText("Claude Sonnet 4")).toBeNull();
    expect(screen.queryByText(/保存接入/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "获取模型" }));
    fireEvent.click(await screen.findByText("Claude Sonnet 4"));
    // Save channel
    fireEvent.click(screen.getByRole("button", { name: /保存接入/ }));
    await waitFor(() => {
      const post = calls.find(
        (c) => c.url.endsWith("/api/ai/admin/channels") && c.method === "POST",
      );
      expect(post).toBeTruthy();
      expect(post?.body).not.toHaveProperty("selected_models.0.purchase_price");
      expect(post?.body).toMatchObject({
        preset_id: "openrouter",
        api_key: "sk-replacement",
        selected_models: [
          expect.objectContaining({
            upstream_model_id: "anthropic/claude-sonnet-4",
            enabled: true,
          }),
        ],
      });
    });
    expect(await screen.findByText("确认计费与积分")).toBeTruthy();
    expect(
      await screen.findByText(/请在「模型与路由」核对该模型的计费状态/),
    ).toBeTruthy();
    expect(screen.queryByLabelText("API Key")).toBeNull();
    expect(calls.some((c) => c.url.endsWith("/confirm"))).toBe(false);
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
    expect(screen.getByText("规则待适配")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "路由与定价" }));
    expect(screen.getByText(/无法估算积分/)).toBeTruthy();
    expect(
      screen.getByRole("link", { name: "查看供应商" }).getAttribute("href"),
    ).toBe("/admin/providers");
    fireEvent.click(screen.getByRole("button", { name: "取消" }));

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

  it("shows released input, cache and output prices without writing editable tariffs", async () => {
    stubRequests((url) => {
      if (url.endsWith("/models"))
        return {
          models: [
            {
              id: "chat",
              code: "chat",
              name: "GPT-4o",
              enabled: true,
              available: true,
              capability: "chat",
              routes: [
                {
                  id: "rt",
                  enabled: true,
                  channel_enabled: true,
                  channel_name: "OpenAI",
                  upstream_model_id: "gpt-4o",
                },
              ],
              published_chat: {
                route_id: "rt",
                max_input_tokens: 8192,
                max_output_tokens: 4096,
                sale: { input: "35", cached_input: "17.5", output: "140" },
                purchase: { input: "17.5", cached_input: "8.75", output: "70" },
              },
            },
          ],
        };
      return {};
    });
    renderWithSWR(<UnifiedGatewayConsole actorID="admin-1" entry="models" />);
    fireEvent.click(await screen.findByRole("button", { name: "路由与定价" }));
    expect(
      screen.getByRole("row", { name: "缓存输入 17.5 8.75" }),
    ).toBeTruthy();
    expect(screen.getByRole("row", { name: "输出 140 70" })).toBeTruthy();
    expect(screen.getByText(/1 积分 = 0.1 元/)).toBeTruthy();
    expect(screen.queryByLabelText("计费策略（可选）")).toBeNull();
    fireEvent.change(screen.getByLabelText("展示名称"), {
      target: { value: "文本" },
    });
    fireEvent.click(screen.getByRole("button", { name: "保存设置" }));
    await waitFor(() =>
      expect(calls.find((c) => c.method === "PUT")?.body).toEqual({
        name: "文本",
        enabled: true,
      }),
    );
  });

  it.each([
    [
      "video",
      { "video.reference.720p": 120000 },
      "含参考视频 · 720p · 120000 Token",
    ],
    [
      "image",
      { "image.output.2610000": 2, "image.reference": 1 },
      "生成 2 张 · 计费参考图 1 张",
    ],
  ] as const)(
    "shows original credits and %s billing units without text counters",
    async (capability, metrics, expected) => {
      const item = {
        id: "00000000-0000-4000-8000-000000000998",
        model_code: "reviewed",
        capability,
        state: "settled",
        charged_credits: 51,
        credits: {
          reserved: 50,
          authorized: 51,
          held: 0,
          extra_charged: 1,
          released: 0,
          overage: 5,
        },
        attempts: [
          {
            id: "attempt",
            state: "succeeded",
            usage: {
              input_tokens: 0,
              output_tokens: 0,
              total_tokens: 0,
              source: "provider_usage",
              metrics,
            },
          },
        ],
      };
      stubRequests((url) =>
        url.endsWith("/" + item.id)
          ? item
          : url.includes("/api/ai/admin/requests")
            ? { requests: [item] }
            : {},
      );
      renderWithSWR(
        <UnifiedGatewayConsole actorID="admin-1" entry="requests" />,
      );
      fireEvent.click(await screen.findByRole("button", { name: "查看链路" }));
      expect(await screen.findByText(expected)).toBeTruthy();
      expect(screen.getByText("预占 50 积分")).toBeTruthy();
      expect(screen.getByText("最多扣 51 积分")).toBeTruthy();
      expect(screen.getByText("补扣 1 积分")).toBeTruthy();
      expect(screen.getByText("超出授权 5 积分，未扣款")).toBeTruthy();
      expect(screen.queryByText(/输入 0/)).toBeNull();
    },
  );

  it.each([
    [
      "video",
      "text2video",
      "video.output.720p",
      "720p · 无参考视频",
      "46",
      "文生视频",
    ],
    [
      "image",
      "image_layers",
      "image.output.0",
      "拆层 · 全部尺寸",
      "0.13",
      "图层拆分",
    ],
    [
      "image",
      "image2image",
      "image.output.2610000",
      "生成 ≤ 2610000 像素",
      "0.3",
      "图生图",
    ],
  ])(
    "shows reviewed %s terms and only edits metadata",
    async (capability, mode, metric, label, sale, modeLabel) => {
      const model = {
        id: "media",
        capability,
        enabled: true,
        available: true,
        code: "media",
        name: "方舟",
        routes: [
          {
            id: "route",
            channel_name: "测试渠道",
            upstream_model_id: "media-id",
            enabled: true,
            channel_enabled: true,
          },
        ],
        published_media: {
          route_id: "route",
          modes: [mode],
          max_supplement_credits: 1,
          rates: [{ metric, sale, purchase: "0.1125" }],
        },
      };
      stubRequests((url) =>
        url.endsWith("/models") ? { models: [model] } : {},
      );
      renderWithSWR(<UnifiedGatewayConsole actorID="admin-1" entry="models" />);
      fireEvent.click(
        await screen.findByRole("button", { name: "路由与定价" }),
      );
      expect(
        screen.getByRole("row", { name: label + " " + sale + " 0.1125" }),
      ).toBeTruthy();
      expect(screen.getByText(modeLabel)).toBeTruthy();
      expect(screen.getByText("最多补扣 1 积分")).toBeTruthy();
      expect(screen.queryByLabelText("计费策略（可选）")).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: "保存设置" }));
      await waitFor(() =>
        expect(calls.find((c) => c.method === "PUT")?.body).toEqual({
          name: "方舟",
          enabled: true,
        }),
      );
    },
  );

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
    expect(await screen.findByText("anthropic/claude-sonnet-4")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "查看链路" }));
    expect(await screen.findByText("请求链路详情")).toBeTruthy();
    expect(await screen.findByText(/首字 210 ms/)).toBeTruthy();
  });

  it("registers a custom catalog tariff for an unseeded OpenAI image model and enters pricing review", async () => {
    let registered = false;
    stubRequests((url, method) => {
      if (url.endsWith("/api/ai/admin/catalog-tariffs") && method === "POST") {
        registered = true;
        return {
          upstream_revision_id: "rev-custom-1",
          reference_id: "ref-custom-1",
        };
      }
      if (url.endsWith("/api/ai/admin/models")) {
        return {
          models: [
            {
              id: "img-2",
              name: "gpt-image-2",
              code: "openai/gpt-image-2",
              capability: "image",
              enabled: true,
              configured_routes: [
                {
                  id: "rt-img-2",
                  channel_id: "ch-openai",
                  channel_name: "OpenAI",
                  channel_preset_id: "openai",
                  channel_api_format: "openai",
                  channel_enabled: true,
                  enabled: true,
                  has_active_credential: true,
                  protocol: "openai_image",
                  upstream_model_id: "gpt-image-2",
                  can_review_media: registered,
                  review_currency: registered ? "USD" : "",
                },
              ],
            },
          ],
        };
      }
      return {};
    });

    renderWithSWR(
      <ChannelPricingReview
        channelID="ch-openai"
        selections={[{ upstream_model_id: "gpt-image-2" }]}
        onClose={() => {}}
        onSaved={() => {}}
      />,
    );

    expect(await screen.findByText("填写模型规格与计费")).toBeTruthy();
    fireEvent.change(
      screen.getByLabelText("文本输入单价（USD / 百万 Token）"),
      { target: { value: "5" } },
    );
    fireEvent.change(
      screen.getByLabelText("图像输出单价（USD / 百万 Token）"),
      { target: { value: "30" } },
    );
    fireEvent.click(screen.getByRole("button", { name: "保存规格并进入试算" }));

    await waitFor(() => {
      const post = calls.find(
        (c) =>
          c.url.endsWith("/api/ai/admin/catalog-tariffs") &&
          c.method === "POST",
      );
      expect(post?.body).toMatchObject({
        route_id: "rt-img-2",
        currency: "USD",
        input_rate: "5",
        output_rate: "30",
        image_sizes: ["1024x1024", "1536x1024", "1024x1536"],
        max_outputs: 1,
      });
    });
    expect(
      await screen.findByRole("button", { name: "试算价格与积分" }),
    ).toBeTruthy();
  });
});
