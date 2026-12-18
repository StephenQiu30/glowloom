/** @jest-environment node */

import { GET, POST, PUT } from "@/app/api/[...path]/route";

import { afterEach, expect, it, jest } from "@jest/globals";

import { mockFn, restoreGlobals, stubGlobal } from "../../../../test-mocks";

afterEach(() => restoreGlobals());

it("素材复制提交、状态和控制保留原始契约，不向状态读取注入库作用域", async () => {
  const fetcher = mockFn().mockImplementation(() =>
    Promise.resolve(new Response("{}")),
  );
  stubGlobal("fetch", fetcher);
  const collection = "media/library/transfers";
  const job = `${collection}/11111111-1111-4111-8111-111111111111`;
  const body = '{"revision":2}';
  for (const path of [
    collection,
    ...["cancel", "retry", "reconcile"].map((action) => `${job}/${action}`),
  ]) {
    const response = await POST(
      new Request(`http://localhost/api/${path}`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": "frozen-copy-key",
          "X-CSRF-Token": "csrf-proof",
          "X-Creation-Scope": "scope-proof",
        },
        body,
      }),
      context(path),
    );
    expect(response.status).toBe(200);
    const [url, init] = fetcher.mock.calls.at(-1)!;
    expect((url as URL).pathname).toBe(`/api/${path}`);
    expect((url as URL).search).toBe("");
    expect(await new Response(init.body).text()).toBe(body);
    expect(init.headers.get("Idempotency-Key")).toBe("frozen-copy-key");
    expect(init.headers.get("X-CSRF-Token")).toBe("csrf-proof");
    expect(init.headers.get("X-Creation-Scope")).toBe("scope-proof");
  }
  expect(
    (await GET(new Request(`http://localhost/api/${job}`), context(job)))
      .status,
  ).toBe(200);
  expect((fetcher.mock.calls.at(-1)![0] as URL).search).toBe("");
  const query =
    "scope=project&project_id=22222222-2222-4222-8222-222222222222&page=2&page_size=10";
  expect(
    (
      await GET(
        new Request(`http://localhost/api/${collection}?${query}`),
        context(collection),
      )
    ).status,
  ).toBe(200);
  expect((fetcher.mock.calls.at(-1)![0] as URL).searchParams.toString()).toBe(
    query,
  );
  fetcher.mockClear();
  for (const [path, extra] of [
    [job, "scope=personal"],
    [collection, "actor_id=foreign"],
    [collection, "page=1&page=2"],
  ]) {
    expect(
      (
        await GET(
          new Request(`http://localhost/api/${path}?${extra}`),
          context(path),
        )
      ).status,
    ).toBe(422);
  }
  expect(
    (
      await POST(
        new Request(`http://localhost/api/${collection}?scope=personal`, {
          method: "POST",
          body: "{}",
        }),
        context(collection),
      )
    ).status,
  ).toBe(422);
  expect(
    (
      await PUT(
        new Request(`http://localhost/api/${job}`, {
          method: "PUT",
          body: "{}",
        }),
        context(job),
      )
    ).status,
  ).toBe(405);
  expect(fetcher).not.toHaveBeenCalled();
});

it("视频链接导入等待后端五分钟有界处理，普通读取仍保持短超时", async () => {
  const timeout = jest
    .spyOn(AbortSignal, "timeout")
    .mockImplementation(() => new AbortController().signal);
  try {
    stubGlobal(
      "fetch",
      mockFn().mockImplementation(() => Promise.resolve(new Response("{}"))),
    );
    const path = "media/library/video-links";
    await POST(
      new Request(`http://localhost/api/${path}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      }),
      context(path),
    );
    expect(timeout).toHaveBeenLastCalledWith(310000);
    await GET(
      new Request("http://localhost/api/style-library"),
      context("style-library"),
    );
    expect(timeout).toHaveBeenLastCalledWith(10000);
  } finally {
    timeout.mockRestore();
  }
});

it("风格筛选与个人库超清条件透传，视频链接写入保留原幂等键且拒绝额外查询", async () => {
  const fetcher = mockFn().mockImplementation(() =>
    Promise.resolve(new Response("{}")),
  );
  stubGlobal("fetch", fetcher);
  const styles = "style-library";
  expect(
    (
      await GET(
        new Request(
          `http://localhost/api/${styles}?q=水墨&category=2d&mine=true&limit=24`,
        ),
        context(styles),
      )
    ).status,
  ).toBe(200);
  expect((fetcher.mock.calls.at(-1)![0] as URL).searchParams.get("mine")).toBe(
    "true",
  );
  expect(
    (
      await GET(
        new Request(`http://localhost/api/${styles}?actor_id=foreign`),
        context(styles),
      )
    ).status,
  ).toBe(422);
  const library = "media/library";
  expect(
    (
      await GET(
        new Request(
          `http://localhost/api/${library}?scope=personal&resolutions=2K%2C4K&actor_id=foreign`,
        ),
        context(library),
      )
    ).status,
  ).toBe(200);
  const upstream = fetcher.mock.calls.at(-1)![0] as URL;
  expect(upstream.searchParams.get("resolutions")).toBe("2K,4K");
  expect(upstream.searchParams.has("actor_id")).toBe(false);
  const links = "media/library/video-links";
  expect(
    (
      await POST(
        new Request(`http://localhost/api/${links}`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Idempotency-Key": "original-key",
          },
          body: '{"url":"https://v.douyin.com/test","local_review_confirmed":true}',
        }),
        context(links),
      )
    ).status,
  ).toBe(200);
  expect(fetcher.mock.calls.at(-1)![1].headers.get("Idempotency-Key")).toBe(
    "original-key",
  );
  fetcher.mockClear();
  expect(
    (
      await POST(
        new Request(`http://localhost/api/${links}?actor_id=foreign`, {
          method: "POST",
          body: "{}",
        }),
        context(links),
      )
    ).status,
  ).toBe(422);
  expect(fetcher).not.toHaveBeenCalled();
});

it("短剧剧本接口保留版本与幂等键，并拒绝未声明的权限查询", async () => {
  const upstream = mockFn(() => Promise.resolve(new Response("{}")));
  stubGlobal("fetch", upstream);
  const id = "00000000-0000-4000-8000-000000000001";
  const path = `projects/${id}/script-sources`;
  const url = `http://localhost/api/${path}`;
  expect(
    (await GET(new Request(`${url}?version_id=${id}`), context(path))).status,
  ).toBe(200);
  expect(upstream).toHaveBeenLastCalledWith(
    expect.objectContaining({ search: `?version_id=${id}` }),
    expect.objectContaining({ method: "GET" }),
  );
  expect(
    (await GET(new Request(`${url}?actor_id=${id}`), context(path))).status,
  ).toBe(422);
  expect(
    (
      await POST(
        new Request(url, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Idempotency-Key": id,
          },
          body: "{}",
        }),
        context(path),
      )
    ).status,
  ).toBe(200);
  expect(upstream).toHaveBeenLastCalledWith(
    expect.any(URL),
    expect.objectContaining({ headers: expect.any(Headers) }),
  );
  const [, init] = (upstream.mock.calls as unknown as [URL, RequestInit][]).at(
    -1,
  )!;
  expect(new Headers(init.headers).get("Idempotency-Key")).toBe(id);
  const source = `${path}/${id}`;
  const update = await PUT(
    new Request(`${url}/${id}`, {
      method: "PUT",
      headers: { "Idempotency-Key": id },
      body: JSON.stringify({ expected_revision: 1, base_version_id: id }),
    }),
    context(source),
  );
  expect(update.status).toBe(200);
  expect(upstream).toHaveBeenLastCalledWith(
    expect.objectContaining({ pathname: `/api/${source}` }),
    expect.objectContaining({ method: "PUT" }),
  );
  expect(upstream).toHaveBeenCalledTimes(3);
});

