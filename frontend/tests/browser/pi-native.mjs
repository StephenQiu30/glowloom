import assert from "node:assert/strict";
import path from "node:path";
import { createServer } from "vite";
import { chromium } from "playwright";

const [
  ,
  ,
  origin,
  pid,
  actor,
  scope,
  modelVersion,
  storyboard,
  modelKey = "boundary-fixture",
] = process.argv;
Object.assign(process.env, {
  PI_BROWSER_ORIGIN: origin,
  PI_BROWSER_PROJECT: pid,
  PI_BROWSER_ACTOR: actor,
  PI_BROWSER_SCOPE: scope,
});
const vite = await createServer({
  configFile: "tests/browser/pi-native.vite.config.ts",
  logLevel: "error",
});
let browser;
try {
  await vite.listen();
  await vite.transformRequest("/tests/browser/pi-native.tsx");
  await vite.waitForRequestsIdle();
  browser = await chromium.launch({
    headless: true,
    channel: process.env.PI_BROWSER_CHANNEL,
  });
  const context = await browser.newContext({
    viewport: { width: 1366, height: 880 },
    locale: "zh-CN",
  });
  const url = process.env.PI_BROWSER_URL;
  assert.equal(new URL(vite.resolvedUrls.local[0]).origin, url);
  await context.addCookies([
    {
      url,
      name: "glowloom_access",
      value: process.env.PI_QA_ACCESS,
      httpOnly: true,
    },
    { url, name: "glowloom_csrf", value: process.env.PI_QA_CSRF },
    { url, name: "pi_qa_session", value: process.env.PI_QA_SESSION },
  ]);
  const page = await context.newPage();
  page.setDefaultTimeout(12000);
  page.setDefaultNavigationTimeout(45000);
  const errors = [];
  page.on("pageerror", (e) => {
    errors.push(e.message);
    console.error(e.stack?.slice(0, 700));
  });
  page.on("console", (msg) => {
    if (msg.type() === "error")
      console.error(msg.text().slice(0, 300), msg.location().url.slice(0, 160));
  });
  const routes = [];
  page.on("response", (res) => {
    const route = new URL(res.url()).pathname;
    if (!res.ok()) console.error("Response", route, res.status());
    if (route.startsWith("/api/")) {
      routes.push({
        route,
        status: res.status(),
        method: res.request().method(),
      });
      if (!res.ok())
        void res
          .text()
          .then((text) =>
            console.error(route, res.status(), text.slice(0, 240)),
          )
          .catch(() => {});
    }
  });
  // The display catalogue and empty recent list are local. No interception of
  // workspace resolution, skills, private canvas creation or conversation I/O.
  await page.context().route(
    (url) => url.pathname === "/api/projects",
    (route) => route.fulfill({ json: { items: [], next_cursor: null } }),
  );
  await page.context().route(
    (url) => url.pathname === "/api/models",
    (route) =>
      route.fulfill({
        json: {
          items: [
            {
              id: "planner",
              key: modelKey,
              display_name: "本地隔离模型",
              capability: "text.generate",
              available: true,
              mode_availability: [{ mode: "text_to_text", available: true }],
              status: "active",
              provider_status: "active",
              credential_present: true,
              input_roles: ["prompt"],
              current_version: {
                id: modelVersion,
                limits: { roles: {} },
              },
              current_price: { id: "price" },
            },
          ],
        },
      }),
  );
  await page.addInitScript(() => {
    window.piProgress = [];
    new MutationObserver(() => {
      const value = document.body?.innerText?.match(
        /正在(?:核对画布|同步画布|更新画布|执行工具|核对工具结果|交给专家处理)/,
      )?.[0];
      if (value && window.piProgress.at(-1) !== value)
        window.piProgress.push(value);
    }).observe(document, {
      subtree: true,
      characterData: true,
      childList: true,
    });
  });
  const capture = async (name) => {
    if (!process.env.PI_SCREENSHOTS) return;
    const node = page.getByRole("region", { name: "AI 对话" });
    const options = {
      path: path.join(process.env.PI_SCREENSHOTS, name + ".png"),
      animations: "disabled",
    };
    if (!storyboard && name !== "pi-canvas" && (await node.count()))
      await node.screenshot(options);
    else await page.screenshot(options);
  };
  const connectedCanvas = (target) =>
    target.locator(
      '[data-canvas-writable="true"][data-canvas-connection="connected"]',
    );
  const button = (name) => page.getByRole("button", { name, exact: true });
  const enter = async (text) => {
    const input = page.getByRole("textbox", { name: "对话创作输入" });
    await input.fill(text);
    await button("发送").click();
  };
  const visible = (text) =>
    page
      .getByText(text, { exact: false })
      .first()
      .waitFor({ state: "visible" });
  const barrier = async (step) => {
    const response = await page.request.get(
      vite.resolvedUrls.local[0] + "api/test/barrier/" + step,
      { timeout: 18000, headers: { "X-Creation-Scope": scope } },
    );
    assert.equal(response.status(), 204, step);
  };
  const waitForReceipt = (target = page) =>
    target.waitForResponse(
      (res) => res.url().endsWith("/inputs") && res.status() === 202,
    );
  async function exercise() {
    // Wait for the actual entry control while Vite transforms the canvas graph.
    await page.goto(vite.resolvedUrls.local[0], { waitUntil: "commit" });
    await page
      .getByRole("radio", { name: "生成", exact: true })
      .waitFor({ timeout: 90000 });
    await page.getByRole("radio", { name: "画布", exact: true }).click();
    await page
      .getByRole("textbox", { name: "对话创作输入" })
      .waitFor({ timeout: 20000 });
    if (storyboard) {
      const { verifyStoryboard } = await import("./storyboard.mjs");
      await verifyStoryboard({
        page,
        storyboard,
        releaseDuringPan:
          storyboard === "slash" && modelKey === "boundary-chat-only"
            ? () => barrier("pan")
            : undefined,
        connectedCanvas,
        button,
        enter,
        capture,
      });
      // A live canvas must also be reachable from this user's sidebar.
      const location = new URL(page.url()).searchParams;
      const history = await page.request.get(url + "/api/agent/history", {
        headers: { "X-Creation-Scope": scope },
      });
      assert.equal(history.status(), 200);
      const list = await history.json();
      assert.equal(list.actor_id, actor);
      assert.equal(list.scope_id, scope);
      const session = list.items.find(
        (row) => row.id === location.get("agent_session"),
      );
      assert.ok(session?.title.trim());
      assert.equal(session.project_id, pid);
      assert.equal(session.canvas_id, location.get("canvas_id"));
      assert.deepEqual(errors, []);
      assert.equal(
        routes.filter((r) => r.method === "POST" && r.route.endsWith("/runs"))
          .length,
        storyboard === "slash" ? 3 : 2,
      );
      assert.deepEqual(
        routes.filter((r) => r.status >= 400),
        [],
      );
      return;
    }
    await capture("pi-home");
    await button("使用技能快捷入口").click();
    const skill = page.getByText("画布可视化编排", { exact: true });
    await skill.click();
    assert.equal(await page.getByText(/文字恢复暂不可用/).count(), 0);
    await enter("为灯塔写四镜分镜，写入新画布。");
    // A matching navigation is followed by a stronger app-level check:
    // the canvas must be connected and writable, including after a cold load.
    await page.waitForURL(/\/canvas\?.*agent_session=/, {
      waitUntil: "commit",
    });
    assert.equal(new URL(page.url()).searchParams.get("agent_scope"), scope);
    await connectedCanvas(page).waitFor();
    await page.getByRole("radio", { name: "追问", exact: true }).click();
    const follow = page.getByRole("textbox", { name: "追问内容" });
    await follow.fill("最后补一句旁白。");
    // Drop one real 202 response AFTER the command has been committed. The
    // authenticated queued event must resolve the uncertainty without resending.
    const receipt = Promise.withResolvers();
    await page.route(
      "**/inputs",
      async (route) => {
        receipt.resolve(await route.fetch());
        await route.abort("connectionfailed");
      },
      { times: 1 },
    );
    await button("排队追问").click();
    await visible("追问 · 已排队");
    await page.waitForFunction(
      () =>
        document.querySelector('[aria-label="追问内容"]')?.value === "" &&
        !document.body.innerText.includes("未收到回执"),
    );
    assert.equal((await receipt.promise).status(), 202);
    const observer = await page.context().newPage();
    observer.setDefaultTimeout(10000);
    observer.on("pageerror", (e) => errors.push(e.message));
    await observer.goto(page.url(), {
      waitUntil: "domcontentloaded",
      timeout: 30000,
    });
    await observer.getByText("追问 · 已排队").first().waitFor();
    const withdrawn = "撤回这句海风。";
    await follow.fill(withdrawn);
    await Promise.all([waitForReceipt(), button("排队追问").click()]);
    const queuedEntry = (tab) =>
      tab.getByRole("listitem").filter({ hasText: withdrawn });
    await queuedEntry(observer).waitFor();
    const passive = observer.getByRole("textbox", { name: "调整内容" });
    await passive.fill("保留旁观窗口的草稿");
    await follow.fill("本窗口未发的补充");
    await Promise.all([
      page.waitForResponse(
        (res) => res.url().endsWith("/inputs/withdraw") && res.status() === 200,
      ),
      queuedEntry(page).getByRole("button", { name: "撤回到草稿" }).click(),
    ]);
    await queuedEntry(observer).waitFor({ state: "detached" });
    await button("合并到草稿").waitFor();
    await capture("pi-withdraw");
    assert.equal(await follow.inputValue(), "本窗口未发的补充");
    await button("合并到草稿").click();
    assert.equal(await follow.inputValue(), "本窗口未发的补充\n" + withdrawn);
    assert.equal(await passive.inputValue(), "保留旁观窗口的草稿");
    await follow.fill("");
    await page.getByRole("radio", { name: "调整本轮", exact: true }).click();
    const steer = page.getByRole("textbox", { name: "调整内容" });
    await steer.fill("只写两镜夜景。");
    await capture("pi-queue");
    await Promise.all([waitForReceipt(), steer.press("Enter")]);
    await barrier("commit");
    await visible("正在同步画布");
    assert.equal(await page.getByText("任务结果待确认").count(), 0);
    await capture("pi-tool");
    const extra = observer.getByRole("textbox", { name: "调整内容" });
    await extra.fill("保留这两张卡，先说明完成了哪两镜。");
    await Promise.all([waitForReceipt(observer), extra.press("Enter")]);
    // The provider has not sent the rest of this same answer, its finish
    // marker or usage. Waiting until the next model call would be too late.
    const partial = page
      .locator('article[aria-busy="true"]')
      .filter({ hasText: "已完成远景" });
    await partial.waitFor();
    assert.doesNotMatch(await partial.innerText(), /和近景/);
    await capture("pi-partial");
    await barrier("first");
    // No final snapshot or more provider text is available until the browser
    // confirms both the live view and replay through a new SSE subscription.
    const preview = (tab) =>
      tab
        .locator('article[aria-busy="true"]')
        .filter({ hasText: "已完成远景和近景。" });
    await preview(page).waitFor();
    await observer.reload({ waitUntil: "domcontentloaded" });
    await preview(observer).waitFor();
    for (const tab of [page, observer]) {
      assert.equal(await preview(tab).count(), 1);
      await tab.getByText("追问 · 正在采用").waitFor();
      assert.equal(await tab.getByText("追问 · 已排队").count(), 0);
      assert.equal(
        await tab.getByRole("button", { name: "撤回到草稿" }).count(),
        0,
      );
      assert.equal(await tab.getByText("追问 · 已纳入").count(), 0);
      assert.equal(await tab.getByText(/最后一束光/).count(), 0);
    }
    await capture("pi-live");
    await barrier("preview");
    await visible("最后一束光");
    await observer.getByText("最后一束光", { exact: false }).first().waitFor();
    await observer
      .getByText("灯塔划过夜色，海面泛起微光。", { exact: true })
      .first()
      .waitFor();
    await visible("灯塔划过夜色，海面泛起微光。");
    // The second tab can paint its read-only snapshot before Yjs grants
    // writes. Target the connected text card at its current zoom level.
    await observer.bringToFront();
    const card = connectedCanvas(observer)
      .locator("[data-node-type][data-node-id]")
      .filter({ hasText: "灯塔划过夜色" });
    await card.dblclick();
    const edit = observer.getByRole("textbox", { name: "文本节点内容" });
    await edit.waitFor();
    assert.ok(await edit.evaluate((el) => el === document.activeElement));
    await edit.press("End");
    await observer.keyboard.insertText("手动保留的潮声。");
    await observer.mouse.click(220, 130);
    await observer
      .locator('[data-canvas-dirty="false"][data-canvas-writable="true"]')
      .waitFor();
    await visible("手动保留的潮声");
    await observer.close();
    await visible("调整本轮 · 已纳入");
    assert.equal(await page.getByText("调整本轮 · 已纳入").count(), 2);
    await visible("追问 · 已纳入");
    const progress = await page.evaluate(() => window.piProgress);
    console.log("Tool activity", progress);
    // Canvas skills are Tiptap decorations, so the paragraph can still be
    // empty. Never draw the prompt shortcuts on top of a selected skill.
    const prompt = page.locator('[data-slot="conversation-prompt"]').filter({
      has: page.locator(".canvas-inline-skills"),
    });
    await prompt.getByText("画布可视化编排", { exact: true }).waitFor();
    assert.equal(
      await prompt.locator(".prompt-inline-hint").isVisible(),
      false,
    );
    await capture("pi-applied");
    await page.reload();
    await visible("最后一束光");
    await visible("手动保留的潮声");
    const body = await page.locator("body").innerText();
    assert.ok(
      body.includes("调整本轮 · 已纳入") &&
        body.indexOf("调整本轮") < body.indexOf("追问") &&
        body.indexOf("追问") < body.indexOf("最后一束光"),
    );
    assert.equal(body.split("最后一束光").length, 2);
    assert.ok(body.includes("手动保留的潮声"));
    await enter("续写第二镜，在原节点上增加一句，不要新建节点。");
    await visible(/已在画布更新原稿|第二镜已续写/);
    await page.reload();
    await visible(/已在画布更新原稿|第二镜已续写/);
    await capture("pi-history");
    await visible("他点亮了回家的灯");
    await visible("手动保留的潮声");
    assert.equal(
      await page.locator("[data-node-type][data-node-id]").count(),
      2,
    );
    // Reframe a historical receipt in the actual work area, excluding the
    // conversation panel. Node text can be present behind the panel.
    await button("在画布中查看").click();
    await page.waitForFunction(() => {
      const bounds = document
        .querySelector(".canvas-editor-host")
        ?.getBoundingClientRect();
      const cards = document.querySelectorAll("[data-node-type][data-node-id]");
      const panel = document
        .querySelector("#canvas-conversation-panel")
        ?.getBoundingClientRect();
      return (
        bounds &&
        panel &&
        bounds.right <= panel.left &&
        cards.length === 2 &&
        [...cards].every((card) => {
          const rect = card.getBoundingClientRect();
          return (
            rect.width > 0 &&
            rect.left >= bounds.left &&
            rect.right <= bounds.right &&
            rect.top >= bounds.top &&
            rect.bottom <= bounds.bottom
          );
        })
      );
    });
    await capture("pi-canvas");
    await enter("停止验收，请先等一下。");
    await page.getByRole("textbox", { name: "调整内容" }).waitFor();
    const fragment = page.getByText("海面刚泛起一线光", { exact: true });
    await fragment.waitFor();
    await page.getByRole("radio", { name: "追问", exact: true }).click();
    await follow.fill("这条不能自动执行");
    await Promise.all([waitForReceipt(), button("排队追问").click()]);
    await visible("追问 · 已排队");
    await button("停止").click();
    await visible("已停止");
    // This acknowledgement is sent by the upstream HTTP cancellation, not
    // by the browser's own stop command or the end of the public SSE stream.
    await barrier("stop");
    await fragment.waitFor();
    assert.equal(await page.locator('article[aria-busy="true"]').count(), 0);
    await capture("pi-interrupted");
    await page.reload();
    await visible("已停止");
    assert.equal(await fragment.count(), 0);
    assert.equal(await page.getByText(/迟到的回复不应出现/).count(), 0);
    await visible("未确认纳入");
    await button("放入草稿").click();
    await page.waitForFunction(() =>
      document
        .querySelector('[aria-label="对话创作输入"]')
        ?.textContent.includes("这条不能自动执行"),
    );
    await capture("pi-cancelled");
    const writes = routes.filter((r) => r.method === "POST");
    assert.equal(writes.filter((r) => r.route.endsWith("/runs")).length, 3);
    assert.equal(writes.filter((r) => r.route.endsWith("/inputs")).length, 3);
    assert.equal(
      writes.filter((r) => r.route.endsWith("/inputs/withdraw")).length,
      1,
    );
    assert.equal(await page.getByText(withdrawn).count(), 0);
    assert.ok(
      routes.some((r) => r.route.endsWith("/events") && r.status === 200),
    );
    assert.ok(progress.includes("正在同步画布"));
    assert.deepEqual(
      routes.filter((r) => r.status >= 400),
      [],
    );
    assert.deepEqual(errors, []);
    console.log(
      "Verified private canvas creation, Pi steer, follow-up, tools, restored transcript, continuation, and stop.",
    );
  }
  try {
    await exercise();
  } catch (error) {
    await capture("pi-failure").catch(() => {});
    console.error(
      "Visible page",
      (await page.locator("body").innerText()).slice(-1100),
    );
    console.error(
      "API",
      routes
        .slice(-15)
        .map((r) => [r.method, r.route.split("/").at(-1), r.status]),
    );
    throw error;
  }
} finally {
  await browser?.close();
  await vite.close();
}
