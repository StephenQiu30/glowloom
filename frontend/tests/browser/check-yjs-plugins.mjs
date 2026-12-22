// Run only with an isolated Go browserqa fixture.
import assert from "node:assert/strict";
import { chromium } from "playwright";
import {
  fixture,
  openClient,
  inspect,
  card,
  waitFor,
  load,
  saved,
} from "./yjs-session.mjs";

const info = await fixture(process.argv[2]);
const browser = await chromium.launch({
  channel: process.env.PLAYWRIGHT_CHANNEL ?? "chrome",
});
try {
  const extended = await openClient(browser, { ...info, sdk: true }, 0);
  // A second collaborator need not install the UI extension.
  const normal = await openClient(browser, info, 1);
  const { page, link } = extended;
  page.setDefaultTimeout(6000);
  const id = info.nodeID;
  const before = await inspect(page);
  const target = card(page, id).locator(".canvas-node-body");
  const position = async (client) => (await inspect(client.page))[id].x;
  await target.click({ position: { x: 45, y: 30 } });
  await target.click({ button: "right", position: { x: 45, y: 30 } });
  await page.getByRole("menuitem", { name: "右移选中节点" }).click();
  await waitFor(
    async () => (await position(normal)) === before[id].x + 24,
    "remote plugin move",
  );
  await saved(extended);
  assert.equal(link.accepted, 1);
  await page.locator("[data-canvas-viewport]").focus();
  await page.keyboard.press("Control+z");
  await waitFor(
    async () => (await position(normal)) === before[id].x,
    "personal undo of the plugin move",
  );
  await saved(extended);
  await page.getByRole("button", { name: "更多画布操作" }).first().click();
  // The regular workspace uses a Radix menu. The compact host uses buttons.
  const insert = { name: "插入文本节点", exact: true };
  await page
    .getByRole("menuitem", insert)
    .or(page.getByRole("button", insert))
    .click();
  const created = await waitFor(
    async () =>
      Object.keys(await inspect(normal.page)).find((key) => !(key in before)),
    "new node on unextended peer",
  );
  await saved(extended);
  await load(normal, info);
  const after = await inspect(normal.page);
  assert.ok(after[created]);
  assert.equal(after[id].x, before[id].x);
  assert.equal(link.accepted, 3);
  assert.deepEqual(link.rejected, []);
  assert.deepEqual(link.errors, []);
  assert.deepEqual(normal.link.errors, []);
  console.log(
    JSON.stringify({
      name: "sdk-extensions",
      peers: 2,
      accepted: link.accepted,
      undo: true,
      reloaded: true,
    }),
  );
} finally {
  await browser.close();
}
