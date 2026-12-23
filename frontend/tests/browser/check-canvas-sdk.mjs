// Run against the local Vite fixture. The two editors exchange real binary
// Yjs and awareness updates without contacting an application backend.
import assert from "node:assert/strict";
import { chromium } from "playwright";

const offline = process.argv[2] === "--offline";
const url = offline
  ? new URL("../../../canvas/artifacts/canvas-sdk.html", import.meta.url)
  : new URL(
      "/tests/browser/canvas-sdk.html",
      process.argv[2] ?? "http://127.0.0.1:5198",
    );
if (!offline) assert.equal(url.hostname, "127.0.0.1");
const browser = await chromium.launch({
  channel: process.env.PLAYWRIGHT_CHANNEL ?? "chrome",
});
const errors = [];
async function open(options) {
  const page = await browser.newPage(options);
  page.setDefaultTimeout(7000);
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (msg) => {
    if (
      msg.type() === "error" ||
      msg.text().includes("Yjs was already imported")
    )
      errors.push(msg.text());
  });
  if (offline) {
    await page.context().setOffline(true);
    page.on("request", (request) => {
      if (/^https?:/.test(request.url()))
        errors.push("External request from offline demo");
    });
  }
  await page.goto(url.href);
  await page.locator('[data-online="true"]').nth(1).waitFor();
  assert.equal(await page.locator("html").getAttribute("data-joins"), "2");
  return page;
}
const note = (side, id = "start") =>
  side.locator('[data-node-id="' + id + '"]');
