/** @jest-environment node */
import { expect, it, jest } from "@jest/globals";
import { recordBffResponse } from "@/app/api/[...path]/log-center-emitter";

it("Vector 模式按请求输出安全回执，背压恢复后报告缺口，停采时停止输出", () => {
  const previous = process.env.GLOWLOOM_LOG_MODE;
  const write = jest.spyOn(process.stdout, "write").mockReturnValue(true);
  const request = crypto.randomUUID();
  try {
    process.env.GLOWLOOM_LOG_MODE = "vector";
    write.mockReturnValueOnce(false);
    recordBffResponse(request, Date.now(), 502);
    recordBffResponse(request, Date.now(), 502);
    expect(write).toHaveBeenCalledTimes(1);
    process.stdout.emit("drain");
    recordBffResponse(request, Date.now(), 200);
    const [a, b] = write.mock.calls.map(([chunk]) => JSON.parse(String(chunk)));
    expect(a).toMatchObject({
      event: "glowloom.http",
      request_id: request,
      status: 502,
      source_drops: 0,
    });
    expect(b).toMatchObject({
      request_id: request,
      instance_id: a.instance_id,
      source_drops: 1,
    });
    expect(b.event_id).not.toBe(a.event_id);
    process.env.GLOWLOOM_LOG_MODE = "off";
    recordBffResponse(request, Date.now(), 500);
    expect(write).toHaveBeenCalledTimes(2);
  } finally {
    if (previous === undefined) delete process.env.GLOWLOOM_LOG_MODE;
    else process.env.GLOWLOOM_LOG_MODE = previous;
    write.mockRestore();
  }
});

it("无旧令牌时 BFF 仍为 Vector 关联请求，依赖故障可凭响应编号复查", async () => {
  const { GET } = await import("@/app/api/[...path]/route");
  const previous = {
    mode: process.env.GLOWLOOM_LOG_MODE,
    token: process.env.GLOWLOOM_LOG_INGEST_TOKEN,
    origin: process.env.GLOWLOOM_BACKEND_ORIGIN,
  };
  const write = jest.spyOn(process.stdout, "write").mockReturnValue(true);
  const upstream = jest
    .spyOn(globalThis, "fetch")
    .mockRejectedValue(new Error("offline"));
  try {
    delete process.env.GLOWLOOM_LOG_INGEST_TOKEN;
    process.env.GLOWLOOM_LOG_MODE = "vector";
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
    expect(JSON.parse(String(write.mock.calls[0]?.[0]))).toMatchObject({
      event: "glowloom.http",
      request_id: id,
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
    write.mockRestore();
  }
});
