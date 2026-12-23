import { MessageType } from "@hocuspocus/provider";
import { createDecoder, readVarUint, readVarString } from "lib0/decoding";
// Only for the loopback Go browserqa fixture. All frames go to the actual
// authenticated socket. Network shaping here never fabricates an ACK or edit.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";

export function readMessage(data) {
  if (!Buffer.isBuffer(data)) return JSON.parse(data);
  if (data.length === 1) return {};
  const decoder = createDecoder(data);
  readVarString(decoder); // Provider document name.
  if (readVarUint(decoder) !== MessageType.Stateless) return {};
  return JSON.parse(readVarString(decoder));
}

export async function fixture(path) {
  const info = JSON.parse(await readFile(path, "utf8"));
  const url = new URL(info.url);
  assert.equal(url.protocol, "http:");
  assert.ok(["127.0.0.1", "localhost", "[::1]"].includes(url.hostname));
  assert.equal(url.pathname, "/canvas");
  assert.equal(url.searchParams.get("canvas_id"), info.canvasID);
  assert.equal(url.searchParams.get("project_id"), info.projectID);
  assert.equal(new Set(info.actors).size, 2);
  for (const value of [
    ...info.actors,
    info.scopeID,
    info.nodeID,
    info.teamID,
    info.canvasID,
    info.projectID,
  ]) {
    assert.match(value, /^[a-f0-9-]{36}$/);
  }
  url.searchParams.set("scope_id", info.scopeID);
  return { ...info, url };
}

export async function waitFor(check, label, timeout = 15000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    const value = await check();
    if (value) return value;
    await delay(50);
  }
  throw new Error("Timed out waiting for " + label);
}

async function shapeNetwork(page, info) {
  const link = {
    delay: 0,
    jitter: 0,
    joins: 0,
    actor: null,
    ready: false,
    roomAccess: [],
    cutAfterCommit: false,
    cuts: 0,
    offlineUntil: 0,
    submitted: 0,
    accepted: 0,
    rejected: [],
    acknowledgments: 0,
    sent: [],
    errors: [],
    pending: new Set(),
  };
  let seed = 123;
  page.on("pageerror", (error) => link.errors.push(error.message));
  await page.routeWebSocket(
    new RegExp("/canvases/" + info.canvasID + "/live(?:\\?|$)"),
    (socket) => {
      if (Date.now() < link.offlineUntil) {
        void socket.close({ code: 1001 });
        return;
      }
      link.pending.clear();
      const server = socket.connectToServer();
      link.joins++;
      link.ready = false;
      let closed = false;
      const timers = new Set();
      function close() {
        if (closed) return;
        closed = true;
        for (const timer of timers) clearTimeout(timer);
        for (const endpoint of [socket, server])
          void endpoint.close({ code: 1001 }).catch(() => {});
      }
      for (const [source, destination, out] of [
        [socket, server, true],
        [server, socket, false],
      ]) {
        const queue = [];
        let running = false;
        // A WebSocket is an ordered stream. A shorter subsequent delay never
        // overtakes a queued frame, even when timers run late under load.
        function deliver() {
          while (!closed && queue.length) {
            const { data, when, message } = queue[0];
            if (when > Date.now()) {
              const timer = setTimeout(() => {
                timers.delete(timer);
                deliver();
              }, when - Date.now());
              timers.add(timer);
              return;
            }
            queue.shift();
            if (!out) {
              if (
                message.type === "yjs_snapshot" ||
                message.type === "yjs_resume"
              ) {
                link.actor = message.actor_id;
                link.ready = true;
              }
              const permissions =
                message.yjs_state?.document?.permissions ?? message.permissions;
              if (permissions) {
                const mode = permissions.write ? "edit" : "view";
                if (link.roomAccess.at(-1) !== mode) link.roomAccess.push(mode);
              }
              if (message.type === "yjs_ack") {
                link.acknowledgments++;
                link.pending.delete(
                  message.op_id ?? message.yjs_receipt?.updateId,
                );
                if (message.yjs_receipt?.status === "accepted") link.accepted++;
                else link.rejected.push(message.yjs_receipt?.code);
              }
            }
            destination.send(data);
          }
          running = false;
        }
        source.onMessage((data) => {
          const message = readMessage(data);
          if (process.env.DEBUG_CANVAS)
            console.error(
              out ? "OUT" : "IN",
              message.type,
              message.code,
              link.ready,
              link.pending.size,
            );

          if (out) {
            link.sent.push(Date.now());
            if (message.type === "yjs_submit") {
              link.submitted++;
              link.pending.add(message.op_id);
            }
          } else if (
            link.cutAfterCommit &&
            message.type === "yjs_ack" &&
            message.yjs_receipt?.status === "accepted"
          ) {
            // The write is durable. Lose its receipt and all undelivered data.
            link.cutAfterCommit = false;
            link.cuts++;
            link.offlineUntil = Date.now() + 650;
            close();
            return;
          }
          seed = (seed * 48271) % 2147483647;
          const ms =
            link.delay +
            Math.round(((seed / 2147483647) * 2 - 1) * link.jitter);
          queue.push({ data, when: Date.now() + Math.max(0, ms), message });
          if (!running) {
            running = true;
            deliver();
          }
        });
        source.onClose(close);
      }
    },
  );
  return link;
}

