import assert from "node:assert/strict";
import { createServer, request } from "node:http";
import { connect } from "node:net";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import { chromium } from "playwright";
import {
  fixture,
  fixtureUrl,
  readMessage,
  card,
  move,
  inspect,
  trace,
  finishTrace,
  waitFor,
} from "./yjs-session.mjs";
const info = await fixture(process.argv[2]);
const browser = await chromium.launch({
  channel: process.env.PLAYWRIGHT_CHANNEL ?? "chrome",
});
// Exercise Chromium's native WebSocket, including compression, transport
// failure and reconnect. After the upgrade request, only opaque TCP bytes pass through the delay queue.
// This local proxy accepts just the fixture origin and dies with the test.
const relays = [];
async function relay() {
  const upstream = info.url,
    path = "/canvases/" + info.canvasID + "/live",
    connections = new Set();
  const stats = { lag: 0, kbps: 0, offlineUntil: 0, opened: 0, bytes: [0, 0] };
  const http = createServer((req, res) => {
    const target = URL.parse(req.url, upstream);
    if (
      target?.origin !== upstream.origin ||
      req.headers.host !== upstream.host
    ) {
      res.writeHead(403).end();
      return;
    }
    const req2 = request(
      target,
      { headers: req.headers, method: req.method },
      (resp) => {
        res.writeHead(resp.statusCode, resp.headers);
        resp.pipe(res);
      },
    );
    req2.on("error", () => res.destroy());
    req.pipe(req2);
  });
  let seed = 7;
  function pipe(source, dest, i) {
    // Independent per-direction transmission time. Preserve FIFO even when a
    // later chunk samples a shorter delay. kbps is bits per millisecond.
    let clock = 0;
    const queue = [];
    let timer;
    function flush() {
      while (!dest.destroyed && queue.length) {
        const { at, buf } = queue[0];
        if (at > Date.now()) {
          timer = setTimeout(flush, at - Date.now());
          return;
        }
        queue.shift();
        stats.bytes[i] += buf.length;
        dest.write(buf);
      }
    }
    source.on("data", (buf) => {
      seed = (seed * 48271) % 2147483647;
      const jitter = stats.lag
        ? Math.round((seed / 2147483647 - 0.5) * 100)
        : 0;
      clock =
        Math.max(clock, Date.now() + stats.lag + jitter) +
        (stats.kbps ? Math.ceil((buf.length * 8) / stats.kbps) : 0);
      queue.push({ at: clock, buf });
      if (queue.length === 1) flush();
    });
    source.on("close", () => clearTimeout(timer));
  }
  http.on("connect", (req, socket, head) => {
    if (req.url !== upstream.host) {
      socket.destroy();
      return;
    }
    const server = connect({
      host: upstream.hostname.replace(/^\[|\]$/g, ""),
      port: +upstream.port || 80,
    });

    const close = () => {
      connections.delete(socket);
      socket.destroy();
      server.destroy();
    };
    for (const s of [socket, server]) {
      s.on("close", close);
      s.on("error", close);
    }
    server.on("connect", () => {
      socket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      // Only shape the Canvas upgrade. Cutting Vite's development socket
      // would force a full navigation in the middle of the drag.
      let header = head;
      function classify(chunk) {
        header = Buffer.concat([header, chunk]);
        const end = header.indexOf("\r\n");
        if (end < 0) {
          if (header.length > 8192) close();
          return;
        }
        socket.off("data", classify);
        if (!header.toString("ascii", 0, end).includes(path)) {
          server.write(header);
          socket.pipe(server).pipe(socket);
          return;
        }
        if (Date.now() < stats.offlineUntil) {
          close();
          return;
        }
        stats.opened++;
        connections.add(socket);
        server.write(header);
        pipe(socket, server, 0);
        pipe(server, socket, 1);
      }
      socket.on("data", classify);
      if (head.length) classify(Buffer.alloc(0));
    });
  });
  http.listen(0, "127.0.0.1");
  await once(http, "listening");
  const proxy = {
    server: "http://127.0.0.1:" + http.address().port,
    bypass: "<-loopback>",
  };
  const cut = (ms) => {
    stats.offlineUntil = Date.now() + ms;
    for (const s of connections) s.destroy();
  };
  relays.push(() => {
    cut(100);
    http.closeAllConnections();
    http.close();
  });
  return { proxy, stats, cut, path };
}
async function open(index, firstRemoteMove, coldKbps = 0) {
  const { proxy, stats, cut, path } = await relay();
  const context = await browser.newContext({
    viewport: { width: 1500, height: 900 },
    proxy,
  });
  const page = await context.newPage();
  const response = await context.request.get(
    new URL("/api/__qa/login/" + (index ? "b" : "a"), info.url).href,
    { maxRedirects: 0 },
  );
  assert.equal(response.status(), 303);
  const state = {
    joins: 0,
    ack: 0,
    deltas: 0,
    actor: null,
    ready: false,
    errors: [],
    rtt: [],

    hydration: [],
    historyReads: 0,
    downloads: 0,
    resumes: 0,
    binary: 0,
  };

  page.on("pageerror", (err) => state.errors.push(err.message));
  page.on("websocket", (ws) => {
    if (!ws.url().includes(path)) return;
    state.joins++;
    state.ready = false;
    const sent = new Map();
    ws.on("framesent", ({ payload }) => {
      const message = readMessage(payload);
      if (message.type === "yjs_submit" || message.type === "yjs_resolve") {
        sent.set(message.op_id, Date.now());
      }
      if (message.type === "yjs_version") state.historyReads++;
    });
    ws.on("framereceived", ({ payload }) => {
      const message = readMessage(payload);
      if (Buffer.isBuffer(payload) && message.type === "yjs_snapshot")
        state.binary++;
      if (message.type === "yjs_delta") state.deltas++;
      if (
        firstRemoteMove &&
        message.yjs_delta?.updates?.some(
          (u) =>
            u.positions?.some((p) => p.id === info.nodeID) ||
            u.document?.nodes?.some((node) => node.id === info.nodeID),
        )
      ) {
        firstRemoteMove();
        firstRemoteMove = null;
      }
      if (message.type === "yjs_resume") {
        state.ready = true;
        state.actor = message.actor_id;
        state.resumes++;
        state.resumedAt = Date.now();
      }
      if (message.type === "yjs_snapshot") {
        state.actor = message.actor_id;
        state.ready = true;
        state.downloads++;
        state.hydration.push({
          at: Date.now(),
          bytes: Buffer.byteLength(payload),
        });
      }
      if (
        message.type === "yjs_ack" &&
        message.yjs_receipt?.status === "accepted"
      ) {
        state.ack++;
        if (sent.has(message.op_id))
          state.rtt.push(Date.now() - sent.get(message.op_id));
      }
    });
    ws.on("close", () => (state.ready = false));
  });
  const reload = async (onVisible) => {
    state.ready = false;
    await page.goto(fixtureUrl(info, info.actors[index]).href, {
      waitUntil: "domcontentloaded",
    });
    await card(page, info.nodeID).waitFor({
      timeout: onVisible ? 65000 : 22000,
    });
    if (onVisible) await onVisible();
    await waitFor(
      () => state.ready,
      "snapshot via raw TCP",
      coldKbps ? 150000 : 15000,
    );
    assert.equal(state.actor, info.actors[index]);
  };
  if (coldKbps) {
    Object.assign(stats, { lag: 320, kbps: coldKbps });
    const id = info.nodeID;
    const started = Date.now();
    let target, visibleMs;
    await reload(async () => {
      visibleMs = Date.now() - started;

      const { x, y } = (await inspect(page))[id];
      target = { x: x + 30, y: y + 5 };
      await trace(page, id);
      for (let i = 0; i < 17; i++)
        await move(page, id, i % 2 ? -12 : 14, i % 2 ? -5 : 5, 1);
    });
    const matches = async () => {
      const { x, y } = (await inspect(page))[id];
      return x === target.x && y === target.y;
    };
    await waitFor(async () => state.ack > 0 && (await matches()), "early drag");
    await delay(800);
    assert.equal(state.joins, 1);
    assert.equal(state.downloads, 1);
    assert.equal(state.binary, 1);
    assert.deepEqual(state.errors, []);
    const sample = {
      name: "cold-drag",
      kbps: coldKbps,
      visibleMs,
      snapshotMs: state.hydration[0].at - started,
      receivedBytes: stats.bytes[1],
      ...(await finishTrace(page, 17)),
    };
    stats.lag = stats.kbps = 0;
    await reload();
    assert.ok(await matches(), "reloaded early destination");
    console.log(JSON.stringify({ ...sample, reloaded: true }));
  } else await reload();
  assert.ok(stats.opened && stats.bytes[0] && stats.bytes[1]);
  return { page, state, stats, cut, reload };
}

