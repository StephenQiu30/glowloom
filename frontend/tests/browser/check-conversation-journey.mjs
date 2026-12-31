// From frontend, run node tests/browser/check-conversation-journey.mjs.
// Every API response, including the event stream, comes from the local fixture.
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import path from "node:path";
import { chromium } from "playwright";
import { createServer } from "vite";

const cacheDir = await mkdtemp(path.resolve("node_modules/.conversation-qa-"));
let server;
let browser;
try {
  server = await createServer({
    configFile: "tests/browser/conversations.vite.config.ts",
    cacheDir,
    server: { host: "127.0.0.1", port: 0, strictPort: true },
    logLevel: "error",
  });
  await server.listen();
  // Compile the cold fixture before starting the browser navigation clock.
  await server.transformRequest("/tests/browser/conversations.tsx");
  await server.waitForRequestsIdle();
  const { origin } = new URL(server.resolvedUrls.local[0]);
  const fixture = origin + "/tests/browser/conversations.html";
  browser = await chromium.launch({ channel: process.env.PI_BROWSER_CHANNEL });
  const page = await browser.newPage({
    viewport: { width: 1080, height: 844 },
    locale: "zh-CN",
    reducedMotion: "reduce",
    serviceWorkers: "block",
  });
  const errors = [];
  page.on("response", (response) => {
    if (response.status() >= 400)
      errors.push([response.status(), new URL(response.url()).pathname]);
  });
  page.on("pageerror", (error) => errors.push(error.message));
  await page.route("**/*", (route) => {
    const url = new URL(route.request().url());
    if (url.origin === origin || ["data:", "blob:"].includes(url.protocol))
      return route.continue();
    errors.push("Unexpected request to " + url.origin);
    return route.abort();
  });
  const button = (name) => page.getByRole("button", { name, exact: true });
  const field = (name) => page.getByRole("textbox", { name, exact: true });
  const label = (text) => page.getByText(text, { exact: true });
  // The field can already be visible while a quote resolves and Tiptap
  // schedules the focus change for the next frame.
  const expectFocus = (element) =>
    element.and(page.locator(":focus")).waitFor({ timeout: 3000 });
  const openStream = () =>
    page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname.endsWith("/events") &&
        response.status() === 200,
    );
  const send = async (text) => {
    await field("对话创作输入").fill(text);
    await button("预计消耗 2 积分").waitFor();
    // Hold the receipt. The author must see the message even on a slow
    // connection, without having to wait for a run or a model event.
    let release;
    const held = new Promise((resolve) => {
      release = resolve;
    });
    await page.route(
      "**/runs",
      async (route) => {
        await held;
        await route.fallback();
      },
      { times: 1 },
    );
    const echoed = page
      .locator('[aria-label="用户消息"]')
      .filter({ hasText: text });
    const stream = openStream();
    try {
      await button("发送").click();
      await echoed.waitFor();
      await label("正在发送").waitFor();
      assert.equal(await echoed.count(), 1);
      assert.equal(await button("停止").count(), 0);
    } finally {
      release();
    }
    await stream;
    assert.equal(await echoed.count(), 1);
  };
  const assertFits = async () => {
    assert.ok(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      ),
    );
    const stop = button("停止");
    const rect = await stop.boundingBox();
    assert.ok(
      rect &&
        rect.x >= 0 &&
        rect.x + rect.width <= page.viewportSize().width &&
        rect.y + rect.height <= page.viewportSize().height,
    );
  };
  await page.goto(fixture + "?journey&theme=dark");
  await send("给一款琥珀色香水设计五秒的日落海边广告，用两个镜头。");
  await button("思考").click();
  await label("思考中").waitFor();
  const estimate = button("本次预计输入 不足 1%");
  await estimate.focus();
  await page.keyboard.press("Enter");
  const meter = page.getByRole("meter", { name: "上下文输入预算" });
  assert.equal(await meter.getAttribute("aria-valuenow"), "4211");
  await page.keyboard.press("Escape");
  await expectFocus(estimate);
  assert.equal(await label("思考中").count(), 1);
  await button("工具").click();
  await button("正在处理 2 项任务").click();
  await label("查看参考素材").waitFor();
  await label("查询可用模型").waitFor();
  assert.equal(await label("思考中").count(), 0);
  await button("计划").click();
  await button("确认继续").waitFor();
  assert.equal(await field("调整内容").count(), 0);
  assert.equal(await button("执行过程").getAttribute("aria-expanded"), "true");
  await button("确认继续").click();
  await field("调整内容").waitFor();
  for (const width of [320, 375, 481, 768]) {
    await page.setViewportSize({ width, height: 790 });
    await assertFits();
    await estimate.click();
    const popup = page.getByRole("dialog", { name: "上下文用量" });
    await popup.waitFor();
    const rect = await popup.boundingBox();
    assert.ok(
      rect && rect.x >= 0 && rect.x + rect.width <= width && rect.y >= 0,
      "Usage details fit at " + width,
    );
    await page.keyboard.press("Escape");
    await popup.waitFor({ state: "hidden" });
  }
  // A committed queue event must release the editor even when the
  // HTTP response is stalled. Deliver it only after the next edit.
  const adjustment = field("调整内容");
  const heldInput = Promise.withResolvers();
  await page.route(
    "**/inputs",
    async (route) => {
      const response = await route.fetch();
      await heldInput.promise;
      await route.fulfill({ response });
    },
    { times: 1 },
  );
  await adjustment.fill("先听到海浪声，瓶身留到第二镜再出现。");
  const posted = page.waitForResponse("**/inputs");
  try {
    await button("发送调整").click();
    await label("调整本轮 · 已排队").waitFor();
    await page.waitForFunction(
      () => {
        const field = document.querySelector('textarea[aria-label="调整内容"]');
        return field?.value === "" && !field.readOnly;
      },
      undefined,
      { timeout: 3500 },
    );
    await adjustment.fill("保留下一条草稿");
  } finally {
    heldInput.resolve();
  }
  await (await posted).finished();
  assert.equal(await adjustment.inputValue(), "保留下一条草稿");
  await adjustment.fill("");
  const pending = button("等待处理 · 1");
  await pending.focus();
  await page.keyboard.press("Enter");
  await label("调整本轮 · 已排队").waitFor({ state: "hidden" });
  await expectFocus(pending);
  await page.keyboard.press("Space");
  await label("调整本轮 · 已排队").waitFor();
  await button("输出").click();
  await label("调整本轮 · 已纳入").waitFor();
  await label("让观众先听见潮声，再看见香水。").waitFor();
  const writing = page.locator('article[aria-busy="true"]');
  await writing.waitFor();
  assert.doesNotMatch(await writing.innerText(), /琥珀色|夕阳/);
  await button("输出").click();
  await writing
    .getByText(/一缕琥珀色的光/)
    .first()
    .waitFor();
  assert.doesNotMatch(await writing.innerText(), /逆光的瓶身/);
  await button("输出").click();
  await writing
    .getByText(/逆光的瓶身/)
    .first()
    .waitFor();
  assert.doesNotMatch(await writing.innerText(), /夕阳刚好落在瓶盖边缘/);
  assert.equal(await button("引用").count(), 0);
  assert.equal(await button("等待处理 · 1").count(), 0);
  await assertFits();
  console.log(
    "Verified three distinct in-flight sections before releasing the committed reply.",
  );
  await button("完成").click();
  await writing.waitFor({ state: "detached" });
  await page.getByText(/夕阳刚好落在瓶盖边缘/).waitFor();
  const measured = button("上次回答输入 不足 1%");
  const expectFinalBudget = async () => {
    const popup = page.getByRole("dialog", { name: "上下文用量" });
    await popup.getByText("已用 不足 1%", { exact: true }).waitFor();
    await popup.getByText("3.9k / 1M Token", { exact: true }).waitFor();
    assert.equal(await meter.getAttribute("aria-valuenow"), "3939");
    assert.equal(await meter.getAttribute("aria-valuemax"), "1038336");
    assert.equal(await estimate.count(), 0);
  };
  await measured.hover();
  await meter.waitFor();
  await measured.click();
  await expectFinalBudget();
  await page.keyboard.press("Escape");
  await expectFocus(measured);
  console.log(
    "Verified the streamed estimate, final input, desktop keyboard and narrow-screen details.",
  );
  assert.equal(await label("让观众先听见潮声，再看见香水。").count(), 1);
  const board = page.getByRole("region", { name: "分镜表" });
  await board.getByText("5 秒", { exact: true }).waitFor();
  assert.equal(await board.getByRole("listitem").count(), 2);
  const secondShot = button("查看分镜 02");
  await secondShot.click();
  const detail = page.getByRole("dialog");
  await detail.getByText(/夕阳刚好落在瓶盖边缘/).waitFor();
  await expectFocus(detail.getByRole("tab", { name: "02" }));
  await page.keyboard.press("ArrowLeft");
  await detail.getByText(/一缕琥珀色的光/).waitFor();
  await page.keyboard.press("Escape");
  await detail.waitFor({ state: "hidden" });
  await expectFocus(secondShot);
  await button("引用").click();
  await button("移除引用").waitFor();
  await label("分镜 · 2 镜").waitFor();
  await expectFocus(field("对话创作输入"));
  await button("移除引用").click();
  await secondShot.click();
  await button("追问这一镜").click();
  await detail.waitFor({ state: "hidden" });
  await page
    .getByText(/第 02 镜 · 2–5 秒 · 第 1 轮 · 版本 [a-f0-9]{8}/)
    .waitFor();
  await expectFocus(field("对话创作输入"));
  assert.equal(
    (await field("对话创作输入").innerText()).trim(),
    "关于分镜 02，",
  );
  assert.equal(await page.getByLabel("用户消息", { exact: true }).count(), 1);
  console.log(
    "Verified thinking, tools, review, small screens, steering, streamed reply, quote and shot follow-up.",
  );

  // Both turns fit on a desktop. Starting the second reply must not push
  // the first one above the viewport by adding empty space below the reply.
  await page.setViewportSize({ width: 1280, height: 1200 });
  await send("换一个拍摄角度。");
  const thread = page.getByLabel("对话消息", { exact: true });
  await thread.evaluate(
    () =>
      new Promise((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(resolve)),
      ),
  );
  assert.ok(
    await thread.evaluate(
      (el) => el.scrollTop <= 1 && el.scrollHeight <= el.clientHeight + 1,
    ),
    "Short turns should stay together when there is room",
  );
  await page.setViewportSize({ width: 768, height: 790 });
  await button("澄清").click();
  await button("查看请求").click();
  const answer = field("补充信息");
  await expectFocus(answer);
  await answer.fill("固定机位");
  await answer.press("Control+Enter");
  await field("调整内容").waitFor();
  await button("工具").click();
  await button("正在处理 2 项任务").waitFor();
  await button("工具失败").click();
  await measured.click();
  await expectFinalBudget();
  await page.keyboard.press("Escape");
  await button("回复完成 · 1 次工具调用失败").click();
  await page.getByText(/查询可用模型 · 1 次未完成/).waitFor();
  console.log(
    "Verified clarification focus, keyboard submit and partial failure.",
  );

  const oldDraft = "只调整第二镜的光线。";
  const composer = field("对话创作输入");
  await composer.fill(oldDraft);
  const initialRuns = await page
    .getByLabel("用户消息", { exact: true })
    .count();
  await board.first().getByRole("button", { name: "查看分镜 02" }).click();
  await button("追问这一镜").click();
  await detail.waitFor({ state: "hidden" });
  await expectFocus(composer);
  await page
    .getByText(/第 02 镜 · 2–5 秒 · 第 1 轮 · 版本 [a-f0-9]{8}/)
    .waitFor();
  assert.equal((await composer.innerText()).trim(), oldDraft);
  assert.equal(
    await page.getByLabel("用户消息", { exact: true }).count(),
    initialRuns,
  );
  if (process.env.PI_SCREENSHOTS)
    await page.screenshot({
      path: path.join(process.env.PI_SCREENSHOTS, "historical-shot.png"),
    });
  const shotRequest = page.waitForRequest(
    (req) =>
      req.method() === "POST" && new URL(req.url()).pathname.endsWith("/runs"),
  );
  await send(oldDraft);
  const body = (await shotRequest).postDataJSON();
  assert.equal(body.quoted_from.shot.board, 1);
  assert.equal(body.quoted_from.shot.position, 2);
  assert.match(body.quoted_from.shot.version, /^[a-f0-9]{64}$/);
  assert.equal(body.input.document.content[0].content[0].text, oldDraft);
  console.log(
    "Verified historical shot selection, source version, retained draft and explicit send.",
  );
  await button("失败").click();
  const retry = button("重新生成").last();
  await label("回复失败").last().waitFor();
  await button("本次用量未知").click();
  await page.getByText(/上次成功回答已用 不足 1%/).waitFor();
  await page.keyboard.press("Escape");
  await Promise.all([openStream(), retry.click()]);
  await button("思考").click();
  await label("思考中").waitFor();
  await button("完成").click();
  await field("对话创作输入").waitFor();
  assert.equal(await label("思考中").count(), 0);
  assert.equal(await page.getByText(/夕阳刚好落在瓶盖边缘/).count(), 3);
  console.log("Verified retry starts a fresh run.");
  await page.goto(fixture + "?journey&history&theme=dark");
  await measured.click();
  await expectFinalBudget();
  await page.keyboard.press("Escape");
  console.log(
    "Verified that a fresh history load retains the final input and its budget.",
  );

  await send("开始写这一镜，我会中途打断。");
  await button("输出").click();
  await writing.waitFor();
  const opening = "让观众先听见潮声，再看见香水。";
  await writing.getByText(opening).waitFor();
  const copiesBeforeStop = await label(opening).count();
  await page.getByRole("radio", { name: "追问", exact: true }).click();
  const follow = field("追问内容");
  await follow.fill("这一条已入队但还没执行");
  await follow.press("Enter");
  await label("追问 · 已排队").waitFor();
  await follow.fill("这一条还没发送");
  await follow.press("Escape");
  await label("已停止").last().waitFor({ timeout: 10000 });
  await label("追问 · 未确认纳入").waitFor();
  await label("这一条还没发送").waitFor();
  assert.equal(await label(opening).count(), copiesBeforeStop);
  assert.equal(await writing.count(), 0);
  assert.equal(await page.getByText(/停止后迟到的文字/).count(), 0);
  const restore = button("放入草稿");
  assert.equal(await restore.count(), 2);
  await restore.last().click();
  await expectFocus(field("对话创作输入"));
  assert.match(await field("对话创作输入").innerText(), /这一条还没发送/);
  assert.doesNotMatch(await field("对话创作输入").innerText(), /这一条已入队/);
  console.log(
    "Verified Escape while writing, frozen partial reply and independent draft recovery.",
  );

  await page.setViewportSize({ width: 1068, height: 820 });
  await page.goto(fixture + "?mixed");
  await label("已委派专家").waitFor();
  assert.equal(await button("已委派专家").count(), 0);
  const comparison = page.getByRole("table").filter({ hasText: "英文旁白" });
  await comparison.getByRole("columnheader", { name: "英文旁白" }).waitFor();
  assert.equal(await comparison.getByRole("cell").count(), 8);
  assert.equal(
    await comparison
      .locator("strong")
      .getByText("“晚风”", { exact: true })
      .count(),
    1,
  );
  assert.equal(await board.count(), 2);
  assert.equal(await button("车票").count(), 0);
  assert.match(await page.locator("pre code").innerText(), /studio-ui/);
  const info = page.getByRole("link", { name: "拍摄说明" });
  assert.equal(await info.getAttribute("href"), "https://example.org/shoot");
  assert.equal(
    await info.evaluate((link) => getComputedStyle(link).textDecorationLine),
    "underline",
  );
  assert.ok(
    await page
      .locator(".typeset-chat pre")
      .evaluate(
        (pre) => parseFloat(getComputedStyle(pre).paddingInlineStart) > 0,
      ),
  );
  const citation = comparison.getByRole("link", {
    name: "查看网页来源 · 日落潮位",
  });
  assert.equal(await citation.getAttribute("href"), "https://example.org/tide");
  assert.equal(await citation.getAttribute("rel"), "noopener noreferrer");
  const sources = page.locator('[data-slot="sources"]');
  const sourceButton = sources.getByRole("button", { name: /网页来源 · 1/ });
  await sourceButton.press("Enter");
  const sourceLink = sources.getByRole("link", { name: /日落潮位/ });
  await sourceLink.waitFor();
  assert.equal(
    await sourceLink.getAttribute("href"),
    await citation.getAttribute("href"),
  );
  await sourceButton.press("Space");
  await sourceLink.waitFor({ state: "hidden" });
  await expectFocus(sourceButton);
  await board.first().getByRole("button", { name: "查看分镜 01" }).click();
  await page
    .getByRole("dialog")
    .getByText(/阳光映在海浪上/)
    .waitFor();
  await page.keyboard.press("Escape");
  await board.last().getByRole("button", { name: "查看分镜 01" }).click();
  await page
    .getByRole("dialog")
    .getByText(/轻纱绕过瓶口/)
    .waitFor();
  await page.keyboard.press("Escape");
  await comparison.scrollIntoViewIfNeeded();
  console.log(
    "Verified CJK emphasis, reference links, two interactive boards and an inert fenced example.",
  );
  const tableLayout = () =>
    comparison.evaluate((table) => {
      const viewport = table.parentElement;
      return {
        overflow: viewport.scrollWidth > viewport.clientWidth,
        pageOverflow: document.documentElement.scrollWidth > innerWidth,
        clipped: [...table.querySelectorAll("td")].some(
          (cell) => cell.scrollWidth > cell.clientWidth + 1,
        ),
        scrolled: viewport.scrollLeft > 0,
        labelVisible:
          table.querySelector("td").getBoundingClientRect().left >=
          viewport.getBoundingClientRect().left - 1,
        lastColumnAligned:
          Math.abs(
            table.querySelector("td").getBoundingClientRect().right -
              table.querySelector("td:last-child").getBoundingClientRect().left,
          ) <= 1,
      };
    });
  const desktop = await tableLayout();
  assert.equal(desktop.overflow, false);
  assert.equal(desktop.clipped, false);
  for (const width of [320, 390, 430, 540]) {
    await page.setViewportSize({ width, height: 844 });
    await comparison
      .getByText("A warm breeze lifts the veil.")
      .scrollIntoViewIfNeeded();
    assert.deepEqual(
      await tableLayout(),
      {
        overflow: true,
        pageOverflow: false,
        clipped: false,
        scrolled: true,
        labelVisible: true,
        lastColumnAligned: true,
      },
      `Markdown table at ${width}px`,
    );
  }
  const modelTrigger = button("对话模型");
  await modelTrigger.press("ArrowDown");
  const modelSearch = page.getByRole("combobox", { name: "搜索对话模型" });
  await expectFocus(modelSearch);
  await modelSearch.press("Escape");
  await expectFocus(modelTrigger);
  await page.setViewportSize({ width: 1068, height: 820 });
  console.log("Verified responsive Markdown tables with visible row labels.");
  await button("重新编辑").waitFor();
  await page.getByText("隔离图片模型", { exact: false }).first().waitFor();
  await page
    .locator('img[src*="amber-perfume"]')
    .first()
    .evaluate((image) => image.decode());
  if (process.env.PI_SCREENSHOTS)
    await page.screenshot({
      path: path.join(process.env.PI_SCREENSHOTS, "mixed.jpg"),
      type: "jpeg",
      quality: 94,
      animations: "disabled",
    });
  const prompt = field("对话创作输入");
  const draftText = "保留主角，只改变光线。";
  const submissions = [];
  page.on("request", (request) => {
    if (
      request.method() === "POST" &&
      new URL(request.url()).pathname.endsWith("/runs")
    )
      submissions.push(request.postDataJSON());
  });
  const chooseText = async () => {
    await button("对话模型").click();
    const search = page.getByRole("combobox", { name: "搜索对话模型" });
    await expectFocus(search);
    await search.fill("纯文字");
    const textModel = page.getByRole("option", { name: /纯文字模型/ });
    await textModel.getByText("文字、文档").waitFor();
    await search.press("Enter");
    await expectFocus(button("对话模型"));
  };
  await label("已完成 · 实扣 0 积分").first().waitFor();
  await prompt.fill(draftText);
  await chooseText();
  await button("用作参考").getByText("需切换模型").waitFor();
  await button("添加主体或素材引用").click();
  await page
    .getByRole("option", { name: /图片 1/ })
    .getByText(/需切换模型/)
    .waitFor();
  await page.keyboard.press("Escape");
  await button("用作参考").click();
  await expectFocus(prompt);
  await page.getByText(/当前对话模型无法读取图片/).waitFor();
  assert.equal(await button("发送").isDisabled(), true);
  await prompt.press("Enter");
  await button("添加主体或素材引用").click();
  await page.getByRole("option", { name: /图片1/ }).waitFor();
  await page.keyboard.press("Escape");
  assert.equal((await prompt.innerText()).trim(), draftText);
  await button("切换到 隔离规划模型").click();
  await page
    .getByRole("button", { name: "发送", disabled: false, exact: true })
    .waitFor();
  await button("添加主体或素材引用").click();
  await page.getByRole("option", { name: /图片1/ }).click();
  await page.getByText(/本次参考 1 项 · 正文提及 1 处/).waitFor();
  await chooseText();
  await page.setViewportSize({ width: 390, height: 844 });
  const remove = button("从本次参考移除图片1");
  await remove.waitFor();
  assert.equal(
    await page.evaluate(
      () => document.documentElement.scrollWidth > innerWidth,
    ),
    false,
  );
  if (process.env.PI_SCREENSHOTS)
    await page.screenshot({
      path: path.join(process.env.PI_SCREENSHOTS, "reference-fix-mobile.png"),
      animations: "disabled",
    });
  await remove.click();
  await button("取消").click();
  await remove.click();
  await button("移除参考及标签").click();
  await page
    .getByRole("button", { name: "发送", disabled: false, exact: true })
    .waitFor();
  assert.equal((await prompt.innerText()).trim(), draftText);
  assert.deepEqual(submissions, []);
  await page.setViewportSize({ width: 1068, height: 820 });
  await button("添加主体或素材引用").click();
  await page.getByRole("option", { name: /图片 1/ }).click();
  await button("切换到 隔离规划模型").click();
  const submitted = page.waitForResponse(
    (res) =>
      res.request().method() === "POST" &&
      new URL(res.url()).pathname.endsWith("/runs"),
  );
  await button("发送").click();
  assert.ok((await submitted).ok());
  assert.equal(submissions.length, 1);
  assert.equal(submissions[0].manifest.model_key, "fixture");
  assert.equal(submissions[0].input.references.length, 1);
  assert.equal(submissions[0].input.references[0].source.sourceVersion, "1");
  console.log(
    "Verified model compatibility, blocked Enter, explicit switch, inline removal and pinned reference submission.",
  );
  const singleModel = async (route) => {
    const response = await route.fetch();
    const result = await response.json();
    if (result.items.some((item) => item.key === "writer"))
      result.items = result.items.filter((item) => item.key === "writer");
    await route.fulfill({ response, json: result });
  };
  const catalogURL = (url) =>
    url.origin === origin && url.pathname === "/api/models";
  await page.route(catalogURL, singleModel);
  await page.goto(fixture + "?mixed");
  await button("用作参考").getByText("暂无兼容模型").waitFor();
  await prompt.fill(draftText);
  await button("用作参考").click();
  await page.getByText(/当前项目没有能读取图片的对话模型/).waitFor();
  assert.equal(
    await page.getByRole("button", { name: /切换到 隔离规划模型/ }).count(),
    0,
  );
  assert.equal(await button("发送").isDisabled(), true);
  if (process.env.PI_SCREENSHOTS)
    await page.screenshot({
      path: path.join(process.env.PI_SCREENSHOTS, "reference-no-model.png"),
      animations: "disabled",
    });
  await button("从本次参考移除图片1").click();
  await page
    .getByRole("button", { name: "发送", disabled: false, exact: true })
    .waitFor();
  assert.equal((await prompt.innerText()).trim(), draftText);
  assert.equal(submissions.length, 1);
  await page.unroute(catalogURL, singleModel);
  const stalePreview = (url) =>
    url.origin === origin && url.pathname.endsWith("/preview");
  await page.route(stalePreview, async (route) => {
    const response = await route.fetch();
    const result = await response.json();
    result.asset.revision++;
    await route.fulfill({ response, json: result });
  });
  await button("用作参考").click();
  await page.getByText(/无法核对这份作品的版本/).waitFor({ timeout: 3500 });
  assert.equal((await prompt.innerText()).trim(), draftText);
  assert.equal(submissions.length, 1);
  await page.unroute(stalePreview);
  console.log(
    "Verified a text-only project can remove the blocked reference without losing text or sending.",
  );
  await page.goto(fixture + "?mixed");
  await button("重新编辑").click();
  await page
    .getByRole("textbox")
    .filter({ hasText: "日落海边，琥珀色香水瓶映出海浪的碎金" })
    .waitFor();
  await button("预计消耗 1 积分").waitFor();
  assert.deepEqual(errors, []);
  console.log("Verified mixed history, image re-editing and credit estimates.");
  // The direct image below the run has its own zero-credit receipt. It must
  // never be attributed to the Agent's two operations.
  let releaseReceipt;
  const pendingReceipt = new Promise((resolve) => {
    releaseReceipt = resolve;
  });
  await page.route(
    (url) =>
      url.origin === origin &&
      url.pathname === "/api/operations/11111111-1111-4111-8111-111111111142",
    async (route) => {
      await pendingReceipt;
      await route.fallback();
    },
  );
  await page.goto(fixture + "?mixed&charges");
  const partial = page.getByRole("button", { name: /费用回执 1\/2/ });
  try {
    await partial.waitFor({ timeout: 7000 });
    assert.doesNotMatch(await partial.innerText(), /实扣|预估/);
    await partial.click();
    await label("另有 1 项暂无费用回执").waitFor({ timeout: 3500 });
    await page
      .getByText(/图片生成 · .*实扣 11 积分/)
      .waitFor({ timeout: 3500 });
    if (process.env.PI_SCREENSHOTS)
      await page.screenshot({
        path: path.join(process.env.PI_SCREENSHOTS, "tool-partial.png"),
        animations: "disabled",
      });
  } finally {
    releaseReceipt();
  }
  await page
    .getByRole("button", { name: /2 项费用/ })
    .waitFor({ timeout: 5000 });
  await page.getByText(/图片生成 · .*费用待核对/).waitFor({ timeout: 3500 });
  await label("已完成 · 实扣 11 积分").waitFor({ timeout: 3500 });
  assert.equal(await page.getByText(/图片生成 · .*实扣 0 积分/).count(), 0);
  assert.equal(await label("另有 1 项暂无费用回执").count(), 0);
  assert.ok(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  );
  if (process.env.PI_SCREENSHOTS)
    await page.screenshot({
      path: path.join(process.env.PI_SCREENSHOTS, "tool-receipts.png"),
      animations: "disabled",
    });
  assert.deepEqual(errors, []);
  console.log(
    "Verified delayed tool billing, per-task settlement and independent direct-image charges.",
  );
} finally {
  await browser?.close();
  await server?.close();
  await rm(cacheDir, { recursive: true, force: true });
}