export const selector = (id) => '[data-node-id="' + id + '"][data-node-type]';
export const card = (p, id) => p.locator(selector(id)).first();
export async function inspect(page) {
  return page.evaluate(() =>
    Object.fromEntries(
      [
        ...document.querySelectorAll(
          ".canvas-card-frame [data-node-id][data-node-type]",
        ),
      ].map((node) => {
        const shape = node.closest(".canvas-card-frame");
        const matrix = new DOMMatrixReadOnly(shape.style.transform);

        return [
          node.dataset.nodeId,
          {
            title: node.getAttribute("aria-label"),
            x: matrix.e,
            y: matrix.f,
            w: node.offsetWidth,
            h: node.offsetHeight,
          },
        ];
      }),
    ),
  );
}

export async function saved(client) {
  const connected =
    process.env.CANVAS_PRODUCTION_PAGE === "1"
      ? client.page.locator('[data-canvas-sync="synced"]')
      : client.page.locator('[data-canvas-connection="connected"]');
  await connected.first().waitFor({ state: "attached", timeout: 15000 });
  await waitFor(
    () => client.link.ready && client.link.pending.size === 0,
    "Yjs acknowledgments",
  );
}

export async function openClient(browser, info, index, options = {}) {
  const context = await browser.newContext({
    viewport: { width: 1500, height: 900 },
    ...options,
  });
  const page = await context.newPage();
  const login = await context.request.get(
    new URL("/api/__qa/login/" + (index ? "b" : "a"), info.url).href,
    { maxRedirects: 0 },
  );
  assert.equal(login.status(), 303);
  const client = {
    page,
    actor: info.actors[index],
    link: await shapeNetwork(page, info),
  };
  await load(client, info);
  assert.equal(client.link.actor, info.actors[index]);
  return client;
}

export function fixtureUrl(info, actor) {
  if (process.env.CANVAS_PRODUCTION_PAGE === "1") return new URL(info.url);
  const target = new URL("/tests/browser/canvas.html", info.url);
  target.search = new URLSearchParams({
    project: info.projectID,
    canvas: info.canvasID,
    space: info.scopeID,
    actor: actor,
  }).toString();
  if (info.sdk) target.searchParams.set("sdk", "1");
  return target;
}
export async function load(client, info) {
  client.link.ready = false;
  const target = fixtureUrl(info, client.actor);
  await client.page.goto(target.href, {
    waitUntil: "domcontentloaded",
    timeout: 60000,
  });
  await card(client.page, info.nodeID).waitFor({ timeout: 20000 });
  await saved(client);
}

export async function move(page, id, dx, dy, steps = 3) {
  const box = await card(page, id).boundingBox({ timeout: 4000 });
  assert.ok(box);
  const x = Math.round(box.x + Math.min(145, box.width * 0.5)),
    y = Math.round(box.y + box.height * 0.6);
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + dx, y + dy, { steps });
  await page.mouse.up();
}

