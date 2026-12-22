// Run with node tests/browser/check-yjs-sync.mjs <fresh browser-fixture.json>.
// The fixture must be the isolated two-account Go browserqa server.
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { chromium } from "playwright";
import {
  fixture,
  openClient,
  load,
  saved,
  move,
  card,
  inspect,
  waitFor,
  trace,
  finishTrace,
  traceBinding,
} from "./yjs-session.mjs";

const info = await fixture(process.argv[2]);
const browser = await chromium.launch({
  channel: process.env.PLAYWRIGHT_CHANNEL ?? "chrome",
});
const clients = [];
const report = (name, result) =>
  console.log(JSON.stringify({ name, ...result }));
const both = (fn) => Promise.all(clients.map(fn));
const text = info.nodeID;
const world = async () => both((c) => inspect(c.page));
const point = ({ x, y }) => [x, y];
const same = (p, q) => p?.x === q.x && p?.y === q.y;
const offset = (p, x, y) => ({ x: p.x + x, y: p.y + y });
async function converge(expected, reviewing) {
  await both(async (client) => {
    if (client !== reviewing) return saved(client);
    // An unresolved local draft intentionally suppresses the "saved" status.
    await client.page
      .getByRole("button", { name: /修改冲突|本页草稿/ })
      .first()
      .waitFor({ timeout: 15000 });
    await waitFor(
      () => client.link.ready && client.link.pending.size === 0,
      "conflicting receipt",
    );
  });
  return waitFor(
    async () => {
      const pair = await world();
      return (
        pair.every((graph) =>
          Object.entries(expected).every(([id, target]) =>
            same(graph[id], target),
          ),
        ) && pair
      );
    },
    "matching world positions " +
      JSON.stringify(Object.values(expected).map(point)),
  ).catch(async (e) => {
    const pair = await world();
    throw new Error(
      e.message +
        " observed " +
        JSON.stringify(
          pair.map((g) =>
            Object.keys(expected).map((id) => g[id] && point(g[id])),
          ),
        ),
    );
  });
}
async function reload() {
  await both((c) => load(c, info));
  clients.forEach(({ link }, i) => assert.equal(link.actor, info.actors[i]));
  await delay(240);
}

async function burst(ids, count, dx, dy) {
  const initial = await world();
  const before = clients.map((c) => ({
    joins: c.link.joins,
    sent: c.link.sent.length,
  }));
  const target = {};
  await both(({ page }, i) => trace(page, ids[i]));
  await both(async ({ page }, i) => {
    const id = ids[i];
    let goal = initial[i][id];
    for (let j = 0; j < count; j++) {
      const sign = j % 4 < 2 ? 1 : -1;
      const mx = (i ? -1 : 1) * dx * sign,
        my = (i ? -dy : dy) * sign;
      goal = offset(goal, mx, my);
      await move(page, id, mx, my, 2);
    }
    target[id] = goal;
  });
  await converge(target);
  await delay(350);
  const stats = await both(async ({ link, page }, i) => {
    assert.equal(
      link.joins,
      before[i].joins,
      "unexpected reconnect during drag",
    );
    const sent = link.sent.slice(before[i].sent);
    const peak = Math.max(
      ...sent.map((t) => sent.filter((v) => v >= t && v < t + 20).length),
    );
    assert.ok(peak < 32, "frame burst exceeds socket queue");
    return {
      ...(await finishTrace(page, count)),
      peak20ms: peak,
      position: point(target[ids[i]]),
    };
  });
  report(ids.length === 1 ? "single" : "weak-dual", { count, stats });
  await reload();
  await converge(target);
}
try {
  const alice = await openClient(browser, info, 0);
  clients.push(alice);
  const a = alice.page;
  const initial = await inspect(a);
  const total = info.nodeCount ?? 3;
  await a
    .locator("[data-canvas-world]")
    .waitFor({ state: "attached", timeout: 6000 });
  const mounted = await a.locator(".canvas-card-frame").count();
  if (total >= 1000) {
    assert.ok(mounted < 50, "offscreen shapes should be virtualized");
    report("virtualization", { total, mounted });
  }
  assert.deepEqual(
    point(initial[text]),
    [140, 140],
    "start a fresh browserqa fixture",
  );
  const ref = Object.keys(initial).find((id) =>
    initial[id].title.endsWith("参考甲"),
  );
  assert.ok(ref);
  await burst([text], 41, 34, -6);
  const bob = await openClient(browser, info, 1);
  clients.push(bob);
  assert.notEqual(alice.link.actor, bob.link.actor);
  await delay(400);
  Object.assign(alice.link, { delay: 415, jitter: 46 });
  Object.assign(bob.link, { delay: 370, jitter: 46 });
  await burst([text, ref], 65, 29, 4);

  if (total === 3) await exerciseRecovery(alice, bob, ref);
  else await trackLoop([text, ref]);
  for (const { link } of clients) {
    assert.deepEqual(link.errors, []);
    assert.ok(link.acknowledgments > 0 && link.submitted > 0);
  }
  report("converged", {
    actors: clients.length,
    results: clients.map(({ link }) => ({
      commits: link.submitted,
      yjsConfirmations: link.acknowledgments,
      disconnects: link.cuts,
    })),
  });
} finally {
  await browser.close();
}