const button = (side, name) => side.getByRole("button", { name, exact: true });
const edge = (side) => side.locator("[data-canvas-world] > svg > path").first();
const isAt = async (locator, position) => {
  const actual = await locator.boundingBox();
  assert.ok(
    Math.abs(actual.x - position.x) < 1 && Math.abs(actual.y - position.y) < 1,
    JSON.stringify({ actual, position }),
  );
};
// Remote document updates and React rendering can finish after the local key event.
async function waitForRemoteBox(locator, position) {
  const handle = await locator.elementHandle();
  await locator.page().waitForFunction(
    ({ element, x, y, width, height }) => {
      const box = element.getBoundingClientRect();
      return (
        Math.abs(box.x - x) < 1 &&
        Math.abs(box.y - y) < 1 &&
        (width === undefined || box.width === width) &&
        (height === undefined || box.height === height)
      );
    },
    { element: handle, ...position },
  );
  await isAt(locator, position);
}
const inputs = (page) => [
  page.getByRole("region", { name: "小林" }),
  page.getByRole("region", { name: "小夏" }),
];
try {
  const page = await open({ viewport: { width: 1280, height: 750 } });
  const [alice, bob] = inputs(page);
  const before = await note(alice).boundingBox();
  const remote = await note(bob).boundingBox();
  const curve = await edge(bob).getAttribute("d");
  const start = await note(alice).locator("b").boundingBox();
  const x = start.x + 20,
    y = start.y + 6;
  await page.mouse.move(x, y);
  await bob.locator("[data-peer-cursor]").waitFor();
  await page.mouse.down();
  await page.mouse.move(x + 38, y + 43, { steps: 6 });
  await bob.locator("[data-peer-preview]").waitFor();
  const outline = bob.locator('[data-canvas-peer-outline="start"]');
  await outline.waitFor();
  await page.waitForFunction(
    ({ x, y }) => {
      const box = document
        .querySelector('[data-canvas-peer-outline="start"]')
        ?.getBoundingClientRect();
      return box && Math.abs(box.x - x) < 1 && Math.abs(box.y - y) < 1;
    },
    { x: remote.x + 38, y: remote.y + 43 },
  );
  await isAt(outline, await note(bob).boundingBox());
  assert.notEqual(await edge(bob).getAttribute("d"), curve);
  assert.equal(await button(bob, "撤销").isDisabled(), true);
  const camera = await alice
    .locator("[data-canvas-world]")
    .getAttribute("style");
  await page.mouse.wheel(0, 100);
  await page.mouse.up();
  await bob.locator("[data-peer-preview]").waitFor({ state: "detached" });
  await waitForRemoteBox(note(bob), {
    x: remote.x + 38,
    y: remote.y + 43,
  });
  await isAt(outline, await note(bob).boundingBox());
  assert.notEqual(await edge(bob).getAttribute("d"), curve);
  assert.equal(
    await alice.locator("[data-canvas-world]").getAttribute("style"),
    camera,
  );
  await page.keyboard.press("Control+z");
  await isAt(note(alice), before);
  await waitForRemoteBox(note(bob), remote);
  await page.keyboard.press("Control+Shift+z");
  await waitForRemoteBox(note(bob), {
    x: remote.x + 38,
    y: remote.y + 43,
  });
  const input = note(bob).locator("textarea");
  await input.fill("另一位作者留下的文字");
  await input.press("End");
  await input.press("Backspace");
  assert.equal(
    await note(alice).locator("textarea").inputValue(),
    "另一位作者留下的文",
  );
  await button(alice, "撤销").click();
  await waitForRemoteBox(note(bob), remote);
  assert.equal(await input.inputValue(), "另一位作者留下的文");
  await note(alice).locator("b").click();
  await note(alice, "end")
    .locator("b")
    .click({ modifiers: ["Shift"] });
  assert.equal(await alice.locator('[data-node-selected="true"]').count(), 2);
  assert.equal(await bob.locator('[data-node-selected="true"]').count(), 0);
  await button(alice, "编组").click();
  assert.equal(await bob.locator("[data-shape-id]").count(), 3);
  await button(alice, "解组").click();
  assert.equal(await bob.locator("[data-shape-id]").count(), 2);
  await button(alice, "新建便签").click();
  const extra = bob.getByRole("textbox", { name: "便签 3" });
  await extra.waitFor();
  await button(alice, "删除").click();
  await extra.waitFor({ state: "detached" });
  await button(alice, "撤销").click();
  await extra.waitFor();
  await page.mouse.move(42, 190);
  await page.mouse.down();
  await page.mouse.move(580, 575, { steps: 4 });
  await alice.locator("[data-canvas-marquee]").waitFor();
  await page.keyboard.press("Escape");
  await page.mouse.up();
  assert.equal(await alice.locator("[data-canvas-marquee]").count(), 0);
  // Local commands retain the editor as focus owner and produce shared edits.
  await note(alice).locator("b").click({ button: "right" });
  const menu = alice.getByRole("menu");
  await menu.waitFor();
  await page.keyboard.press("End");
  assert.equal(
    await page.evaluate(() => document.activeElement.textContent),
    "新建便签",
  );
  await page.keyboard.press("Enter");
  await menu.waitFor({ state: "detached" });
  await bob.getByRole("textbox", { name: "便签 4" }).waitFor();
  await page.keyboard.press("Control+z");
  assert.equal(await bob.locator("[data-shape-id]").count(), 3);
  await note(alice).locator("b").click();
  await note(alice, "end")
    .locator("b")
    .click({ modifiers: ["Shift"] });
  await page.keyboard.press("Control+g");
  assert.equal(await bob.locator("[data-shape-id]").count(), 4);
  await page.keyboard.press("Control+Shift+g");
  assert.equal(await alice.locator('[data-node-selected="true"]').count(), 2);
  await page.keyboard.press("Control+c");
  await page.keyboard.press("Control+v");
  assert.equal(await bob.locator("[data-shape-id]").count(), 5);
  await page.keyboard.press("Control+z");
  assert.equal(await bob.locator("[data-shape-id]").count(), 3);
  await note(alice).locator("b").click();
  const handle = note(alice).getByRole("button", {
    name: "调整节点大小：右下角",
  });
  const startRect = await note(bob).boundingBox();
  async function resize(commit) {
    const rect = await handle.boundingBox();
    const px = rect.x + rect.width / 2,
      py = rect.y + rect.height / 2;
    await page.mouse.move(px, py);
    await page.mouse.down();
    await page.mouse.move(px + 40, py + 18, { steps: 4 });
    await bob.locator("[data-peer-preview]").waitFor();
    await page.waitForFunction((width) => {
      const el = document.querySelector(
        '[data-peer-preview] [data-node-id="start"]',
      );
      return el && Math.abs(el.getBoundingClientRect().width - width) < 1;
    }, startRect.width + 40);
    await isAt(outline, await note(bob).boundingBox());
    if (!commit) await page.keyboard.press("Escape");
    await page.mouse.up();
    await bob.locator("[data-peer-preview]").waitFor({ state: "detached" });
  }
  await resize(false);
  await waitForRemoteBox(note(bob), startRect);
  assert.deepEqual(await note(bob).boundingBox(), startRect);
  await resize(true);
  const larger = await note(bob).boundingBox();
  assert.equal(larger.width, startRect.width + 40);
  assert.equal(larger.height, startRect.height + 18);
  await page.keyboard.press("Control+z");
  await waitForRemoteBox(note(bob), startRect);
  assert.deepEqual(await note(bob).boundingBox(), startRect);
  await page.close();
  const mobile = await open({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
    deviceScaleFactor: 2,
  });
  const [top, bottom] = inputs(mobile);
  const viewport = await top.locator("[data-canvas-viewport]").boundingBox();
  const topCard = await note(top).boundingBox();
  const bottomCard = await note(bottom).boundingBox();
  const cdp = await mobile.context().newCDPSession(mobile);
  const touch = (type, points) =>
    cdp.send("Input.dispatchTouchEvent", {
      type,
      touchPoints: points.map(([x, y], id) => ({ x, y, id: id + 1 })),
    });
  const row = viewport.y + 92;
  await touch("touchStart", [
    [110, row],
    [220, row],
  ]);
  for (let dx = 5; dx <= 30; dx += 5)
    await touch("touchMove", [
      [110 - dx, row],
      [220 + dx, row],
    ]);
  await touch("touchEnd", []);
  await mobile.waitForFunction(
    (width) =>
      document.querySelector('[data-node-id="start"]').getBoundingClientRect()
        .width >
      width * 1.25,
    topCard.width,
  );
  await isAt(note(bottom), bottomCard);
  assert.equal(await button(top, "撤销").isDisabled(), true);
  assert.equal(
    await mobile.evaluate(() => document.documentElement.scrollWidth),
    390,
  );
  assert.deepEqual(errors, []);
  console.log(
    "SDK desktop + mobile: preview, cursor, history, content, groups, marquee, commands, resize, private pinch passed",
  );
} finally {
  await browser.close();
}
