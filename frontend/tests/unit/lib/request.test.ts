/** @jest-environment node */

import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import axios, { type AxiosAdapter } from "axios";
import {
  downloadLibraryMediaAsset,
  uploadPersonalMediaAsset,
} from "@/api/media";
import {
  captureRequestContext,
  getCreationScope,
  getCSRFToken,
  getScopeGeneration,
  getSessionGeneration,
  request,
  RequestError,
  setCSRFToken,
  setCreationScope,
  subscribeContextChange,
  subscribeScopeDenied,
  trackSessionRenewal,
  type RequestOptions,
} from "@/lib/request";

import { afterAll, beforeAll, expect, it } from "@jest/globals";

import { mockFn } from "../../test-mocks";

let server: Server;
let baseURL: string;
const revocationAttempts: string[] = [];
beforeAll(async () => {
  server = createServer(async (incoming, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of incoming) chunks.push(Buffer.from(chunk));
    const path = incoming.url ?? "";
    if (incoming.headers["x-revocation-fixture"]) {
      revocationAttempts.push(String(incoming.headers["idempotency-key"]));
      if (incoming.headers["x-revocation-fixture"] === "complete") {
        response.writeHead(204).end();
      } else {
        response.writeHead(503, { "Content-Type": "application/json" });
        response.end(
          JSON.stringify({
            code: "writer_ack_pending",
            meta: { key: incoming.headers["idempotency-key"] },
          }),
        );
      }
      return;
    }
    if (path === "/slow") return;
    if (path === "/empty") {
      response.writeHead(204).end();
      return;
    }
    if (path === "/api/ai/admin/onboarding/fixture/verify") {
      response.writeHead(402, { "Content-Type": "application/json" });
      response.end(
        JSON.stringify({
          type: "error",
          error: { type: "insufficient_credits", message: "provider-detail" },
        }),
      );
      return;
    }
    if (path === "/problem") {
      response.writeHead(409, { "Content-Type": "application/json" });
      response.end(
        JSON.stringify({ code: "revision_conflict", meta: { revision: 2 } }),
      );
      return;
    }
    if (path.includes("/download")) {
      if (path.includes("denied")) {
        response.writeHead(403, { "Content-Type": "application/json" });
        response.end(JSON.stringify({ code: "forbidden" }));
      } else {
        response.writeHead(200, { "Content-Type": "application/octet-stream" });
        response.end(Buffer.from([0, 255, 128, 42]));
      }
      return;
    }
    response.setHeader("Content-Type", "application/json");
    response.end(
      JSON.stringify({
        url: path,
        method: incoming.method,
        headers: incoming.headers,
        body: Buffer.concat(chunks).toString(),
      }),
    );
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  baseURL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => {
  server.closeAllConnections();
  await new Promise<void>((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve())),
  );
});

type Echo = {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: string;
};

it("Axios 序列化 JSON 和查询，保留调用方幂等键并返回原始 payload", async () => {
  const result = await request<Echo>("/echo", {
    baseURL,
    method: "POST",
    data: { name: "test" },
    params: { limit: 50, deleted: false, cursor: undefined },
    headers: { "Idempotency-Key": "original-key" },
  });
  expect(result.url).toBe("/echo?limit=50&deleted=false");
  expect(JSON.parse(result.body)).toEqual({ name: "test" });
  expect(result.headers["content-type"]).toContain("application/json");
  expect(result.headers["idempotency-key"]).toBe("original-key");
  expect(result.headers.cookie).toBeUndefined();
});

it("写请求缺少幂等键时生成 UUID，读取不生成", async () => {
  const write = await request<Echo>("/echo", {
    baseURL,
    method: "PATCH",
    data: {},
  });
  expect(write.headers["idempotency-key"]).toMatch(/^[0-9a-f-]{36}$/);
  const read = await request<Echo>("/echo", { baseURL });
  expect(read.headers["idempotency-key"]).toBeUndefined();
});

for (const [method, url] of [
  ["DELETE", "/api/sessions/00000000-0000-4000-8000-000000000001"],
  ["POST", "/api/me/sessions/revoke-others"],
]) {
  it(`${method} ${url} 未确认时保留原键、完成后才释放且不自动重试`, async () => {
    setCSRFToken("revocation-proof");
    const start = revocationAttempts.length;
    const options: RequestOptions = {
      baseURL,
      method,
      headers: { "X-Revocation-Fixture": "pending" },
    };
    try {
      const first = await pendingRevocation(url, options);
      expect(revocationAttempts).toHaveLength(start + 1);
      setCreationScope("other-creation-scope");
      const second = await pendingRevocation(url, options);
      expect(second.meta?.key).toBe(first.meta?.key);
      expect(revocationAttempts).toHaveLength(start + 2);
      await request(url, {
        ...options,
        headers: { "X-Revocation-Fixture": "complete" },
      });
      expect(revocationAttempts[start + 2]).toBe(first.meta?.key);
      const next = await pendingRevocation(url, options);
      expect(next.meta?.key).not.toBe(first.meta?.key);
    } finally {
      setCSRFToken(null);
    }
  });
}

it("撤权不借用另一身份的原键，也不改变调用方键或普通写请求", async () => {
  const url = "/api/sessions/00000000-0000-4000-8000-000000000002";
  const options: RequestOptions = {
    baseURL,
    method: "DELETE",
    headers: { "X-Revocation-Fixture": "pending" },
  };
  try {
    setCSRFToken("revocation-first-identity");
    const first = await pendingRevocation(url, options);
    setCSRFToken("revocation-second-identity");
    const second = await pendingRevocation(url, options);
    expect(second.meta?.key).not.toBe(first.meta?.key);
    const explicit = await pendingRevocation(url, {
      ...options,
      headers: {
        "X-Revocation-Fixture": "pending",
        "idempotency-key": "caller-owned-key",
      },
    });
    expect(explicit.meta?.key).toBe("caller-owned-key");
    const original = await pendingRevocation(url, options);
    expect(original.meta?.key).toBe(second.meta?.key);
    const other = await pendingRevocation("/api/me/password", {
      ...options,
      method: "POST",
    });
    const another = await pendingRevocation("/api/me/password", {
      ...options,
      method: "POST",
    });
    expect(other.meta?.key).not.toBe(another.meta?.key);
  } finally {
    setCSRFToken(null);
  }
});

it("迟到的已完成响应不释放下一次撤权的原键", async () => {
  setCSRFToken("revocation-concurrent-proof");
  const url = "/api/sessions/00000000-0000-4000-8000-000000000003";
  const keys: string[] = [];
  const replies: Array<() => void> = [];
  let started!: () => void;
  const ready = new Promise<void>((resolve) => {
    started = resolve;
  });
  const adapter: AxiosAdapter = (config) =>
    new Promise((resolve) => {
      keys.push(String(config.headers.get("Idempotency-Key")));
      replies.push(() =>
        resolve({
          config,
          status: 204,
          statusText: "No Content",
          headers: {},
          data: undefined,
        }),
      );
      if (replies.length === 2) started();
    });
  const first = request(url, { baseURL, method: "DELETE", adapter });
  const second = request(url, { baseURL, method: "DELETE", adapter });
  const options: RequestOptions = {
    baseURL,
    method: "DELETE",
    headers: { "X-Revocation-Fixture": "pending" },
  };
  try {
    await ready;
    expect(keys[1]).toBe(keys[0]);
    replies[0]();
    await first;
    const next = await pendingRevocation(url, options);
    expect(next.meta?.key).not.toBe(keys[0]);
    replies[1]();
    await second;
    const pending = await pendingRevocation(url, options);
    expect(pending.meta?.key).toBe(next.meta?.key);
    const otherTarget = await pendingRevocation(
      "/api/sessions/00000000-0000-4000-8000-000000000004",
      options,
    );
    expect(otherTarget.meta?.key).not.toBe(pending.meta?.key);
  } finally {
    for (const reply of replies) reply();
    await Promise.allSettled([first, second]);
    setCSRFToken(null);
  }
});

async function pendingRevocation(
  url: string,
  options: RequestOptions,
): Promise<RequestError> {
  try {
    await request(url, options);
  } catch (error) {
    if (!(error instanceof RequestError)) throw error;
    expect(error.status).toBe(503);
    return error;
  }
  throw new Error("unconfirmed revocation unexpectedly succeeded");
}

it("生成上传函数通过 Axios 发送包含实际边界的 multipart", async () => {
  const result = await uploadPersonalMediaAsset(
    { local_review_confirmed: true },
    new File(["original bytes"], "flower.png", { type: "image/png" }),
    { baseURL, headers: { "Idempotency-Key": "same-upload" } },
  );
  const echoed = result as Echo;
  expect(echoed.url).toBe("/api/media/library/uploads");
  expect(echoed.headers["content-type"]).toMatch(
    /^multipart\/form-data; boundary=/,
  );
  expect(echoed.headers["idempotency-key"]).toBe("same-upload");
  expect(echoed.body).toContain('filename="flower.png"');
  expect(echoed.body).toContain("original bytes");
  expect(echoed.body).toContain('name="local_review_confirmed"\r\n\r\ntrue');
});

it("生成下载函数使用显式 Axios responseType 保留原始字节", async () => {
  const blob = await downloadLibraryMediaAsset(
    { item_id: "asset-id", scope: "personal" },
    {
      baseURL,
      adapter: "fetch",
      responseType: "blob",
      headers: { "X-Test": "download" },
    },
  );
  expect(blob).toBeInstanceOf(Blob);
  expect([...new Uint8Array(await blob.arrayBuffer())]).toEqual([
    0, 255, 128, 42,
  ]);
  await expect(
    downloadLibraryMediaAsset(
      { item_id: "denied", scope: "personal" },
      { baseURL, adapter: "fetch", responseType: "blob" },
    ),
  ).rejects.toEqual(new RequestError("forbidden", 403));
});

it("统一保留 HTTP 错误码、状态和元数据，支持 204", async () => {
  await expect(request("/problem", { baseURL })).rejects.toMatchObject({
    code: "revision_conflict",
    status: 409,
    meta: { revision: 2 },
  });
  await expect(request("/empty", { baseURL })).resolves.toBeUndefined();
});

it("保留 AI 接入失败的业务码和 HTTP 状态", async () => {
  await expect(
    request("/api/ai/admin/onboarding/fixture/verify", { baseURL }),
  ).rejects.toEqual(new RequestError("insufficient_credits", 402));
});

it("超时转换为未确认错误，主动取消保持 Axios 取消语义", async () => {
  await expect(request("/slow", { baseURL, timeout: 20 })).rejects.toEqual(
    new RequestError("request_unconfirmed"),
  );
  const controller = new AbortController();
  const pending = request("/slow", { baseURL, signal: controller.signal });
  controller.abort();
  const error = await pending.catch((error) => error);
  expect(axios.isCancel(error)).toBe(true);
  expect(error).not.toBeInstanceOf(RequestError);
});

it("401 invalidation is bound to the sending session generation and keeps the original proof", async () => {
  const { setCSRFToken, subscribeSessionInvalidation } =
    await import("@/lib/request");
  const notifications: number[] = [];
  const unsubscribe = subscribeSessionInvalidation((generation) =>
    notifications.push(generation),
  );
  let rejectOld!: () => void;
  let originalProof = "";
  setCSRFToken("old-proof");
  const pending = request("/api/me/password", {
    method: "POST",
    adapter: async (config) =>
      new Promise((_resolve, reject) => {
        originalProof = String(config.headers.get("X-CSRF-Token"));
        rejectOld = () =>
          reject(
            new axios.AxiosError(
              "unauthenticated",
              undefined,
              config,
              undefined,
              {
                status: 401,
                statusText: "Unauthorized",
                headers: {},
                config,
                data: { code: "unauthenticated" },
              },
            ),
          );
      }),
  });
  await new Promise((resolve) => setTimeout(resolve, 0));
  setCSRFToken("new-proof");
  rejectOld();
  expect(axios.isCancel(await pending.catch((error) => error))).toBe(true);
  expect(originalProof).toBe("old-proof");
  expect(notifications).toEqual([]);
  await expect(
    request("/api/me", {
      adapter: async (config) => {
        throw new axios.AxiosError(
          "unauthenticated",
          undefined,
          config,
          undefined,
          {
            status: 401,
            statusText: "Unauthorized",
            headers: {},
            config,
            data: { code: "unauthenticated" },
          },
        );
      },
    }),
  ).rejects.toEqual(new RequestError("unauthenticated", 401));
  expect(notifications).toHaveLength(1);
  unsubscribe();
  setCSRFToken(null);
});

it("wrong reauthentication password preserves the current session, other private invalid_credentials does not", async () => {
  const { setCSRFToken, subscribeSessionInvalidation } =
    await import("@/lib/request");
  const calls: number[] = [];
  const stop = subscribeSessionInvalidation((generation) =>
    calls.push(generation),
  );
  setCSRFToken("proof");
  const adapter: import("axios").AxiosAdapter = async (config) => {
    throw new axios.AxiosError(
      "invalid_credentials",
      undefined,
      config,
      undefined,
      {
        status: 401,
        statusText: "Unauthorized",
        headers: {},
        config,
        data: { code: "invalid_credentials" },
      },
    );
  };
  await expect(
    request("/api/me/reauthentication", { method: "POST", adapter }),
  ).rejects.toEqual(new RequestError("invalid_credentials", 401));
  expect(calls).toEqual([]);
  await expect(request("/api/me", { adapter })).rejects.toEqual(
    new RequestError("invalid_credentials", 401),
  );
  expect(calls).toHaveLength(1);
  stop();
  setCSRFToken(null);
});

it("切换空间取消旧读取，切换期间阻止新写入，完成后只发送新范围", async () => {
  const { setCreationScope, setScopeSwitching } = await import("@/lib/request");
  setCreationScope("old");
  const pending = request("/slow", { baseURL });
  setScopeSwitching(true);
  setCreationScope("new");
  expect(axios.isCancel(await pending.catch((e) => e))).toBe(true);
  await expect(request("/echo", { baseURL, method: "POST" })).rejects.toEqual(
    new RequestError("scope_switch_pending", 409),
  );
  setScopeSwitching(false);
  const read = await request<Echo>("/echo", { baseURL });
  expect(read.headers["x-creation-scope"]).toBe("new");
  setCreationScope(null);
});

it("向订阅者发布新空间后，订阅回调发起的请求使用新范围", async () => {
  setCreationScope("old");
  const observed: (string | null)[] = [];
  const requests: Promise<Echo | Error>[] = [];
  const unsubscribe = subscribeContextChange(() => {
    observed.push(getCreationScope());
    requests.push(
      request<Echo>("/echo", { baseURL }).catch((error: Error) => error),
    );
  });
  try {
    setCreationScope("new");
    const results = await Promise.all(requests);
    expect(observed).toEqual(["new"]);
    expect(results).toMatchObject([{ headers: { "x-creation-scope": "new" } }]);
  } finally {
    unsubscribe();
    setCreationScope(null);
  }
});

it("切换空间后新请求独立于旧续期，旧续期完成不会解除新请求的等待", async () => {
  setCreationScope("old");
  const oldRenewal = Promise.withResolvers<void>();
  const newRenewal = Promise.withResolvers<void>();
  trackSessionRenewal(oldRenewal.promise);
  const oldRequest = request("/echo", { baseURL }).catch((error) => error);
  const requests: Promise<Echo | Error>[] = [];
  const unsubscribe = subscribeContextChange(() => {
    requests.push(
      request<Echo>("/echo", { baseURL }).catch((error: Error) => error),
    );
  });
  try {
    setCreationScope("new");
    trackSessionRenewal(newRenewal.promise);
    oldRenewal.reject(new axios.CanceledError());
    expect(axios.isCancel(await oldRequest)).toBe(true);
    expect(await requests[0]).toMatchObject({
      headers: { "x-creation-scope": "new" },
    });
    const reachedAdapter = mockFn();
    const newRequest = request("/echo", {
      baseURL,
      adapter: async (config) => {
        reachedAdapter();
        return {
          config,
          status: 204,
          statusText: "",
          headers: {},
          data: undefined,
        };
      },
    });
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(reachedAdapter).not.toHaveBeenCalled();
    newRenewal.resolve();
    await newRequest;
    expect(reachedAdapter).toHaveBeenCalledTimes(1);
  } finally {
    oldRenewal.resolve();
    newRenewal.resolve();
    trackSessionRenewal(null);
    unsubscribe();
    setCreationScope(null);
  }
});

it("会话切换一次性发布新凭据和清空后的空间", async () => {
  setCSRFToken("old-session-proof");
  setCreationScope("old");
  const previousSession = getSessionGeneration();
  const previousScope = getScopeGeneration();
  const observed: unknown[][] = [];
  const requests: Promise<Echo | Error>[] = [];
  const unsubscribe = subscribeContextChange(() => {
    observed.push([
      getCSRFToken(),
      getCreationScope(),
      getSessionGeneration(),
      getScopeGeneration(),
    ]);
    requests.push(
      request<Echo>("/echo", { baseURL, method: "POST" }).catch(
        (error: Error) => error,
      ),
    );
  });
  try {
    setCSRFToken("new-session-proof");
    const results = await Promise.all(requests);
    expect(observed).toEqual([
      ["new-session-proof", null, previousSession + 1, previousScope + 1],
    ]);
    expect(results).toMatchObject([
      { headers: { "x-csrf-token": "new-session-proof" } },
    ]);
    expect(results[0]).not.toHaveProperty(["headers", "x-creation-scope"]);
  } finally {
    unsubscribe();
    setCSRFToken(null);
  }
});

it("上下文快照接受无变化设置，拒绝切换后回到相同空间或身份", () => {
  setCSRFToken("original-proof");
  setCreationScope("original");
  try {
    const { isCurrent: beforeScope } = captureRequestContext();
    setCSRFToken("original-proof");
    setCreationScope("original");
    expect(beforeScope()).toBe(true);
    setCreationScope("other");
    setCreationScope("original");
    expect(beforeScope()).toBe(false);
    const { isCurrent: beforeSession } = captureRequestContext();
    setCSRFToken("other-proof");
    setCSRFToken("original-proof");
    setCreationScope("original");
    expect(beforeSession()).toBe(false);
  } finally {
    setCSRFToken(null);
  }
});

it("旧身份的成功响应在新身份激活后同样作废", async () => {
  const { setCSRFToken } = await import("@/lib/request");
  setCSRFToken("old-success-proof");
  let finish!: () => void;
  const pending = request("/api/me", {
    adapter: async (config) =>
      new Promise((resolve) => {
        finish = () =>
          resolve({
            data: { email: "old@example.com" },
            status: 200,
            statusText: "OK",
            headers: {},
            config,
          });
      }),
  });
  await new Promise((resolve) => setTimeout(resolve, 0));
  setCSRFToken("new-success-proof");
  finish();
  const result = await pending.catch((e) => e);
  expect(axios.isCancel(result)).toBe(true);
  setCSRFToken(null);
});

it.each([
  { boundary: "scope", status: 401 },
  { boundary: "caller", status: 401 },
  { boundary: "scope", status: 403 },
  { boundary: "caller", status: 403 },
])(
  "迟到Blob$status解析期间$boundary取消后没有会话失效或权限刷新副作用",
  async ({ boundary, status }) => {
    const {
      setCSRFToken,
      setCreationScope,
      subscribeSessionInvalidation,
      subscribeScopeDenied,
    } = await import("@/lib/request");
    const invalidations: number[] = [];
    let denials = 0;
    const stop = subscribeSessionInvalidation((n) => invalidations.push(n));
    const stopDenied = subscribeScopeDenied(() => denials++);
    setCSRFToken("blob-proof");
    setCreationScope("old");
    let finish!: (value: string) => void;
    let started!: () => void;
    const parsing = new Promise<void>((resolve) => (started = resolve));
    const problem = new Blob();
    problem.text = () => {
      started();
      return new Promise<string>((resolve) => (finish = resolve));
    };
    const controller = new AbortController();
    const pending = request("/api/platform/user-exports/export/download", {
      signal: controller.signal,
      adapter: async (config) => {
        throw new axios.AxiosError(
          "unauthenticated",
          undefined,
          config,
          undefined,
          {
            status,
            statusText: status === 401 ? "Unauthorized" : "Forbidden",
            headers: {},
            config,
            data: problem,
          },
        );
      },
    });
    await parsing;
    if (boundary === "scope") setCreationScope("new");
    else controller.abort();
    finish(
      JSON.stringify({
        code: status === 401 ? "unauthenticated" : "forbidden",
      }),
    );
    const result = await pending.catch((e) => e);
    expect(axios.isCancel(result)).toBe(true);
    expect(invalidations).toEqual([]);
    expect(denials).toBe(0);
    stop();
    stopDenied();
    setCSRFToken(null);
  },
);

it("refreshIsSingleFlightAcrossTwentyReads", async () => {
  const { setCSRFToken, setSessionRecovery } = await import("@/lib/request");
  setCSRFToken("stable");
  let recovered = false;
  let refreshes = 0;
  setSessionRecovery(async () => {
    refreshes++;
    await new Promise((r) => setTimeout(r, 5));
    recovered = true;
  });
  const adapter: import("axios").AxiosAdapter = async (config) => {
    expect(config).not.toHaveProperty("sessionRecovery");
    if (!recovered)
      throw new axios.AxiosError("expired", undefined, config, undefined, {
        status: 401,
        statusText: "Unauthorized",
        headers: {},
        config,
        data: { code: "access_expired" },
      });
    return { status: 200, statusText: "OK", headers: {}, config, data: "kept" };
  };
  try {
    expect(
      await Promise.all(
        Array.from({ length: 20 }, () => request("/api/me", { adapter })),
      ),
    ).toEqual(Array(20).fill("kept"));
    expect(refreshes).toBe(1);
  } finally {
    setSessionRecovery(null);
    setCSRFToken(null);
  }
});

it("alreadySentMutationIsNeverReplayed", async () => {
  const { setCSRFToken, setSessionRecovery, subscribeSessionInvalidation } =
    await import("@/lib/request");
  setCSRFToken("stable");
  let sends = 0;
  let invalidations = 0;
  const stop = subscribeSessionInvalidation(() => invalidations++);
  setSessionRecovery(async () => {});
  try {
    await expect(
      request("/api/generate", {
        method: "POST",
        adapter: async (config) => {
          sends++;
          throw new axios.AxiosError("expired", undefined, config, undefined, {
            status: 401,
            statusText: "Unauthorized",
            headers: {},
            config,
            data: { code: "access_expired" },
          });
        },
      }),
    ).rejects.toMatchObject({ code: "access_expired" });
    expect(sends).toBe(1);
    expect(invalidations).toBe(0);
  } finally {
    stop();
    setSessionRecovery(null);
    setCSRFToken(null);
  }
});

it.each(["invalid_credentials", "current_password_invalid"])(
  "wrong current password %s preserves identity",
  async (code) => {
    const { setCSRFToken, subscribeSessionInvalidation } =
      await import("@/lib/request");
    setCSRFToken("stable");
    let invalidations = 0;
    const stop = subscribeSessionInvalidation(() => invalidations++);
    try {
      await expect(
        request("/api/me/password", {
          method: "POST",
          adapter: async (config) => {
            throw new axios.AxiosError(code, undefined, config, undefined, {
              status: 401,
              statusText: "Unauthorized",
              headers: {},
              config,
              data: { code },
            });
          },
        }),
      ).rejects.toMatchObject({ code });
      expect(invalidations).toBe(0);
    } finally {
      stop();
      setCSRFToken(null);
    }
  },
);
it("late expired reads share the completed recovery without a second rotation", async () => {
  const { setCSRFToken, setSessionRecovery } = await import("@/lib/request");
  setCSRFToken("stable");
  let refreshes = 0;
  let recovered = false;
  let release!: () => void;
  setSessionRecovery(async () => {
    refreshes++;
    recovered = true;
  });
  const adapter: import("axios").AxiosAdapter = async (config) => {
    const expired = !recovered;
    if (config.url === "/api/slow" && expired)
      await new Promise<void>((r) => (release = r));
    if (expired)
      throw new axios.AxiosError("expired", undefined, config, undefined, {
        status: 401,
        statusText: "Unauthorized",
        headers: {},
        config,
        data: { code: "access_expired" },
      });
    return { status: 200, statusText: "OK", headers: {}, config, data: "kept" };
  };
  try {
    const slow = request("/api/slow", { adapter });
    await request("/api/fast", { adapter });
    release();
    await slow;
    expect(refreshes).toBe(1);
  } finally {
    setSessionRecovery(null);
    setCSRFToken(null);
  }
});
it("a write waits for pending recovery and canceled waiters preserve Axios semantics", async () => {
  const { setCSRFToken, setSessionRecovery } = await import("@/lib/request");
  setCSRFToken("stable");
  let recovered = false;
  let finish!: () => void;
  setSessionRecovery(
    () =>
      new Promise<void>(
        (r) =>
          (finish = () => {
            recovered = true;
            r();
          }),
      ),
  );
  const adapter: import("axios").AxiosAdapter = async (config) => {
    if (!recovered)
      throw new axios.AxiosError("expired", undefined, config, undefined, {
        status: 401,
        statusText: "Unauthorized",
        headers: {},
        config,
        data: { code: "access_expired" },
      });
    return {
      status: 200,
      statusText: "OK",
      headers: {},
      config,
      data: config.method,
    };
  };
  try {
    const read = request("/api/me", { adapter });
    await new Promise((r) => setTimeout(r, 0));
    let sends = 0;
    const write = request("/api/write", {
      method: "POST",
      adapter: async (config) => {
        sends++;
        return adapter(config);
      },
    });
    const controller = new AbortController();
    const canceled = request("/api/read", {
      signal: controller.signal,
      adapter,
    }).catch((e) => e);
    controller.abort();
    expect(axios.isCancel(await canceled)).toBe(true);
    expect(sends).toBe(0);
    finish();
    expect(await write).toBe("post");
    await read;
    expect(sends).toBe(1);
  } finally {
    setSessionRecovery(null);
    setCSRFToken(null);
  }
});

it.each([
  "origin_forbidden",
  "origin_mismatch",
  "csrf_invalid",
  "session_invalid",
  "session_cookie_conflict",
])("%s never revalidates business spaces", async (code) => {
  const { setCSRFToken, setCreationScope, subscribeScopeDenied } =
    await import("@/lib/request");
  setCSRFToken("stable");
  setCreationScope("team");
  let denials = 0;
  const stop = subscribeScopeDenied(() => denials++);
  try {
    await expect(
      request("/api/write", {
        method: "POST",
        adapter: async (config) => {
          throw new axios.AxiosError(code, undefined, config, undefined, {
            status: 403,
            statusText: "Forbidden",
            headers: {},
            config,
            data: { code },
          });
        },
      }),
    ).rejects.toMatchObject({ code });
    expect(denials).toBe(0);
  } finally {
    stop();
    setCSRFToken(null);
  }
});
it.each([
  ["/api/media/library/items/item/download", 1],
  ["/api/projects/project/media/item/download", 1],
  ["/api/projects/project/media/item/original", 1],
  ["/api/media/library/items/item/preview", 0],
  ["/api/projects/project/archive/download", 0],
  ["/api/me/spaces", 0],
] as const)(
  "原件访问被隐藏时只通知复查空间，不重试 %s",
  async (url, expected) => {
    const previous = getCreationScope();
    setCreationScope("team");
    let denials = 0;
    let attempts = 0;
    const stop = subscribeScopeDenied(() => denials++);
    try {
      await expect(
        request(url, {
          responseType: "blob",
          adapter: async (config) => {
            attempts++;
            throw new axios.AxiosError(
              "not_found",
              undefined,
              config,
              undefined,
              {
                status: 404,
                statusText: "Not Found",
                headers: {},
                config,
                data: new Blob([JSON.stringify({ code: "not_found" })]),
              },
            );
          },
        }),
      ).rejects.toMatchObject({ status: 404, code: "not_found" });
      expect(denials).toBe(expected);
      expect(attempts).toBe(1);
      expect(getCreationScope()).toBe("team");
    } finally {
      stop();
      setCreationScope(previous);
    }
  },
);
it("scope changes while recovery waits cancel reads and prevent queued writes", async () => {
  const { setCSRFToken, setCreationScope, setSessionRecovery } =
    await import("@/lib/request");
  setCSRFToken("stable");
  setCreationScope("old");
  let finish!: () => void;
  setSessionRecovery(() => new Promise<void>((r) => (finish = r)));
  const adapter: import("axios").AxiosAdapter = async (config) => {
    throw new axios.AxiosError("expired", undefined, config, undefined, {
      status: 401,
      statusText: "Unauthorized",
      headers: {},
      config,
      data: { code: "access_expired" },
    });
  };
  try {
    const read = request("/api/me", { adapter }).catch((e) => e);
    await new Promise((r) => setTimeout(r, 0));
    let sends = 0;
    const write = request("/api/write", {
      method: "POST",
      adapter: async (config) => {
        sends++;
        return adapter(config);
      },
    }).catch((e) => e);
    setCreationScope("new");
    finish();
    expect(axios.isCancel(await read)).toBe(true);
    expect(axios.isCancel(await write)).toBe(true);
    expect(sends).toBe(0);
  } finally {
    setSessionRecovery(null);
    setCSRFToken(null);
  }
});

it("只允许显式读取本人参考素材，复制写入仍由当前团队授权", async () => {
  const prior = getCreationScope();
  const team = "22222222-2222-4222-8222-222222222222";
  const personalSourceScope = "11111111-1111-4111-8111-111111111111";
  const id = "33333333-3333-4333-8333-333333333333";
  const input = { baseURL, personalSourceScope, params: { scope: "personal" } };
  setCreationScope(team);
  try {
    for (const path of [
      "/api/media/library",
      "/api/media/library/items/" + id,
      "/api/media/library/items/" + id + "/preview",
    ]) {
      const echo = await request<Echo>(path, input);
      expect(echo.headers["x-creation-scope"]).toBe(personalSourceScope);
      expect(getCreationScope()).toBe(team);
    }
    for (const [url, options] of [
      ["/api/media/library", { method: "POST" }],
      ["/api/media/library", { params: { scope: "project" } }],
      ["/api/media/library/items/" + id + "/download", {}],
      ["/api/teams/" + id + "/credits", {}],
      ["/api/media/library", { personalSourceScope: "invalid" }],
    ] as const) {
      await expect(
        request(url, { ...input, ...options }),
      ).rejects.toMatchObject({
        status: 422,
        code: "invalid_creation_scope",
      });
    }
    const write = await request<Echo>("/api/media/transfers", {
      baseURL,
      method: "POST",
    });
    expect(write.headers["x-creation-scope"]).toBe(team);
  } finally {
    setCreationScope(prior);
  }
});