// Measure painted screen positions, including transient frames *between*
// releases and the next press. Persistent comparisons use world coordinates.
export async function trace(page, id) {
  await page.evaluate((css) => {
    const controller = new AbortController();
    let active = null,
      expected = null,
      previous,
      held = false,
      firstFrame;
    const samples = {
      releases: 0,
      missed: 0,
      detached: 0,
      corrections: 0,
      frames: 0,
      gaps: [],
      maxError: 0,
    };
    const tasks = [];
    const observer = new PerformanceObserver((list) => {
      tasks.push(...list.getEntries().map((e) => Math.round(e.duration)));
    });
    observer.observe({ type: "longtask" });
    const rect = () => document.querySelector(css)?.getBoundingClientRect();
    const check = () => {
      if (!expected) return;
      const r = rect();
      if (!r) {
        samples.detached++;
        return;
      }
      const error = Math.max(
        Math.abs(r.x - expected.x),
        Math.abs(r.y - expected.y),
      );
      samples.maxError = Math.max(error, samples.maxError);
      if (error > 1) {
        samples.missed++;
        if (firstFrame === false) samples.corrections++;
      } else firstFrame = false;
    };
    const opts = { capture: true, signal: controller.signal };
    addEventListener(
      "pointerdown",
      (e) => {
        check();
        expected = null;
        const r = rect();
        active = { ox: r.x - e.clientX, oy: r.y - e.clientY };
      },
      opts,
    );
    addEventListener(
      "pointerup",
      (e) => {
        if (!active) return;
        samples.releases++;
        expected = { x: e.clientX + active.ox, y: e.clientY + active.oy };
        firstFrame = true;
        active = null;
      },
      opts,
    );
    function frame() {
      if (controller.signal.aborted) return;
      const now = performance.now();
      samples.frames++;
      if (previous && (active || held)) samples.gaps.push(now - previous);
      previous = now;
      held = !!active;
      check();
      requestAnimationFrame(frame);
    }
    requestAnimationFrame(frame);
    window.finishDragTrace = () => {
      check();
      controller.abort();
      observer.disconnect();
      samples.gaps.sort((a, b) => a - b);
      const { gaps, ...stats } = samples;
      return {
        ...stats,
        longTasksMs: tasks,
        p95Ms: +(gaps[Math.floor(gaps.length * 0.95)] ?? 0).toFixed(1),
        maxMs: +(gaps.at(-1) ?? 0).toFixed(1),
      };
    };
  }, selector(id));
}

export async function finishTrace(page, count) {
  const stats = await page.evaluate(() => window.finishDragTrace());
  assert.equal(stats.releases, count);
  assert.equal(stats.detached, 0);
  assert.equal(stats.missed, 0, JSON.stringify(stats));
  return stats;
}

// Sample the actual painted path in CSS pixels. Camera, zoom and endpoint
// direction may differ across participants.
export async function traceBinding(page, id) {
  await page.evaluate((source) => {
    const edge = document.querySelector("[data-canvas-edge-id] path");
    const card = document.querySelector(
      '[data-node-type][data-node-id="' + source + '"]',
    );
    let frameId;
    const result = { frames: 0, remote: 0, pathError: 0, outlineError: 0 };
    function frame() {
      if (!edge?.isConnected || !card?.isConnected) return;
      const rect = card.getBoundingClientRect();
      const start = edge
        .getPointAtLength(0)
        .matrixTransform(edge.getScreenCTM());
      result.frames++;
      result.pathError = Math.max(
        result.pathError,
        Math.abs(start.x - rect.right),
        Math.abs(start.y - (rect.top + rect.height / 2)),
      );
      const outline = document
        .querySelector('[data-canvas-peer-outline="' + source + '"]')
        ?.getBoundingClientRect();
      if (outline && card.closest("[data-peer-preview]")) {
        result.remote++;
        result.outlineError = Math.max(
          result.outlineError,
          Math.abs(rect.right - outline.right),
          Math.abs(rect.y - outline.y),
        );
      }
      frameId = requestAnimationFrame(frame);
    }
    frame();
    window.finishBindingTrace = () => {
      cancelAnimationFrame(frameId);
      return result;
    };
  }, id);
}