it("画布助手只开放私有会话读取和绑定路径，不接受外部owner查询", async () => {
  const fetcher = mockFn().mockImplementation(() =>
    Promise.resolve(new Response('{"items":[]}')),
  );
  stubGlobal("fetch", fetcher);
  const id = "00000000-0000-4000-8000-000000000001",
    base = `canvases/${id}/assistant-sessions`;
  for (const path of [base, `${base}/${id}`])
    expect(
      (await GET(new Request(`http://localhost/api/${path}`), context(path)))
        .status,
    ).toBe(200);
  for (const path of [base, `${base}/${id}/turns`])
    expect(
      (
        await POST(
          new Request(`http://localhost/api/${path}`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: "{}",
          }),
          context(path),
        )
      ).status,
    ).toBe(200);
  fetcher.mockClear();
  expect(
    (
      await GET(
        new Request(`http://localhost/api/${base}?actor_id=other`),
        context(base),
      )
    ).status,
  ).toBe(422);
  expect(
    (
      await PUT(
        new Request(`http://localhost/api/${base}/${id}`, { method: "PUT" }),
        context(`${base}/${id}`),
      )
    ).status,
  ).toBe(405);
  expect(
    (
      await GET(
        new Request(`http://localhost/api/${base}/bad`),
        context(`${base}/bad`),
      )
    ).status,
  ).toBe(404);
  expect(fetcher).not.toHaveBeenCalled();
});

it("项目查询只透传允许的筛选参数，详情只读且必须是UUID", async () => {
  const fetcher = mockFn().mockResolvedValue(
    new Response('{"items":[],"next_cursor":null}'),
  );
  stubGlobal("fetch", fetcher);
  const response = await GET(
    new Request(
      "http://localhost/api/projects?q=film&limit=50&org_id=other&host=https://example.com",
    ),
    context("projects"),
  );
  expect(response.status).toBe(200);
  const upstream = fetcher.mock.calls[0][0] as URL;
  expect(upstream.searchParams.get("q")).toBe("film");
  expect(upstream.searchParams.get("limit")).toBe("50");
  expect(upstream.searchParams.has("org_id")).toBe(false);
  expect(upstream.searchParams.has("host")).toBe(false);
  fetcher.mockClear();
  expect(
    (
      await GET(
        new Request("http://localhost/api/canvases/wrong"),
        context("canvases/wrong"),
      )
    ).status,
  ).toBe(404);
  const detail = "projects/00000000-0000-4000-8000-000000000001";
  expect(
    (
      await POST(
        new Request(`http://localhost/api/${detail}`, { method: "POST" }),
        context(detail),
      )
    ).status,
  ).toBe(405);
  expect(fetcher).not.toHaveBeenCalled();
});

it("主体来源保持有界查询和目标空间头，不能注入个人owner或项目", async () => {
  const fetcher = mockFn().mockResolvedValue(new Response('{"items":[]}'));
  stubGlobal("fetch", fetcher);
  const scope = "00000000-0000-4000-8000-000000000003";
  const path = "subjects/sources";
  const query =
    "kind=image&favorite_only=true&page=2&page_size=12&search=geometry";
  const response = await GET(
    new Request(`http://localhost/api/${path}?${query}`, {
      headers: { "X-Creation-Scope": scope },
    }),
    context(path),
  );
  expect(response.status).toBe(200);
  expect(
    (fetcher.mock.calls[0][0] as URL).searchParams.get("favorite_only"),
  ).toBe("true");
  expect((fetcher.mock.calls[0][1] as RequestInit).headers).toBeDefined();
  expect(
    new Headers((fetcher.mock.calls[0][1] as RequestInit).headers).get(
      "X-Creation-Scope",
    ),
  ).toBe(scope);
  fetcher.mockClear();
  for (const extra of [
    "actor_id=other",
    "project_id=other",
    "scope=personal",
    "kind=video",
  ]) {
    expect(
      (
        await GET(
          new Request(`http://localhost/api/${path}?${query}&${extra}`),
          context(path),
        )
      ).status,
    ).toBe(422);
  }
  expect(fetcher).not.toHaveBeenCalled();
});

it("主体私有媒体及导出不开放未知查询或替代写入路径", async () => {
  const fetcher = mockFn().mockImplementation(() =>
    Promise.resolve(
      new Response("bytes", { headers: { "Content-Type": "image/png" } }),
    ),
  );
  stubGlobal("fetch", fetcher);
  const id = "00000000-0000-4000-8000-000000000001";
  const path = `subjects/${id}/versions/${id}/media/${id}`;
  expect(
    (await GET(new Request(`http://localhost/api/${path}`), context(path)))
      .status,
  ).toBe(200);
  fetcher.mockClear();
  expect(
    (
      await GET(
        new Request(`http://localhost/api/${path}?owner=other`),
        context(path),
      )
    ).status,
  ).toBe(422);
  expect(
    (
      await PUT(
        new Request(`http://localhost/api/${path}`, { method: "PUT" }),
        context(path),
      )
    ).status,
  ).toBe(405);
  expect(fetcher).not.toHaveBeenCalled();
});
const context = (path: string) => ({
  params: Promise.resolve({ path: path.split("/") }),
});

it.each([
  [
    "operations/history",
    "kind=document&favorite_only=true&process_types=super_resolution&resolutions=2K%2C4K&ratios=16%3A9&generation_modes=multi_frame&search=story&from_day=2026-10-01&through_day=2026-10-03&time_zone=Asia%2FShanghai&order=asc&limit=24&cursor=fixture",
  ],
  [
    "canvases",
    "kind=short_drama&collection=current&favorite_only=true&sort=created&order=desc&created_before=2026-10-29T00%3A00%3A00Z&limit=24",
  ],
])(
  "asset query %s forwards only its bounded GET contract",
  async (path, query) => {
    const fetcher = mockFn().mockResolvedValue(
      new Response('{"items":[],"next_cursor":null}'),
    );
    stubGlobal("fetch", fetcher);
    const response = await GET(
      new Request(`http://localhost/api/${path}?${query}`),
      context(path),
    );
    expect(response.status).toBe(200);
    expect((fetcher.mock.calls[0][0] as URL).search).toBe(
      `?${new URLSearchParams(query)}`,
    );
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    fetcher.mockClear();
    for (const invalid of [`${query}&actor_id=other`, `${query}&kind=image`]) {
      expect(
        (
          await GET(
            new Request(`http://localhost/api/${path}?${invalid}`),
            context(path),
          )
        ).status,
      ).toBe(422);
    }
    expect(
      (
        await POST(
          new Request(`http://localhost/api/${path}`, { method: "POST" }),
          context(path),
        )
      ).status,
    ).toBe(405);
    expect(fetcher).not.toHaveBeenCalled();
  },
);

