// Use Chrome's touch input pipeline, including native scrolling/pointercancel.
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { setTimeout as delay } from "node:timers/promises";
import {
  openClient,
  fixture,
  saved,
  inspect,
  card,
  trace,
  finishTrace,
  waitFor,
  load,
} from "./tldraw-session.mjs";

const info = await fixture(process.argv[2]);
const browser = await chromium.launch({
  channel: process.env.PLAYWRIGHT_CHANNEL ?? "chrome",
});
try {
  const id = info.nodeID;
  const mobile = await openClient(browser, info, 0, {
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
    deviceScaleFactor: 2,
  });
  const peer = await openClient(browser, info, 1);
  const { page, link } = mobile;
  Object.assign(link, { delay: 250, jitter: 40 });
  const initial = (await inspect(page))[id];
  const cdp = await page.context().newCDPSession(page);
  const send = (type, points) =>
    cdp.send("Input.dispatchTouchEvent", {
      type,
      touchPoints: points.map(([x, y], i) => ({ x, y, id: i + 1 })),
    });
  const box = () => card(page, id).boundingBox({ timeout: 3000 });
  async function drag(dx, dy) {
    const r = await box();
    const x = Math.round(r.x + r.width * 0.45),
      y = Math.round(r.y + r.height * 0.55);
    assert.ok(x > 35 && x < 355 && y > 110 && y < 700);
    await send("touchStart", [[x, y]]);
    for (let i = 1; i <= 5; i++)
      await send("touchMove", [[x + (dx * i) / 5, y + (dy * i) / 5]]);
    await send("touchEnd", []);
  }
  await trace(page, id);
  for (let i = 0; i < 12; i++) {
    const sign = i % 2 ? -1 : 1;
    await drag(30 * sign, 20 * sign);
    if (i === 0) {
      const after = (await inspect(page))[id];
      assert.ok(after.x > initial.x && after.y > initial.y);
      await waitFor(async () => {
        const other = (await inspect(peer.page))[id];
        return other.x === after.x && other.y === after.y;
      }, "scaled touch drag on peer");
    }
  }
  await saved(mobile);
  await delay(350);
  const sample = await finishTrace(page, 12);
  const previous = await box();
  const remote = await card(peer.page, id).boundingBox();
  const gestures = link.submitted;
  // Start on the blank stage. A pinch is private and cannot edit the graph.
  await send("touchStart", [
    [135, 300],
    [255, 300],
  ]);
  for (let dx = 5; dx <= 30; dx += 5)
    await send("touchMove", [
      [135 - dx, 300],
      [255 + dx, 300],
    ]);
  await send("touchEnd", []);
  await waitFor(
    async () => (await box()).width > previous.width * 1.25,
    "two-finger zoom",
  );
  await delay(400);
  const scale = (await box()).width / previous.width;
  assert.deepEqual(await card(peer.page, id).boundingBox(), remote);
  assert.equal(link.submitted, gestures);
  await load(mobile, info);
  for (const c of [mobile, peer]) {
    const row = (await inspect(c.page))[id];
    assert.ok(
      Math.abs(row.x - initial.x) < 0.01 && Math.abs(row.y - initial.y) < 0.01,
    );
    assert.deepEqual(c.link.errors, []);
  }
  console.log(JSON.stringify({ name: "touch", scale, ...sample }));
} finally {
  await browser.close();
}
