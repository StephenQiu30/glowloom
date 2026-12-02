/** @jest-environment node */
import { expect, it, jest } from "@jest/globals";

it("Kafka 模式保留失败请求编号并从服务端异步投递", async () => {
  const { GET } = await import("@/app/api/[...path]/route");
  const previous = {
    mode: process.env.GLOWLOOM_LOG_MODE,
    token: process.env.GLOWLOOM_LOG_INGEST_TOKEN,
    origin: process.env.GLOWLOOM_BACKEND_ORIGIN,
  };
  jest.useFakeTimers();
  let attempts = 0;
  const upstream = jest
    .spyOn(globalThis, "fetch")
    .mockImplementation(async (url) => {
      if (String(url).endsWith("/internal/log-center/web")) {
        attempts++;
        return new Response(null, { status: attempts === 1 ? 503 : 204 });
      }
      throw new Error("offline");
    });
  try {
    process.env.GLOWLOOM_LOG_INGEST_TOKEN = "a".repeat(32);
    process.env.GLOWLOOM_LOG_MODE = "kafka";
    process.env.GLOWLOOM_BACKEND_ORIGIN = "http://127.0.0.1:12345";
    const id = "abcdefab-1111-4111-8111-111111111111";
    const result = await GET(
      new Request("http://localhost/api/projects", {
        headers: { "X-Request-Id": id.toUpperCase() },
      }),
      { params: Promise.resolve({ path: ["projects"] }) },
    );
    expect(result.status).toBe(503);
    expect(result.headers.get("X-Request-Id")).toBe(id);
    expect(
      new Headers(upstream.mock.calls[0]?.[1]?.headers).get("X-Request-Id"),
    ).toBe(id);
    await jest.advanceTimersByTimeAsync(5000);
    const posts = upstream.mock.calls.filter(([url]) =>
      String(url).endsWith("/internal/log-center/web"),
    );
    expect(posts).toHaveLength(2);
    expect(posts[0][1]?.body).toBe(posts[1][1]?.body);
    expect(JSON.parse(String(posts[1][1]?.body))).toMatchObject({
      request: id,
      status: 503,
    });
  } finally {
    for (const [key, val] of Object.entries({
      GLOWLOOM_LOG_MODE: previous.mode,
      GLOWLOOM_LOG_INGEST_TOKEN: previous.token,
      GLOWLOOM_BACKEND_ORIGIN: previous.origin,
    })) {
      if (val === undefined) delete process.env[key];
      else process.env[key] = val;
    }
    upstream.mockRestore();
    jest.useRealTimers();
  }
});