it("project creation recovery is GET only and recent content order is preserved", async () => {
  const fetcher = mockFn().mockResolvedValue(
    new Response(
      '{"state":"unrecorded","project_id":null,"canvas_id":null,"project_status":null}',
    ),
  );
  stubGlobal("fetch", fetcher);
  const path = "project-creations/00000000-0000-4000-8000-000000000001";
  expect(
    (await GET(new Request(`http://localhost/api/${path}`), context(path)))
      .status,
  ).toBe(200);
  expect((fetcher.mock.calls[0][0] as URL).pathname).toBe(`/api/${path}`);
  fetcher.mockClear();
  expect(
    (
      await POST(
        new Request(`http://localhost/api/${path}`, { method: "POST" }),
        context(path),
      )
    ).status,
  ).toBe(405);
  expect(fetcher).not.toHaveBeenCalled();
  expect(
    (
      await GET(
        new Request("http://localhost/api/projects?order=recent_content"),
        context("projects"),
      )
    ).status,
  ).toBe(200);
  expect((fetcher.mock.calls[0][0] as URL).searchParams.get("order")).toBe(
    "recent_content",
  );
  fetcher.mockClear();
  expect(
    (
      await GET(
        new Request(`http://localhost/api/${path}?q=private`),
        context(path),
      )
    ).status,
  ).toBe(422);
  expect(
    (
      await GET(
        new Request("http://localhost/api/projects?order=wrong"),
        context("projects"),
      )
    ).status,
  ).toBe(422);
  expect(fetcher).not.toHaveBeenCalled();
});

it("project rename permits PATCH only on an exact project UUID and retains its key", async () => {
  const { PATCH } = await import("@/app/api/[...path]/route");
  const fetcher = mockFn().mockResolvedValue(new Response('{"revision":2}'));
  stubGlobal("fetch", fetcher);
  const path = "projects/00000000-0000-4000-8000-000000000001",
    key = "00000000-0000-4000-8000-000000000002";
  const response = await PATCH(
    new Request(`http://localhost/api/${path}`, {
      method: "PATCH",
      headers: { "Idempotency-Key": key },
      body: '{"expected_revision":1,"name":"统一名称"}',
    }),
    context(path),
  );
  expect(response.status).toBe(200);
  expect(fetcher.mock.calls[0][1].headers.get("Idempotency-Key")).toBe(key);
});
it("旧画布HTTP编辑入口被拒绝且不请求后端", async () => {
  const fetcher = mockFn();
  stubGlobal("fetch", fetcher);
  for (const path of [
    "canvases/00000000-0000-4000-8000-000000000001/commands",
    "canvases/wrong/commands",
  ]) {
    const response = await POST(
      new Request(`http://localhost/api/${path}`, {
        method: "POST",
        body: '{"expected_revision":1,"commands":[]}',
      }),
      context(path),
    );
    expect(response.status).toBe(404);
  }
  expect(fetcher).not.toHaveBeenCalled();
});
it("认证代理拒绝非注册资源且不发出上游请求", async () => {
  const fetcher = mockFn();
  stubGlobal("fetch", fetcher);
  const response = await GET(
    new Request("http://localhost/api/admin/accounts"),
    context("admin/accounts"),
  );
  expect(response.status).toBe(404);
  expect(fetcher).not.toHaveBeenCalled();
});
it("退役的生成和试跑接口返回 404，且不会请求后端", async () => {
  const fetcher = mockFn();
  stubGlobal("fetch", fetcher);
  const release = "admin/model-releases/00000000-0000-4000-8000-000000000001";
  const routes = [
    ["POST", "canvas/generation/submit", POST],
    ["POST", "generation/submit", POST],
    ["POST", `${release}/trial-quotes`, POST],
    ["GET", `${release}/trial-recovery`, GET],
  ] as const;
  for (const [method, path, handler] of routes) {
    const response = await handler(
      new Request(`http://localhost/api/${path}`, { method }),
      context(path),
    );
    expect(response.status).toBe(404);
  }
  expect(fetcher).not.toHaveBeenCalled();
});
it("代理传递真实会话Cookie、写入来源和回执Cookie并禁止缓存", async () => {
  const fetcher = mockFn().mockResolvedValue(
    new Response('{"session_id":"receipt"}', {
      status: 201,
      headers: {
        "Set-Cookie": "glowloom_session=test; HttpOnly; Path=/",
        "Content-Type": "application/json",
      },
    }),
  );
  stubGlobal("fetch", fetcher);
  const response = await POST(
    new Request("http://localhost/api/sessions", {
      method: "POST",
      headers: {
        Cookie: "glowloom_session=old",
        Origin: "http://localhost",
        "Idempotency-Key": "test",
      },
      body: '{"login_name":"alice"}',
    }),
    context("sessions"),
  );
  expect(response.status).toBe(201);
  expect(response.headers.get("Cache-Control")).toBe("no-store");
  expect(response.headers.get("Set-Cookie")).toContain("HttpOnly");
  const [, init] = fetcher.mock.calls[0];
  expect(init.headers.get("Cookie")).toBe("glowloom_session=old");
  expect(init.headers.get("Origin")).toBe("http://localhost");
});
it("上游失败返回明确503，超大请求不进入上游", async () => {
  const fetcher = mockFn().mockRejectedValue(new Error("offline"));
  stubGlobal("fetch", fetcher);
  const response = await GET(
    new Request("http://localhost/api/session"),
    context("session"),
  );
  expect(response.status).toBe(503);
  fetcher.mockClear();
  const tooLarge = await POST(
    new Request("http://localhost/api/sessions", {
      method: "POST",
      body: "x".repeat(1048577),
    }),
    context("sessions"),
  );
  expect(tooLarge.status).toBe(413);
  expect(fetcher).not.toHaveBeenCalled();
});
it("个人素材查询不透传外部地址或其他身份，私有下载保留附件头", async () => {
  const fetcher = mockFn().mockResolvedValue(
    new Response("file", {
      headers: {
        "Content-Disposition": "attachment; filename=test.png",
        "X-Content-Type-Options": "nosniff",
      },
    }),
  );
  stubGlobal("fetch", fetcher);
  const response = await GET(
    new Request(
      "http://localhost/api/media/library?scope=personal&actor_id=other&search=flower",
    ),
    context("media/library"),
  );
  expect(response.status).toBe(200);
  const [url] = fetcher.mock.calls[0];
  expect(url.searchParams.get("scope")).toBe("personal");
  expect(url.searchParams.has("project_id")).toBe(false);
  expect(url.searchParams.has("actor_id")).toBe(false);
  expect(url.searchParams.get("search")).toBe("flower");
  expect(response.headers.get("Content-Disposition")).toContain("attachment");
  expect(response.headers.get("Cache-Control")).toBe("no-store");
});
it("项目素材列表、预览和下载保留显式项目作用域，由后端核验权限", async () => {
  const pid = "00000000-0000-4000-8000-000000000001";
  const item = "00000000-0000-4000-8000-000000000002";
  const fetcher = mockFn().mockImplementation(
    async () => new Response("denied", { status: 403 }),
  );
  stubGlobal("fetch", fetcher);
  for (const path of [
    "media/library",
    `media/library/items/${item}/preview`,
    `media/library/items/${item}/download`,
  ]) {
    const result = await GET(
      new Request(
        `http://localhost/api/${path}?scope=project&project_id=${pid}&actor_id=foreign&host=https://other.invalid`,
        { headers: { "X-Creation-Scope": "current-scope" } },
      ),
      context(path),
    );
    expect(result.status).toBe(403);
    const [url, init] = fetcher.mock.calls.at(-1)!;
    expect(url.searchParams.get("scope")).toBe("project");
    expect(url.searchParams.get("project_id")).toBe(pid);
    expect(url.searchParams.has("actor_id")).toBe(false);
    expect(url.searchParams.has("host")).toBe(false);
    expect(init.headers.get("X-Creation-Scope")).toBe("current-scope");
  }
});
it.each([
  "scope=project",
  "scope=project&project_id=foreign",
  "scope=personal&project_id=00000000-0000-4000-8000-000000000001",
  "scope=team",
  "scope=personal&scope=project",
  "scope=project&project_id=00000000-0000-4000-8000-000000000001&project_id=00000000-0000-4000-8000-000000000002",
])("拒绝含糊或错误的素材作用域，不静默降为个人库：%s", async (query) => {
  const fetcher = mockFn();
  stubGlobal("fetch", fetcher);
  const result = await GET(
    new Request(`http://localhost/api/media/library?${query}`),
    context("media/library"),
  );
  expect(result.status).toBe(422);
  expect(fetcher).not.toHaveBeenCalled();
});
it.each(["media/library/uploads", "admin/provider-logos"])(
  "%s流式透传multipart正文和原幂等键，不受JSON 1MB上限影响",
  async (path) => {
    const fetcher = mockFn().mockImplementation(async (_url, init) => {
      const bytes = await new Response(init.body).arrayBuffer();
      expect(bytes.byteLength).toBe(1048580);
      expect(init.duplex).toBe("half");
      expect(init.headers.get("Idempotency-Key")).toBe("original-key");
      return new Response('{"asset":{}}', { status: 201 });
    });
    stubGlobal("fetch", fetcher);
    const result = await POST(
      new Request(`http://localhost/api/${path}`, {
        method: "POST",
        headers: {
          "Content-Type": "multipart/form-data; boundary=fixture",
          "Idempotency-Key": "original-key",
        },
        body: "x".repeat(1048580),
      }),
      context(path),
    );
    expect(result.status).toBe(201);
  },
);