// Measure one continuous loop as well as repeated releases. Use the real card
// rectangle, including the tool's preview translation. Event timestamps also
// include delivery time in Chrome, so report handler-to-style time separately.
async function trackLoop(ids) {
  const start = await world();
  const stats = await both(async ({ page, link }, i) => {
    const id = ids[i],
      before = link.submitted;
    const box = await card(page, id).boundingBox();
    const x = Math.round(box.x + Math.min(145, box.width / 2)),
      y = Math.round(box.y + box.height * 0.6);
    await trace(page, id);
    await card(page, id).evaluate((node) => {
      const controller = new AbortController();
      const options = { capture: true, signal: controller.signal };
      let origin,
        target,
        events = 0;
      const elapsed = [],
        work = [];
      const sample = () => {
        if (!target) return;
        const r = node.getBoundingClientRect();
        if (Math.max(Math.abs(r.x - target.x), Math.abs(r.y - target.y)) > 1)
          return;
        const now = performance.now();
        elapsed.push(now - target.event);
        work.push(now - target.started);
        target = null;
      };
      const observer = new MutationObserver(sample);
      for (const part of [".canvas-card-frame", ".canvas-shape-content"])
        observer.observe(node.closest(part), { attributeFilter: ["style"] });
      addEventListener(
        "pointerdown",
        (event) => {
          const r = node.getBoundingClientRect();
          origin = { dx: r.x - event.clientX, dy: r.y - event.clientY };
        },
        options,
      );
      addEventListener(
        "pointermove",
        (event) => {
          if (!origin) return;
          events++;
          target = {
            x: event.clientX + origin.dx,
            y: event.clientY + origin.dy,
            event: event.timeStamp,
            started: performance.now(),
          };
        },
        options,
      );
      addEventListener(
        "pointerup",
        () => {
          sample();
          origin = null;
        },
        options,
      );
      window.finishLoop = () => {
        observer.disconnect();
        controller.abort();
        const p95 = (values) =>
          +values
            .sort((a, b) => a - b)
            [Math.floor(values.length * 0.95)]?.toFixed(2);
        return {
          events,
          matched: elapsed.length,
          eventToStyleP95Ms: p95(elapsed),
          handlerToStyleP95Ms: p95(work),
        };
      };
    });
    await page.mouse.move(x, y);
    await page.mouse.down();
    for (const [dx, dy] of [
      [68, 36],
      [10, 86],
      [-80, 72],
      [-58, -20],
      [42, -64],
      [0, 0],
    ])
      await page.mouse.move(x + dx * (i ? -1 : 1), y + dy, { steps: 25 });
    await page.mouse.up();
    const samples = await page.evaluate(() => window.finishLoop());
    await saved(clients[i]);
    await delay(400);
    const frames = await finishTrace(page, 1);
    // The initial moves below the drag threshold have no visual change.
    assert.ok(
      samples.events >= 140 && samples.matched >= samples.events * 0.95,
      JSON.stringify(samples),
    );
    assert.equal(link.submitted, before, "an unchanged release created a save");
    return { ...samples, ...frames };
  });
  await converge(Object.fromEntries(ids.map((id, i) => [id, start[i][id]])));
  report("continuous-loop", { stats });
}

