import assert from "node:assert/strict";

export async function verifyStoryboard({
  page,
  storyboard,
  connectedCanvas,
  button,
  enter,
  capture,
}) {
  const input = page.getByRole("textbox", { name: "对话创作输入" });
  const samples = {};
  page.on("response", (response) => {
    const url = new URL(response.url());
    if (
      response.request().method() === "POST" &&
      url.pathname.endsWith("/runs") &&
      response.status() === 202
    )
      samples.admitted ??= Date.now();
    if (url.pathname.endsWith("/events") && response.ok())
      samples.connected ??= Date.now();
  });
  if (storyboard === "slash") {
    let catalogs = 0;
    const count = (response) => {
      if (response.ok() && new URL(response.url()).pathname.endsWith("/skills"))
        catalogs++;
    };
    page.on("response", count);
    await input.focus();
    await page.keyboard.press("/");
    await page.keyboard.insertText("不存在的测试方法");
    await page.getByText("没有匹配的技能").waitFor();
    assert.ok(await button("发送").isDisabled());
    await page.keyboard.press("Escape");
    await input.fill("");
    await input.focus();
    await page.keyboard.press("/");
    await page.keyboard.insertText("分镜");
    await page.getByRole("option", { name: /镜头拆分/ }).waitFor();
    assert.equal(
      await page.getByRole("group", { name: "推荐技能" }).count(),
      0,
    );
    assert.equal(await page.getByText(/文字恢复暂不可用/).count(), 0);
    await capture("storyboard-search");
    await page.keyboard.press("Enter");
    await page
      .getByRole("group", { name: "已选技能" })
      .getByText("镜头拆分")
      .waitFor();
    page.off("response", count);
    assert.ok(catalogs <= 1, "reopening a fresh catalog must not refetch it");
  }
  const sent = Date.now();
  await enter(
    storyboard === "slash"
      ? "灯塔夜航，先远景后近景，两镜。"
      : "把灯塔夜航拆成两镜。",
  );
  await page.waitForURL(/\/canvas\?.*agent_session=/, { timeout: 30000 });
  await connectedCanvas(page).waitFor();
  const first = page.locator('[data-storyboard-shot="1"]');
  const second = page.locator('[data-storyboard-shot="2"]');
  const board = page.getByRole("navigation", { name: "本轮分镜" });
  await first.getByText("灯塔照亮了退潮的礁石。").waitFor({ timeout: 22000 });
  samples.firstShot = Date.now();
  await second.getByText("你回来了。").waitFor();
  await board.waitFor();
  samples.controls = Date.now();
  console.log(
    "Storyboard fixture ms from send including navigation",
    Object.fromEntries(
      Object.entries(samples).map(([key, value]) => [key, value - sent]),
    ),
  );
  // A fresh delivery should already be in view, without a separate "send
  // to canvas" or manual framing step.
  await page.waitForFunction(() => {
    const edge = document
      .querySelector('nav[aria-label="本轮分镜"]')
      ?.getBoundingClientRect().left;
    const shots = [...document.querySelectorAll("[data-storyboard-shot]")];
    return (
      edge &&
      shots.length === 2 &&
      shots.every((shot) => {
        const r = shot.getBoundingClientRect();
        return (
          r.width > 0 &&
          r.left > 0 &&
          r.right < edge &&
          r.top > 0 &&
          r.bottom < innerHeight
        );
      })
    );
  });
  await capture("storyboard-arrival-" + storyboard);
  await button("查看全部 2 镜").click();
  for (const shot of [first, second]) {
    const node = await shot.boundingBox();
    const panel = await board.boundingBox();
    assert.ok(
      node && panel && node.x > 0 && node.x + node.width < panel.x,
      "shot must be clear of the conversation",
    );
  }
  await capture("storyboard-" + storyboard);
  const original = await page
    .locator("[data-node-id]:has([data-storyboard-shot])")
    .evaluateAll((nodes) => nodes.map((n) => n.dataset.nodeId).sort());
  assert.equal(original.length, 2);
  assert.ok(
    !(await page.locator("body").innerText()).includes("duration_seconds"),
  );
  await page.reload({ waitUntil: "domcontentloaded", timeout: 30000 });
  await connectedCanvas(page).waitFor();
  await board.waitFor();
  await page.locator('[data-slot="run-activity"] button').first().click();
  await page.getByText("已加载技能 · 镜头拆分", { exact: true }).waitFor();
  await board.getByRole("button", { name: /定位第 2 镜/ }).click();
  await second.getByText("推近").waitFor();
  await button("调整第 2 镜").click();
  assert.equal(await button("改视频提示词").count(), 0);
  await capture("storyboard-actions");
  const production = board.getByRole("button", { name: "制作", exact: true });
  await production.click();
  await button("准备「守塔人」首帧草稿").waitFor();
  await button("准备「守塔人」视频草稿").waitFor();
  await production.click();
  await button("准备「守塔人」首帧草稿").waitFor({ state: "hidden" });
  await button("改对白").click();
  await enter("把对白改得含蓄一点。");
  await page
    .getByText("对白修改建议", { exact: true })
    .waitFor({ timeout: 18000 });
  assert.equal(
    await page.getByText("已准备单镜修改建议，等待你采用。").count(),
    0,
  );
  const previous = page.url();
  await button("定位原镜头").click();
  assert.equal(page.url(), previous);
  await second.getByText("你回来了。").waitFor();
  await capture("storyboard-review");
  await button("采用修改").click();
  await second.getByText("我在这里等你。").waitFor();
  await page.reload({ waitUntil: "domcontentloaded", timeout: 30000 });
  await connectedCanvas(page).waitFor();
  await second.getByText("我在这里等你。").waitFor();
  await first.getByText("灯塔照亮了退潮的礁石。").waitFor();
  assert.deepEqual(
    await page
      .locator("[data-node-id]:has([data-storyboard-shot])")
      .evaluateAll((nodes) => nodes.map((n) => n.dataset.nodeId).sort()),
    original,
  );
  await capture("storyboard-confirmed");
  if (storyboard === "slash") {
    await button("编辑第 2 镜").click();
    const editor = page.getByRole("textbox", { name: "文本节点内容" });
    await editor.waitFor();
    assert.ok((await editor.innerText()).includes("我在这里等你。"));
    await page.keyboard.press("Escape");
    await second.waitFor();
    await input.focus();
    await page.keyboard.press("@");
    await page.getByRole("option", { name: "分镜", exact: true }).click();
    const option = page
      .getByRole("dialog", { name: "分镜引用候选" })
      .getByRole("option", { name: /守塔人/ })
      .first();
    await option.waitFor();
    await capture("storyboard-references");
    await option.click();
    assert.ok((await input.innerText()).includes("守塔人"));
    await capture("storyboard-referenced");
    const id = await second.evaluate((node) =>
      node.closest("[data-node-id]")?.getAttribute("data-node-id"),
    );
    assert.ok(id);
    await input.focus();
    await page.keyboard.press("End");
    await page.keyboard.insertText(" 接着这一镜，给我两个结尾让我选。");
    const sent = page.waitForRequest(
      (req) =>
        req.method() === "POST" &&
        new URL(req.url()).pathname.endsWith("/runs"),
    );
    const started = Date.now();
    await button("发送").click();
    const request = (await sent).postDataJSON();
    assert.deepEqual(request.manifest.canvas_references.node_ids, [id]);
    assert.ok(request.manifest.canvas_references.revision);
    await page
      .getByText("灯还亮着。", { exact: true })
      .waitFor({ timeout: 22000 });
    const proseMs = Date.now() - started;
    const insert = button("放入草稿");
    await insert.waitFor();
    console.log("Reference fixture ms from send", {
      prose: proseMs,
      interactive: Date.now() - started,
    });
    assert.ok(await insert.isDisabled());
    assert.ok(!(await page.locator("body").innerText()).includes("studio-ui"));
    await button("留一盏灯").click();
    await capture("storyboard-choices");
    await insert.click();
    await button("已放入草稿").waitFor();
    assert.ok((await input.innerText()).includes("结尾：留一盏灯"));
    assert.equal(await page.locator("[data-storyboard-shot]").count(), 2);
    await capture("storyboard-continued");
  } else {
    await page.setViewportSize({ width: 390, height: 844 });
    await board.waitFor();
    const jump = board.getByRole("button", { name: /定位第 2 镜/ });
    await jump.scrollIntoViewIfNeeded();
    await capture("storyboard-phone");
    await jump.click();
    await board.waitFor({ state: "hidden" });
    await page.waitForFunction(() => {
      const rect = document
        .querySelector('[data-storyboard-shot="2"]')
        ?.getBoundingClientRect();
      return (
        rect &&
        rect.x + rect.width / 2 > 20 &&
        rect.x + rect.width / 2 < innerWidth - 20 &&
        rect.y >= 0 &&
        rect.bottom < innerHeight
      );
    });
    await capture("storyboard-phone-node");
  }
}