it("供应商Logo上传有独立传输上限，超限不进入JSON缓冲", async () => {
  stubGlobal(
    "fetch",
    mockFn().mockImplementation(async (_url, init) => {
      await new Response(init.body).arrayBuffer();
      return new Response("{}");
    }),
  );
  const path = "admin/provider-logos";
  const result = await POST(
    new Request(`http://localhost/api/${path}`, {
      method: "POST",
      headers: { "Content-Type": "multipart/form-data; boundary=fixture" },
      body: "x".repeat(6 * 1024 * 1024 + 1),
    }),
    context(path),
  );
  expect(result.status).toBe(413);
  expect(await result.json()).toEqual({ code: "request_too_large" });
});

it("生成、主体与管理员接口保持封闭路径和查询范围", async () => {
  const fetcher = mockFn().mockImplementation(() =>
    Promise.resolve(new Response("{}")),
  );
  stubGlobal("fetch", fetcher);
  const pid = "11111111-1111-4111-8111-111111111111";
  await GET(
    new Request(
      `http://localhost/api/models?project_id=${pid}&capability=image.generate&org_id=other`,
    ),
    context("models"),
  );
  expect((fetcher.mock.calls[0][0] as URL).searchParams.get("capability")).toBe(
    "image.generate",
  );
  expect((fetcher.mock.calls[0][0] as URL).searchParams.has("org_id")).toBe(
    false,
  );
  const route = `platform/users/${pid}`;
  expect(
    (
      await PUT(
        new Request(`http://localhost/api/${route}`, {
          method: "PUT",
          body: '{"expected_revision":2}',
        }),
        context(route),
      )
    ).status,
  ).toBe(405);
  expect(
    (
      await POST(
        new Request(`http://localhost/api/admin/users/${pid}/delete`, {
          method: "POST",
        }),
        context(`admin/users/${pid}/delete`),
      )
    ).status,
  ).toBe(404);
});

it.each(["GET", "POST"])(
  "项目画布集合支持 %s 且拒绝无效项目标识",
  async (method) => {
    const fetcher = mockFn().mockImplementation(() =>
      Promise.resolve(new Response("{}")),
    );
    stubGlobal("fetch", fetcher);
    const path = "projects/00000000-0000-4000-8000-000000000001/canvases";
    const handler = method === "GET" ? GET : POST;
    const response = await handler(
      new Request(`http://localhost/api/${path}`, { method }),
      context(path),
    );
    expect(response.status).toBe(200);
    expect(fetcher.mock.calls[0][0].pathname).toBe(`/api/${path}`);
    expect(fetcher.mock.calls[0][1].method).toBe(method);
    fetcher.mockClear();
    const invalid = "projects/wrong/canvases";
    expect(
      (
        await handler(
          new Request(`http://localhost/api/${invalid}`, { method }),
          context(invalid),
        )
      ).status,
    ).toBe(404);
    expect(fetcher).not.toHaveBeenCalled();
  },
);

it("邮箱策略、本人 PATCH 与授权头实际经过 BFF，未知查询拒绝", async () => {
  const fetcher = mockFn().mockImplementation(
    async () =>
      new Response("{}", { headers: { "Content-Type": "application/json" } }),
  );
  stubGlobal("fetch", fetcher);
  const policy = await GET(
    new Request("http://localhost/api/auth-policy"),
    context("auth-policy"),
  );
  expect(policy.status).toBe(200);
  const { PATCH } = await import("@/app/api/[...path]/route");
  const result = await PATCH(
    new Request("http://localhost/api/me/preferences", {
      method: "PATCH",
      headers: {
        Origin: "http://localhost",
        "X-CSRF-Token": "bound-proof",
        "X-Creation-Scope": "11111111-1111-4111-8111-111111111111",
      },
      body: '{"theme":"dark"}',
    }),
    context("me/preferences"),
  );
  expect(result.status).toBe(200);
  expect(fetcher.mock.calls.at(-1)![1].headers.get("X-CSRF-Token")).toBe(
    "bound-proof",
  );
  expect(fetcher.mock.calls.at(-1)![1].headers.get("X-Creation-Scope")).toBe(
    "11111111-1111-4111-8111-111111111111",
  );
  const invalid = await GET(
    new Request("http://localhost/api/platform/users?host=other"),
    context("platform/users"),
  );
  expect(invalid.status).toBe(422);
});

it("all current registered identity handler contracts cross the bounded BFF", async () => {
  const { readFile } = await import("node:fs/promises");
  const handlers = await import("@/app/api/[...path]/route");
  const sources = await Promise.all(
    [
      "identity/adapter/http/auth_policy.go",
      "identity/adapter/http/email_auth.go",
      "identity/adapter/http/self_profile.go",
      "identity/adapter/http/session_directory.go",
      "identity/adapter/http/account_deletion.go",
      "identity/adapter/http/email_change.go",
      "identity/adapter/http/directory_export.go",
      "identity/adapter/http/governance_directory.go",
      "identity/adapter/http/platform_password_reset.go",
      "identity/adapter/http/platform_team_invitation.go",
      "creation/workspace/adapter/http/platform_team.go",
      "creation/workspace/adapter/http/team_avatar.go",
      "media/adapter/http/avatar.go",
      "media/adapter/http/provider_logo.go",
      "identity/adapter/http/event_query.go",
      "identity/adapter/http/platform_users.go",
      "identity/adapter/http/platform_delete.go",
      "identity/adapter/http/governance.go",
      "identity/adapter/http/invitation.go",
      "creation/workspace/adapter/http/team.go",
      "creation/workspace/adapter/http/team_lifecycle.go",
    ].map((file) => readFile(`../backend/internal/${file}`, "utf8")),
  );
  const fetcher = mockFn().mockImplementation(async () => new Response("{}"));
  stubGlobal("fetch", fetcher);
  for (const source of sources)
    for (const match of source.matchAll(
      /@Router (\/api\/\S+) \[(get|post|patch|put|delete)\]/g,
    )) {
      const path = match[1]
        .slice(5)
        .replace(/\{[^}]+\}/g, "11111111-1111-4111-8111-111111111111");
      const method = match[2].toUpperCase() as
        "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
      const response = await handlers[method](
        new Request(`http://localhost/api/${path}`, { method }),
        context(path),
      );
      expect(response.status).toBe(200);
    }
});
it.each([
  "accounts/register",
  "accounts/availability",
  "admin/users",
  "admin/users/11111111-1111-4111-8111-111111111111",
  "teams/wrong/members",
  "platform/users/not-a-uuid/delete",
])("retired or unknown route %s is never forwarded", async (path) => {
  const fetcher = mockFn();
  stubGlobal("fetch", fetcher);
  const response = await POST(
    new Request(`http://localhost/api/${path}`, { method: "POST" }),
    context(path),
  );
  expect(response.status).toBe(404);
  expect(fetcher).not.toHaveBeenCalled();
});
it("identity query filters preserve exact values and reject duplicates", async () => {
  const fetcher = mockFn().mockResolvedValue(new Response("{}"));
  stubGlobal("fetch", fetcher);
  const path = "platform/users";
  await GET(
    new Request(
      `http://localhost/api/${path}?search=alice%2Btag%40example.com&status=active&verified=true`,
    ),
    context(path),
  );
  expect(fetcher.mock.calls[0][0].searchParams.get("search")).toBe(
    "alice+tag@example.com",
  );
  fetcher.mockClear();
  const duplicate = await GET(
    new Request(`http://localhost/api/${path}?limit=1&limit=100`),
    context(path),
  );
  expect(duplicate.status).toBe(422);
  expect(fetcher).not.toHaveBeenCalled();
});