// 64 releases end at the old confirmed coordinates during the outage.
// 113 span the rejoin and finish at a new destination. The other account
// moves a different card so that returning to the old snapshot cannot pass.
async function exercise(count, emptyRoom = false) {
  const alice = await open(0);
  let interruptedAt, receiptsAtCut;
  const bob = await open(1, () => {
    // Bob proves the first move was accepted before Alice loses its ACK.
    interruptedAt = Date.now();
    receiptsAtCut = alice.state.ack;
    alice.cut(1800);
    // When the last subscriber leaves, the room and its clocks expire.
    if (emptyRoom) bob.cut(1800);
    bob.stats.lag = 240;
  });
  const clients = [alice, bob];
  const both = (fn) => Promise.all(clients.map(fn));
  const graph = await inspect(alice.page);
  const ids = [
    info.nodeID,
    Object.keys(graph).find((id) => graph[id].title.endsWith("参考甲")),
  ];
  assert.ok(ids[1]);
  const target = {};
  await both(async ({ page, stats }, i) => {
    Object.assign(stats, { lag: i ? 0 : 320, kbps: 256 });
    await trace(page, ids[i]);
  });
  await both(async ({ page }, i) => {
    if (i) await waitFor(() => interruptedAt, "first accepted move", 5000);
    const id = ids[i];
    let { x, y } = graph[id];
    for (let j = 0; j < (i ? 65 : count); j++) {
      const sign = j % 4 < 2 ? 1 : -1,
        dx = (i ? -1 : 1) * 24 * sign,
        dy = sign * 6;
      await move(page, id, dx, dy, 2);
      x += dx;
      y += dy;
    }
    target[id] = { x, y };
  });
  assert.equal(receiptsAtCut, 0);
  const matches = async () =>
    (
      await both(async ({ page }) => {
        const nodes = await inspect(page);
        return ids.every(
          (id) =>
            nodes[id]?.x === target[id].x && nodes[id]?.y === target[id].y,
        );
      })
    ).every(Boolean);
  await both(({ state }) =>
    waitFor(
      () => state.ready && state.ack > 0,
      "connected and accepted",
      30000,
    ),
  );
  await waitFor(matches, "both TCP peers converge", 25000);
  await both(({ page }) =>
    process.env.CANVAS_PRODUCTION_PAGE === "1"
      ? page
          .getByText("已保存", { exact: true })
          .first()
          .waitFor({ timeout: 30000 })
      : page
          .locator(
            '[data-canvas-connection="connected"][data-canvas-dirty="false"]',
          )
          .waitFor({ timeout: 30000 }),
  );
  const results = await both(async ({ page, stats, state }, i) => {
    assert.deepEqual(state.errors, []);
    assert.ok(state.ack && state.deltas);
    assert.equal(state.downloads, 1);
    assert.equal(state.resumes, i && !emptyRoom ? 0 : 1);
    // One version read can verify a lost receipt behind a newer peer head.
    assert.ok(state.historyReads <= 1);
    assert.ok(
      state.rtt.some((ms) => ms >= stats.lag * 2 - 105),
      JSON.stringify({ i, state }),
    );
    stats.kbps = stats.lag = 0;
    return {
      ack: state.ack,
      deltas: state.deltas,
      rttMs: state.rtt,
      ...(await finishTrace(page, i ? 65 : count)),
    };
  });
  const scene = alice.state.hydration.at(-1);
  const snapshots = alice.state.downloads;
  const resumes = alice.state.resumes;
  assert.equal(alice.state.downloads, 1);
  assert.equal(bob.state.downloads, 1);
  await both((c) => c.reload());
  await waitFor(matches, "reloaded TCP peers");
  console.log(
    JSON.stringify({
      name: emptyRoom ? "tcp-empty-room" : "tcp-reconnect",
      count,
      results,
      positions: ids.map((id) => target[id]),
      snapshots,
      resumes,
      sceneBytes: scene.bytes,
      reconnectMs: alice.state.resumedAt - interruptedAt,
      reloaded: true,
    }),
  );
  await both((c) => c.page.context().close());
}
try {
  const cold = process.argv[3]?.match(/^--cold=(128|256)$/);
  if (cold) {
    assert.equal(info.nodeCount, 2000);
    await open(0, undefined, Number(cold[1]));
  } else if (process.argv[3] === "--empty-room") {
    await exercise(64, true);
  } else {
    assert.equal(process.argv[3], undefined);
    await exercise(64);
    await exercise(113);
  }
} finally {
  await browser.close();
  for (const close of relays) close();
}