async function exerciseRecovery(alice, bob, ref) {
  const a = alice.page,
    b = bob.page;
  // Undo must return to the previous release immediately, even before the
  // first receipt returns. Redo must restore the second release only.
  const base = (await inspect(a))[text];
  const first = offset(base, 26, 5),
    second = offset(first, -12, 9);
  const accepted = alice.link.accepted;
  await move(a, text, 26, 5, 2);
  await move(a, text, -12, 9, 2);
  await a.keyboard.press("ControlOrMeta+z");
  await delay(90);
  assert.equal(alice.link.accepted, accepted);
  assert.deepEqual(point((await inspect(a))[text]), point(first));
  await converge({ [text]: first });
  await a.keyboard.press("ControlOrMeta+Shift+z");
  await converge({ [text]: second });
  report("undo-before-ack", { first: point(first), redo: point(second) });

  // Drop one accepted receipt, then allow another independent writer.
  const previousJoins = alice.link.joins;
  alice.link.cutAfterCommit = true;
  await trace(a, text);
  await move(a, text, -45, 9);
  const last = offset(second, -45, 9);
  await waitFor(() => alice.link.cuts === 1, "lost ack");
  const other = offset((await inspect(b))[ref], 33, -8);
  await move(b, ref, 33, -8);
  await waitFor(
    () => alice.link.joins > previousJoins && alice.link.ready,
    "reconnect",
  );
  await converge({ [text]: last, [ref]: other });
  const recovered = await finishTrace(a, 1);
  await reload();
  await converge({ [text]: last, [ref]: other });
  report("lost-ack", { ...recovered, position: point(last) });

  // Both grab the same node before either actor receives the other hint.
  // Conflicting placements require review before overriding the faster writer.
  Object.assign(alice.link, { delay: 310, jitter: 10 });
  Object.assign(bob.link, { delay: 160, jitter: 10 });
  const starts = await both(({ page }) => card(page, text).boundingBox());
  const oldRejects = alice.link.rejected.length;
  const priorSubmissions = alice.link.submitted;
  await trace(a, text);
  await both(async ({ page }, i) => {
    const r = starts[i];
    await page.mouse.move(r.x + 130, r.y + 115);
    await page.mouse.down();
  });
  await both(async ({ page }, i) => {
    const r = starts[i];
    await page.mouse.move(
      r.x + 130 + (i ? -36 : 42),
      r.y + 115 + (i ? 16 : 12),
      { steps: 3 },
    );
    await page.mouse.up();
  });
  await move(a, text, 36, 7, 2);
  await move(a, text, -21, -4, 2);
  const winner = offset(last, 57, 15);
  const race = await finishTrace(a, 3);
  await converge({ [text]: offset(last, -36, 16) }, alice);
  assert.equal(
    alice.link.submitted,
    priorSubmissions + 1,
    "a stale gesture must wait for review",
  );
  await a
    .getByRole("button", { name: /修改冲突|本页草稿/ })
    .first()
    .click();
  await a
    .getByRole("button", { name: /恢复这项内容|恢复这组修改/ })
    .first()
    .click();
  await converge({ [text]: winner });

  assert.equal(
    alice.link.submitted,
    priorSubmissions + 2,
    "review commits the last release once",
  );
  const conflicts = alice.link.rejected.slice(oldRejects);
  assert.ok(
    conflicts.includes("FIELD_CONFLICT"),
    "did not exercise the field conflict",
  );
  await reload();
  await converge({ [text]: winner });
  report("same-node", { ...race, conflicts, position: point(winner) });

  await exerciseTools(a, b, ref);
}
async function exerciseTools(a, b, ref) {
  for (const { link } of clients)
    Object.assign(link, { delay: 95, jitter: 20 });
  const before = await inspect(a);
  const previous = await card(b, text).boundingBox();
  const start = await card(a, text).boundingBox();
  const x = start.x + 112,
    y = start.y + 98;
  await a.mouse.move(x, y);
  await a.mouse.down();
  for (const [dx, dy] of [
    [-37, 4],
    [-65, 9],
  ]) {
    await a.mouse.move(x + dx, y + dy, { steps: 7 });
    await waitFor(async () => {
      const ghost = await b
        .locator('[data-canvas-peer-outline="' + text + '"]')
        .first()
        .boundingBox({ timeout: 150 })
        .catch(() => null);
      const current = await card(b, text).boundingBox();
      return (
        ghost &&
        current &&
        Math.abs(current.x - previous.x - dx) < 1 &&
        Math.abs(current.y - previous.y - dy) < 1 &&
        Math.abs(ghost.x - current.x) < 1 &&
        Math.abs(ghost.y - current.y) < 1
      );
    }, "moving peer card and matching outline");
    assert.deepEqual(point((await inspect(b))[text]), point(before[text]));
  }
  const released = offset(before[text], -65, 9);
  await a.mouse.up();
  await converge({ [text]: released });
  report("live-preview", { samples: 2, position: point(released) });

  // The camera is private. A pan moves only the local viewport. The multi-
  // selection then moves both cards as one gesture and one undo step.
  const a0 = await card(a, text).boundingBox(),
    b0 = await card(b, text).boundingBox();
  await a.mouse.move(655, 740);
  await a.mouse.down({ button: "middle" });
  await a.mouse.move(682, 720, { steps: 6 });
  await a.mouse.up({ button: "middle" });
  await waitFor(
    async () => Math.abs((await card(a, text).boundingBox()).x - a0.x - 27) < 1,
    "middle-button pan",
  );
  assert.deepEqual(await card(b, text).boundingBox(), b0);
  const click = async (id) => {
    const r = await card(a, id).boundingBox();
    await a.mouse.click(r.x + 65, r.y + 65);
  };
  await click(text);
  await a.keyboard.down("Shift");
  await click(ref);
  await a.keyboard.up("Shift");
  await move(a, text, 24, -12, 6);
  await converge({
    [text]: offset(released, 24, -12),
    [ref]: offset(before[ref], 24, -12),
  });
  await a.keyboard.press("ControlOrMeta+z");
  await converge({ [text]: released, [ref]: before[ref] });
  report("private-camera-multi-select", { nodes: 2 });
  await a.mouse.click(430, 735);
  await a.getByRole("button", { name: "添加图片节点", exact: true }).click();
  await a.mouse.move(900, 650);
  const image = await waitFor(async () => {
    const [left, right] = await world();
    return Object.keys(left).find(
      (id) => left[id].title.startsWith("图片节点") && right[id],
    );
  }, "new image visible on both pages");
  const original = (await inspect(a))[image];
  const button = (id, name) =>
    card(a, id).getByRole("button", { name, exact: true });
  async function drag(from, to) {
    const handle = await from.boundingBox({ timeout: 3500 });
    const px = handle.x + handle.width / 2,
      py = handle.y + handle.height / 2;
    const target =
      typeof to.x === "number" ? to : await to.boundingBox({ timeout: 3500 });
    await a.mouse.move(px, py);
    await a.mouse.down();
    await a.mouse.move(
      target.width ? target.x + target.width / 2 : px + target.x,
      target.width ? target.y + target.height / 2 : py + target.y,
      { steps: 14 },
    );
    await a.mouse.up();
  }
  const checkSize = async (w) => {
    await waitFor(
      async () =>
        (await world()).every(
          (g) => Math.abs(g[image]?.w - w) < 1 && Math.abs(g[image].h - w) < 1,
        ),
      "matching size " + w,
    );
    await both(saved);
  };
  await click(image);
  await drag(button(image, "调整节点大小：左上角"), { x: -40, y: -21 });
  await checkSize(original.w + 40);
  await a.keyboard.press("ControlOrMeta+z");
  await checkSize(original.w);
  await a.keyboard.press("ControlOrMeta+Shift+z");
  await checkSize(original.w + 40);
  // Creating a card outside the visible frame centers the camera on it.
  await a.keyboard.press("Shift+Digit1");
  await waitFor(async () => {
    const from = await button(ref, "连接输出节点").boundingBox();
    const to = await button(image, "连接输入节点").boundingBox();
    return (
      from && to && from.x + from.width < a.viewportSize().width && to.x > 65
    );
  }, "both ports inside the viewport");
  await click(ref);
  const edges = async (count) => {
    await waitFor(
      async () =>
        (
          await both(({ page }) =>
            page.locator("[data-canvas-edge-id]").count(),
          )
        ).every((n) => n === count),
      "binding count " + count,
    );
    await both(saved);
  };
  await drag(button(ref, "连接输出节点"), button(image, "连接输入节点"));
  await edges(1);
  await a.keyboard.press("ControlOrMeta+z");
  await edges(0);
  await a.keyboard.press("ControlOrMeta+Shift+z");
  await edges(1);
  report("resize-and-binding", { width: original.w + 40, edges: 1 });

  // The path on the other account must follow the moving card before the
  // commit, including all intermediate points of the preview animation.
  await both(({ page }) => traceBinding(page, ref));
  const r = await card(a, ref).boundingBox();
  const px = r.x + 65,
    py = r.y + 60;
  await a.mouse.move(px, py);
  await a.mouse.down();
  for (const dx of [52, 88, 0]) {
    await a.mouse.move(px + dx, py + dx / 2, { steps: 6 });
    await delay(360);
  }
  await a.mouse.up();
  await converge({ [ref]: before[ref] });
  const binding = await both(({ page }) =>
    page.evaluate(() => window.finishBindingTrace()),
  );
  assert.ok(binding[1].remote > 5, JSON.stringify(binding));
  for (const sample of binding) {
    assert.ok(
      sample.frames > 5 && sample.pathError < 1 && sample.outlineError < 1,
      JSON.stringify(binding),
    );
  }
  report("live-binding", { binding });

  await both(async ({ page }, i) => {
    await card(page, text).dblclick({
      position: { x: 65, y: 40 },
      timeout: 4000,
    });
    await page
      .getByRole("textbox", { name: "文本节点内容" })
      .waitFor({ timeout: 3500 });
    assert.ok(
      await page
        .getByRole("textbox", { name: "文本节点内容" })
        .evaluate((el) => el === document.activeElement),
      "first keystroke must target the editor",
    );
    await page.keyboard.press(i ? "End" : "Home");
  });
  await both(({ page }, i) =>
    page.keyboard.insertText(i ? "【乙】" : "【甲】"),
  );
  async function concurrentText() {
    await waitFor(async () => {
      const [left, right] = await both(({ page }) =>
        card(page, text).innerText(),
      );
      const content = (v) => v.slice(v.indexOf("同段富文本"));
      return (
        content(left) === content(right) &&
        ["【甲】", "【乙】", "中文", "🌏"].every(
          (token) => left.includes(token) && right.includes(token),
        )
      );
    }, "both text edits and original unicode");
  }
  await concurrentText();
  await both(async ({ page }) => {
    await page.keyboard.press("Escape");
    await page.mouse.click(355, 730);
  });
  await both(saved);
  await reload();
  await concurrentText();
  await edges(1);
  await checkSize(original.w + 40);
  report("concurrent-rich-text", { reloaded: true });

  // Grab the new card as soon as it appears, while the menu is animating
  // out and the initial create still has no durable receipt.
  Object.assign(clients[0].link, { delay: 285, jitter: 35 });
  const beforeCreate = clients[0].link.accepted;
  await a.getByRole("button", { name: "3D", exact: true }).click();
  await a
    .getByText(/导演台/)
    .first()
    .click({ timeout: 3500 });
  const director = await a
    .locator('[data-node-type="director"]')
    .first()
    .getAttribute("data-node-id", { timeout: 5000 });
  assert.ok(director);
  const init = (await inspect(a))[director];
  await trace(a, director);
  for (let i = 0; i < 12; i++) {
    const sign = i % 2 ? 1 : -1;
    await move(a, director, sign * 26, sign * 6);
    if (i === 1) assert.equal(clients[0].link.accepted, beforeCreate);
  }
  await converge({ [director]: init });
  report("create-and-drag", await finishTrace(a, 12));
  await trace(a, director);
  await move(a, director, 5, 0, 2);
  await a.mouse.down({ clickCount: 2 });
  await a.mouse.up({ clickCount: 2 });
  const end = offset(init, 5, 0);
  await converge({ [director]: end });
  await delay(300);
  report("director-click", {
    ...(await finishTrace(a, 2)),
    position: point(end),
  });
  // The director was placed to the left of the visible work area. Fit the
  // whole document on each private camera before checking virtualized cards.
  await both(({ page }) => page.keyboard.press("Shift+Digit1"));
  await converge({ [director]: end, [text]: released, [ref]: before[ref] });
  await reload();
  await both(({ page }) => page.keyboard.press("Shift+Digit1"));
  await converge({ [director]: end, [text]: released, [ref]: before[ref] });
}