it("平台团队精确筛选经过 BFF 且拒绝未知或重复参数", async () => {
  const fetcher = mockFn().mockImplementation(async () => new Response("{}"));
  stubGlobal("fetch", fetcher);
  const path = "platform/teams";
  const response = await GET(
    new Request(
      `http://localhost/api/${path}?id=11111111-1111-4111-8111-111111111111&administrator_id=11111111-1111-4111-8111-111111111111&created_from=2026-01-01T00:00:00Z&created_to=2027-01-01T00:00:00Z`,
    ),
    context(path),
  );
  expect(response.status).toBe(200);
  expect(fetcher.mock.calls[0][0].searchParams.get("created_from")).toBe(
    "2026-01-01T00:00:00Z",
  );
  expect(
    (
      await GET(
        new Request(`http://localhost/api/${path}?id=one&id=two`),
        context(path),
      )
    ).status,
  ).toBe(422);
  expect(
    (
      await GET(
        new Request(`http://localhost/api/${path}?scope_id=private`),
        context(path),
      )
    ).status,
  ).toBe(422);
});

it("任务用量按入口转发授权范围和明细筛选", async () => {
  const fetcher = mockFn().mockImplementation(
    async () => new Response(JSON.stringify({ rows: [] })),
  );
  stubGlobal("fetch", fetcher);
  const team = "11111111-1111-4111-8111-111111111111";
  const path = `teams/${team}/task-usage`;
  expect(
    (
      await GET(
        new Request(
          `http://localhost/api/${path}?kind=image&search=分镜&generation=3&page=1`,
        ),
        context(path),
      )
    ).status,
  ).toBe(200);
  expect(fetcher.mock.calls[0][0].searchParams.get("search")).toBe("分镜");
  expect(
    (
      await GET(
        new Request(`http://localhost/api/${path}?scope=${team}`),
        context(path),
      )
    ).status,
  ).toBe(422);
  const platform = "platform/data-center/task-usage";
  expect(
    (
      await GET(
        new Request(
          `http://localhost/api/${platform}?scope=${team}&kind=video`,
        ),
        context(platform),
      )
    ).status,
  ).toBe(200);
  expect(fetcher.mock.calls[1][0].searchParams.get("scope")).toBe(team);
});

it("统计查询不能携带分页或越范围字段，CSV下载保留授权与附件头", async () => {
  const fetcher = mockFn().mockImplementation(
    async () =>
      new Response("id,name\n1,safe", {
        headers: {
          "Content-Type": "text/csv",
          "Content-Disposition": "attachment; filename=directory-export.csv",
        },
      }),
  );
  stubGlobal("fetch", fetcher);
  const id = "11111111-1111-4111-8111-111111111111";
  const stats = `teams/${id}/member-statistics`;
  expect(
    (
      await GET(
        new Request(
          `http://localhost/api/${stats}?role=member&status=suspended&from=2026-01-01T00:00:00Z`,
        ),
        context(stats),
      )
    ).status,
  ).toBe(200);
  expect(fetcher.mock.calls[0][0].searchParams.get("role")).toBe("member");
  expect(
    (
      await GET(
        new Request(
          `http://localhost/api/${stats}?platform_role=platform_admin`,
        ),
        context(stats),
      )
    ).status,
  ).toBe(422);
  expect(
    (
      await GET(
        new Request(
          "http://localhost/api/platform/user-statistics?cursor=foreign",
        ),
        context("platform/user-statistics"),
      )
    ).status,
  ).toBe(422);
  const path = `platform/user-exports/${id}/download`;
  const response = await GET(
    new Request(`http://localhost/api/${path}`, {
      headers: { Cookie: "session=bound" },
    }),
    context(path),
  );
  expect(response.status).toBe(200);
  expect(response.headers.get("Content-Disposition")).toContain(
    "directory-export.csv",
  );
  expect(response.headers.get("Cache-Control")).toBe("no-store");
  expect(await response.text()).toContain("safe");
});

it("编辑器和目录管理已注册合同均经过同站代理", async () => {
  const { readFile, readdir } = await import("node:fs/promises");
  const handlers = await import("@/app/api/[...path]/route");
  const files = (
    await readdir("../backend/internal/execution/catalog/adapter/http")
  ).map((f) => `execution/catalog/adapter/http/${f}`);
  files.push(
    "creation/prompt/adapter/http/drafts.go",
    "creation/prompt/adapter/http/preferences.go",
    "execution/operation/adapter/http/editor_submission.go",
    "execution/operation/adapter/http/handler.go",
    "creation/workspace/adapter/http/model_defaults.go",
    "creation/workspace/adapter/http/project_budget.go",
  );
  const fetcher = mockFn().mockImplementation(async () => new Response("{}"));
  stubGlobal("fetch", fetcher);
  for (const file of files) {
    const source = await readFile(`../backend/internal/${file}`, "utf8");
    for (const match of source.matchAll(
      /@Router (\/api\/\S+) \[(get|post|patch|put|delete)\]/g,
    )) {
      const path = match[1]
        .slice(5)
        .replace(/\{operation\}/g, "image.generate")
        .replace(/\{[^}]+\}/g, "11111111-1111-4111-8111-111111111111");
      const method = match[2].toUpperCase() as keyof typeof handlers;
      const response = await handlers[method](
        new Request(`http://localhost/api/${path}`, { method }),
        context(path),
      );
      expect(response.status).toBe(200);
    }
  }
});
it.each([
  [
    "projects/11111111-1111-4111-8111-111111111111/prompt-submissions/current",
    "owner_kind=canvas_input&canvas_id=c&node_id=n",
  ],
  [
    "projects/11111111-1111-4111-8111-111111111111/prompt-submissions/current",
    "owner_kind=prompt_draft&draft_id=d",
  ],
  [
    "projects/11111111-1111-4111-8111-111111111111/prompt-drafts",
    "cursor=next%2Bpage",
  ],
  [
    "admin/providers",
    "limit=10&cursor=next%2Bpage&name=OpenAI&adapter_key=openai&status=active",
  ],
  [
    "admin/config-requests/11111111-1111-4111-8111-111111111111",
    "action=provider.create&target_id=zero",
  ],
])("%s 保留合同查询并拒绝重复及未知参数", async (path, query) => {
  const fetcher = mockFn().mockImplementation(async () => new Response("{}"));
  stubGlobal("fetch", fetcher);
  expect(
    (
      await GET(
        new Request(`http://localhost/api/${path}?${query}`),
        context(path),
      )
    ).status,
  ).toBe(200);
  expect(fetcher.mock.calls[0][0].searchParams.toString()).toBe(
    new URLSearchParams(query).toString(),
  );
  fetcher.mockClear();
  for (const invalid of [`${query}&host=other`, `${query}&${query}`]) {
    expect(
      (
        await GET(
          new Request(`http://localhost/api/${path}?${invalid}`),
          context(path),
        )
      ).status,
    ).toBe(422);
  }
  expect(fetcher).not.toHaveBeenCalled();
});

it("草稿写入保留身份、空间、CSRF、冻结正文和幂等标识，错误回执原样返回", async () => {
  const path =
    "projects/11111111-1111-4111-8111-111111111111/prompt-drafts/22222222-2222-4222-8222-222222222222";
  const body = JSON.stringify({
    expected_revision: 3,
    draft: { text: "保留本地输入" },
  });
  const fetcher = mockFn().mockResolvedValue(
    new Response('{"code":"revision_conflict"}', {
      status: 409,
      headers: { "Content-Type": "application/json" },
    }),
  );
  stubGlobal("fetch", fetcher);
  const headers = {
    Cookie: "session=fixture",
    Origin: "http://localhost",
    "X-CSRF-Token": "csrf-fixture",
    "X-Creation-Scope": "scope-fixture",
    "Idempotency-Key": "same-write",
    "Content-Type": "application/json",
  };
  const result = await PUT(
    new Request(`http://localhost/api/${path}`, {
      method: "PUT",
      headers,
      body,
    }),
    context(path),
  );
  expect(result.status).toBe(409);
  expect(await result.json()).toEqual({ code: "revision_conflict" });
  const [url, init] = fetcher.mock.calls[0];
  expect(url.pathname).toBe(`/api/${path}`);
  expect(new TextDecoder().decode(init.body)).toBe(body);
  for (const [name, value] of Object.entries(headers))
    expect(init.headers.get(name)).toBe(value);
  fetcher.mockClear();
  expect(
    (
      await POST(
        new Request(`http://localhost/api/${path}`, { method: "POST" }),
        context(path),
      )
    ).status,
  ).toBe(405);
  expect(
    (
      await PUT(
        new Request(`http://localhost/api/${path}?cursor=forbidden`, {
          method: "PUT",
          body,
        }),
        context(path),
      )
    ).status,
  ).toBe(422);
  expect(fetcher).not.toHaveBeenCalled();
});

it("rejects the retired session upgrade without forwarding", async () => {
  const fetcher = mockFn();
  stubGlobal("fetch", fetcher);
  const result = await POST(
    new Request("http://127.0.0.1:3200/api/session/upgrade", {
      method: "POST",
      headers: { Origin: "http://localhost:3200" },
    }),
    context("session/upgrade"),
  );
  expect(result.status).toBe(404);
  expect(fetcher).not.toHaveBeenCalled();
});

it.each(["refresh"])(
  "session %s preserves protocol status, cookies and Origin",
  async (action) => {
    for (const status of [200, 401, 403, 409, 429, 503]) {
      const cookies = [
        "access=a; HttpOnly; Path=/",
        "refresh=r; HttpOnly; Path=/api/sessions",
        "csrf=c; Path=/",
      ];
      const headers = new Headers({
        "Content-Type": "application/json",
        "Retry-After": "3",
      });
      cookies.forEach((cookie) => headers.append("Set-Cookie", cookie));
      const payload = JSON.stringify({
        code: "session_result",
        meta: { retryable: false },
      });
      const fetcher = mockFn().mockResolvedValue(
        new Response(payload, { status, headers }),
      );
      stubGlobal("fetch", fetcher);
      const path = `session/${action}`;
      const result = await POST(
        new Request(`http://127.0.0.1:3200/api/${path}`, {
          method: "POST",
          headers: {
            Origin: "http://localhost:3200",
            Cookie: "refresh=r",
            "X-CSRF-Token": "c",
            "Idempotency-Key": "request-1",
          },
        }),
        context(path),
      );
      expect(result.status).toBe(status);
      expect(await result.text()).toBe(payload);
      expect(result.headers.getSetCookie()).toEqual(cookies);
      expect(result.headers.get("Cache-Control")).toBe("no-store");
      expect(result.headers.get("Retry-After")).toBe("3");
      const init = fetcher.mock.calls[0][1];
      expect(init.cache).toBe("no-store");
      expect(init.redirect).toBe("manual");
      expect(init.headers.get("Origin")).toBe("http://localhost:3200");
      expect(init.headers.get("Cookie")).toBe("refresh=r");
      expect(init.headers.get("X-CSRF-Token")).toBe("c");
      expect(init.headers.get("Idempotency-Key")).toBe("request-1");
      fetcher.mockClear();
      expect(
        (
          await GET(
            new Request(`http://127.0.0.1:3200/api/${path}`),
            context(path),
          )
        ).status,
      ).toBe(405);
      expect(fetcher).not.toHaveBeenCalled();
    }
  },
);

it.each([200, 401, 403, 404])(
  "recovery draft GET preserves authority headers, status %s and no-store",
  async (status) => {
    const path =
      "projects/11111111-1111-1111-1111-111111111111/prompt-drafts/22222222-2222-2222-2222-222222222222";
    const payload = JSON.stringify({ code: "recovery_permission_result" });
    const fetcher = mockFn().mockResolvedValue(
      new Response(payload, {
        status,
        headers: { "Content-Type": "application/json" },
      }),
    );
    stubGlobal("fetch", fetcher);
    const headers = {
      Cookie: "access=recovery-test; refresh=recovery-test",
      Origin: "http://127.0.0.1:3200",
      "X-CSRF-Token": "recovery-test",
      "X-Creation-Scope": "personal",
    };
    const result = await GET(
      new Request(`http://127.0.0.1:3200/api/${path}`, { headers }),
      context(path),
    );
    expect(result.status).toBe(status);
    expect(await result.text()).toBe(payload);
    expect(result.headers.get("Cache-Control")).toBe("no-store");
    expect(fetcher).toHaveBeenCalledTimes(1);
    const [url, init] = fetcher.mock.calls[0];
    expect(url.pathname).toBe(`/api/${path}`);
    expect(url.search).toBe("");
    expect(init.method).toBe("GET");
    expect(init.cache).toBe("no-store");
    expect(init.redirect).toBe("manual");
    for (const [name, value] of Object.entries(headers))
      expect(init.headers.get(name)).toBe(value);
  },
);

it.each(["POST", "DELETE"])(
  "recovery draft detail rejects %s without forwarding",
  async (method) => {
    const path =
      "projects/11111111-1111-1111-1111-111111111111/prompt-drafts/22222222-2222-2222-2222-222222222222";
    const fetcher = mockFn();
    stubGlobal("fetch", fetcher);
    const handlers = await import("@/app/api/[...path]/route");
    const handler = method === "POST" ? handlers.POST : handlers.DELETE;
    const result = await handler(
      new Request(`http://127.0.0.1:3200/api/${path}`, { method }),
      context(path),
    );
    expect(result.status).toBe(405);
    expect(result.headers.get("Cache-Control")).toBe("no-store");
    expect(fetcher).not.toHaveBeenCalled();
  },
);

it("recovery draft GET rejects unknown query without forwarding", async () => {
  const path =
    "projects/11111111-1111-1111-1111-111111111111/prompt-drafts/22222222-2222-2222-2222-222222222222";
  const fetcher = mockFn();
  stubGlobal("fetch", fetcher);
  const result = await GET(
    new Request(`http://127.0.0.1:3200/api/${path}?cursor=forbidden`),
    context(path),
  );
  expect(result.status).toBe(422);
  expect(result.headers.get("Cache-Control")).toBe("no-store");
  expect(fetcher).not.toHaveBeenCalled();
});

it.each([
  "projects/not-a-uuid/prompt-drafts/22222222-2222-2222-2222-222222222222",
  "projects/11111111-1111-1111-1111-111111111111/prompt-drafts/not-a-uuid",
  "projects/11111111-1111-1111-1111-111111111111/prompt-drafts/22222222-2222-2222-2222-222222222222/extra",
])("recovery draft GET rejects unbounded path %s", async (path) => {
  const fetcher = mockFn();
  stubGlobal("fetch", fetcher);
  const result = await GET(
    new Request(`http://127.0.0.1:3200/api/${path}`),
    context(path),
  );
  expect(result.status).toBe(404);
  expect(result.headers.get("Cache-Control")).toBe("no-store");
  expect(fetcher).not.toHaveBeenCalled();
});

it("项目管理仅开放精确生命周期路由并透传状态筛选", async () => {
  const { DELETE } = await import("@/app/api/[...path]/route");
  const fetcher = mockFn().mockImplementation(
    async () => new Response('{"revision":2}'),
  );
  stubGlobal("fetch", fetcher);
  const base = "projects/00000000-0000-4000-8000-000000000001";
  for (const action of ["archive", "unarchive", "restore"]) {
    const path = `${base}/${action}`;
    expect(
      (
        await POST(
          new Request(`http://localhost/api/${path}`, {
            method: "POST",
            body: '{"expected_revision":1}',
          }),
          context(path),
        )
      ).status,
    ).toBe(200);
    expect(
      (await GET(new Request(`http://localhost/api/${path}`), context(path)))
        .status,
    ).toBe(405);
  }
  expect(
    (
      await DELETE(
        new Request(`http://localhost/api/${base}`, {
          method: "DELETE",
          body: '{"expected_revision":1}',
        }),
        context(base),
      )
    ).status,
  ).toBe(200);
  await GET(
    new Request(
      "http://localhost/api/projects?status=archived&deleted=true&org_id=foreign",
    ),
    context("projects"),
  );
  const url = fetcher.mock.calls.at(-1)![0] as URL;
  expect(url.searchParams.get("status")).toBe("archived");
  expect(url.searchParams.get("deleted")).toBe("true");
  expect(url.searchParams.has("org_id")).toBe(false);
});

it.each([
  ["POST", "admin/ai-trials"],
  ["GET", "admin/ai-trials/11111111-1111-4111-8111-111111111111"],
  ["POST", "admin/ai-trials/11111111-1111-4111-8111-111111111111/turns"],
  ["POST", "admin/ai-trials/11111111-1111-4111-8111-111111111111/cancel"],
  ["POST", "admin/ai-trials/11111111-1111-4111-8111-111111111111/recover"],
  ["GET", "admin/ai-trials/11111111-1111-4111-8111-111111111111/artifacts/1"],
])("开发试验 %s %s 使用受限同站代理", async (method, path) => {
  const fetcher = mockFn().mockResolvedValue(new Response("{}"));
  stubGlobal("fetch", fetcher);
  const handler = method === "GET" ? GET : POST;
  const response = await handler(
    new Request(
      `http://localhost/api/${path}?thread_id=foreign&binary=anything`,
      { method },
    ),
    context(path),
  );
  expect(response.status).toBe(422);
  expect(fetcher).not.toHaveBeenCalled();
  const accepted = await handler(
    new Request(`http://localhost/api/${path}`, { method }),
    context(path),
  );
  expect(accepted.status).toBe(200);
  expect((fetcher.mock.calls[0][0] as URL).search).toBe("");
});

it("回收核验只透传include_expired，不接受浏览器指定范围", async () => {
  const fetcher = mockFn().mockResolvedValue(
    new Response('{"items":[],"next_cursor":null}'),
  );
  stubGlobal("fetch", fetcher);
  const response = await GET(
    new Request(
      "http://localhost/api/projects?deleted=true&include_expired=true&owner_scope_id=foreign",
    ),
    context("projects"),
  );
  expect(response.status).toBe(200);
  const upstream = fetcher.mock.calls[0][0] as URL;
  expect(upstream.searchParams.get("include_expired")).toBe("true");
  expect(upstream.searchParams.has("owner_scope_id")).toBe(false);
});

it("复制接口受限透传原幂等键和回执，拒绝额外查询及非法标识", async () => {
  const id = "00000000-0000-4000-8000-000000000001";
  const fetcher = mockFn().mockImplementation(async () =>
    Response.json({ id }, { status: 202 }),
  );
  stubGlobal("fetch", fetcher);
  const path = `projects/${id}/copies`;
  const body = JSON.stringify({ expected_revision: 7, target_name: "副本" });
  const result = await POST(
    new Request(`http://localhost/api/${path}`, {
      method: "POST",
      body,
      headers: {
        "Idempotency-Key": "original-copy-key",
        "X-Creation-Scope": "personal",
      },
    }),
    context(path),
  );
  expect(result.status).toBe(202);
  expect(fetcher.mock.calls[0][1].headers.get("Idempotency-Key")).toBe(
    "original-copy-key",
  );
  expect(
    await (
      await GET(
        new Request(`http://localhost/api/project-copies/${id}`),
        context(`project-copies/${id}`),
      )
    ).json(),
  ).toEqual({ id });
  fetcher.mockClear();
  expect(
    (
      await GET(
        new Request(`http://localhost/api/${path}?host=evil`),
        context(path),
      )
    ).status,
  ).toBe(422);
  expect(
    (
      await GET(
        new Request("http://localhost/api/project-copies/wrong"),
        context("project-copies/wrong"),
      )
    ).status,
  ).toBe(404);
  expect(fetcher).not.toHaveBeenCalled();
});

it("账户批量回执仅转发合法 UUID 的只读查询", async () => {
  const fetcher = mockFn().mockResolvedValue(
    new Response(JSON.stringify({ action: "disable" })),
  );
  stubGlobal("fetch", fetcher);
  const target = "11111111-1111-4111-8111-111111111111";
  const requestID = "22222222-2222-4222-8222-222222222222";
  const path = `platform/users/${target}/commands/${requestID}`;
  const result = await GET(
    new Request(`http://localhost/api/${path}`),
    context(path),
  );
  expect(result.status).toBe(200);
  expect(fetcher).toHaveBeenCalled();
  const invalid = await GET(
    new Request(
      `http://localhost/api/platform/users/${target}/commands/not-uuid`,
    ),
    context(`platform/users/${target}/commands/not-uuid`),
  );
  expect(invalid.status).toBe(404);
});

it("账号删除仅 POST 透传原始版本、Cookie、CSRF 和幂等键，禁止查询及未知动作", async () => {
  const fetcher = mockFn().mockResolvedValue(
    new Response(null, { status: 204 }),
  );
  stubGlobal("fetch", fetcher);
  const path = "platform/users/11111111-1111-4111-8111-111111111111/delete";
  const response = await POST(
    new Request(`http://localhost/api/${path}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: "gl_session=fixture-only",
        "X-CSRF-Token": "fixture-csrf",
        "Idempotency-Key": "original-key",
      },
      body: '{"expected_revision":"7"}',
    }),
    context(path),
  );
  expect(response.status).toBe(204);
  const [url, init] = fetcher.mock.calls[0];
  expect((url as URL).pathname).toBe(`/api/${path}`);
  expect(init.headers.get("Cookie")).toBe("gl_session=fixture-only");
  expect(init.headers.get("X-CSRF-Token")).toBe("fixture-csrf");
  expect(init.headers.get("Idempotency-Key")).toBe("original-key");
  expect(await new Response(init.body).text()).toBe(
    '{"expected_revision":"7"}',
  );
  expect(response.headers.get("Cache-Control")).toBe("no-store");
  fetcher.mockClear();
  expect(
    (await GET(new Request(`http://localhost/api/${path}`), context(path)))
      .status,
  ).toBe(405);
  expect(
    (
      await POST(
        new Request(`http://localhost/api/${path}?force=true`, {
          method: "POST",
        }),
        context(path),
      )
    ).status,
  ).toBe(422);
  expect(fetcher).not.toHaveBeenCalled();
});

it.each([
  "operations/history/commands",
  "operations/history/publications",
  "canvas-assets/commands",
])("资产命令%s只允许POST且不接受查询注入", async (path) => {
  const fetcher = mockFn().mockResolvedValue(new Response("{}"));
  stubGlobal("fetch", fetcher);
  expect(
    (await GET(new Request(`http://localhost/api/${path}`), context(path)))
      .status,
  ).toBe(405);
  expect(
    (
      await POST(
        new Request(`http://localhost/api/${path}?actor_id=other`, {
          method: "POST",
        }),
        context(path),
      )
    ).status,
  ).toBe(422);
  expect(fetcher).not.toHaveBeenCalled();
  await POST(
    new Request(`http://localhost/api/${path}`, {
      method: "POST",
      headers: { "Idempotency-Key": "frozen-key" },
      body: "{}",
    }),
    context(path),
  );
  expect(fetcher.mock.calls[0][1].headers.get("Idempotency-Key")).toBe(
    "frozen-key",
  );
});
it("作品公开读取有界且原件下载流使用120秒超时", async () => {
  const timeout = jest
    .spyOn(AbortSignal, "timeout")
    .mockImplementation(() => new AbortController().signal);
  const fetcher = mockFn().mockImplementation(
    async () =>
      new Response("file", {
        headers: {
          "Content-Type": "video/mp4",
          "Content-Disposition": 'attachment; filename="result.mp4"',
          "X-Content-Type-Options": "nosniff",
        },
      }),
  );
  stubGlobal("fetch", fetcher);
  const work = "works/00000000-0000-4000-8000-000000000001";
  expect(
    (await GET(new Request(`http://localhost/api/${work}`), context(work)))
      .status,
  ).toBe(200);
  expect(
    (
      await GET(
        new Request(`http://localhost/api/${work}?pid=other`),
        context(work),
      )
    ).status,
  ).toBe(422);
  const path =
    "projects/00000000-0000-4000-8000-000000000001/media/00000000-0000-4000-8000-000000000002/original";
  const response = await GET(
    new Request(`http://localhost/api/${path}`),
    context(path),
  );
  expect(timeout).toHaveBeenCalledWith(120000);
  expect(await response.text()).toBe("file");
  expect(response.headers.get("Content-Disposition")).toBe(
    'attachment; filename="result.mp4"',
  );
  expect(response.headers.get("X-Content-Type-Options")).toBe("nosniff");
  timeout.mockRestore();
});

it("画布项目信息仅允许GET及page，不接受跨owner查询", async () => {
  const fetcher = mockFn().mockResolvedValue(new Response("{}"));
  stubGlobal("fetch", fetcher);
  const path = "canvases/00000000-0000-4000-8000-000000000001/information";
  expect(
    (
      await GET(
        new Request(`http://localhost/api/${path}?page=2`),
        context(path),
      )
    ).status,
  ).toBe(200);
  expect(
    (
      await GET(
        new Request(`http://localhost/api/${path}?owner_id=other`),
        context(path),
      )
    ).status,
  ).toBe(422);
  expect(
    (
      await POST(
        new Request(`http://localhost/api/${path}`, { method: "POST" }),
        context(path),
      )
    ).status,
  ).toBe(405);
});

it("原任务恢复沿专用POST路由保留幂等键，不开放任意信号", async () => {
  const fetcher = mockFn().mockResolvedValue(
    new Response('{"accepted":true}', { status: 202 }),
  );
  stubGlobal("fetch", fetcher);
  const path = "operations/00000000-0000-4000-8000-000000000001/recover";
  const res = await POST(
    new Request(`http://localhost/api/${path}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": "original-recovery",
      },
      body: '{"project_id":"00000000-0000-4000-8000-000000000002"}',
    }),
    context(path),
  );
  expect(res.status).toBe(202);
  expect(fetcher.mock.calls[0][1].headers.get("Idempotency-Key")).toBe(
    "original-recovery",
  );
});

it("代理按连接筛选模型及只读草稿配置验证", async () => {
  const fetcher = mockFn().mockImplementation(async () => new Response("{}"));
  stubGlobal("fetch", fetcher);
  const id = "11111111-1111-4111-8111-111111111111";
  const list = "admin/models";
  const check = `${list}/${id}/configuration-check`;
  expect(
    (
      await GET(
        new Request(
          `http://localhost/api/${list}?provider_id=${id}&name=Seed&capability=image.generate&status=price_pending`,
        ),
        context(list),
      )
    ).status,
  ).toBe(200);
  expect(
    (fetcher.mock.calls[0]?.[0] as URL).searchParams.get("provider_id"),
  ).toBe(id);
  const filters = (fetcher.mock.calls[0]?.[0] as URL).searchParams;
  expect(Object.fromEntries(filters)).toEqual({
    provider_id: id,
    name: "Seed",
    capability: "image.generate",
    status: "price_pending",
  });
  expect(
    (await GET(new Request(`http://localhost/api/${check}`), context(check)))
      .status,
  ).toBe(200);
  expect(
    (
      await POST(
        new Request(`http://localhost/api/${check}`, { method: "POST" }),
        context(check),
      )
    ).status,
  ).toBe(405);
  expect(fetcher).toHaveBeenCalledTimes(2);
});

it("主体类型筛选透传给拥有方，拒绝重复参数", async () => {
  const fetcher = mockFn().mockResolvedValue(new Response("{}"));
  stubGlobal("fetch", fetcher);
  const response = await GET(
    new Request(
      "http://localhost/api/subjects?type=product&page=2&page_size=20",
    ),
    context("subjects"),
  );
  expect(response.status).toBe(200);
  expect((fetcher.mock.calls[0][0] as URL).searchParams.get("type")).toBe(
    "product",
  );
  fetcher.mockClear();
  expect(
    (
      await GET(
        new Request("http://localhost/api/subjects?type=product&type=style"),
        context("subjects"),
      )
    ).status,
  ).toBe(422);
  expect(fetcher).not.toHaveBeenCalled();
});

it.each(["subjects", "media/library"])(
  "%s 透传服务端游标并拒绝重复分页参数",
  async (path) => {
    const fetcher = mockFn().mockResolvedValue(new Response("{}"));
    stubGlobal("fetch", fetcher);
    const result = await GET(
      new Request(`http://localhost/api/${path}?limit=20&cursor=next`),
      context(path),
    );
    expect(result.status).toBe(200);
    const params = (fetcher.mock.calls[0][0] as URL).searchParams;
    expect(params.get("cursor")).toBe("next");
    expect(params.get("limit")).toBe("20");
    expect(params.has("page")).toBe(false);
    const repeated = await GET(
      new Request(`http://localhost/api/${path}?cursor=next&cursor=other`),
      context(path),
    );
    expect(repeated.status).toBe(422);
    expect(fetcher).toHaveBeenCalledTimes(1);
  },
);
