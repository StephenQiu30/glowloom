import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import assert from "node:assert/strict";

const [chromium, start] = process.argv.slice(2);
const origin = new URL(start).origin;
const profile = await mkdtemp(join(tmpdir(), "glowloom-canvas-browser-"));
const chrome = spawn(
  chromium,
  [
    "--headless",
    "--remote-debugging-port=0",
    `--user-data-dir=${profile}`,
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-background-networking",
    "--disable-extensions",
    "about:blank",
  ],
  { stdio: "ignore" },
);

async function waitFor(check, description) {
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    const value = await check();
    if (value) return value;
    await delay(100);
  }
  throw new Error(`Timed out waiting for ${description}`);
}

let socket;
const browserErrors = [];
try {
  const endpoint = await waitFor(async () => {
    try {
      const [port] = (
        await readFile(join(profile, "DevToolsActivePort"), "utf8")
      ).split("\n");
      return port;
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
      return undefined;
    }
  }, "Chrome");
  const list = await fetch(`http://127.0.0.1:${endpoint}/json/list`).then(
    (res) => res.json(),
  );
  socket = new WebSocket(
    list.find(({ type }) => type === "page").webSocketDebuggerUrl,
  );
  await once(socket, "open");
  let sequence = 0;
  const calls = new Map();
  socket.addEventListener("message", ({ data }) => {
    const message = JSON.parse(data);
    if (message.method === "Runtime.exceptionThrown") {
      const exception = message.params.exceptionDetails;
      browserErrors.push(exception.exception?.description ?? exception.text);
    }
    if (
      message.method === "Log.entryAdded" &&
      message.params.entry.level === "error"
    ) {
      browserErrors.push(message.params.entry.text);
    }
    const caller = calls.get(message.id);
    if (!caller) return;
    calls.delete(message.id);
    if (message.error) caller.reject(new Error(message.error.message));
    else caller.resolve(message.result);
  });
  const request = (method, params) =>
    new Promise((resolve, reject) => {
      const id = ++sequence;
      calls.set(id, { resolve, reject });
      socket.send(JSON.stringify({ id, method, params }));
    });
  const evaluate = async (expression) => {
    const result = await request("Runtime.evaluate", {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    assert.ifError(result.exceptionDetails);
    return result.result.value;
  };
  await request("Runtime.enable");
  await request("Log.enable");
  await request("Page.navigate", { url: start });
  await waitFor(
    () =>
      evaluate(
        'document.querySelector("[data-canvas-connection]")?.dataset.canvasConnection === "connected"',
      ),
    "the production Canvas transport to connect",
  );
  const locationAllowed = await evaluate(`(async () => {
    const scope = new URLSearchParams(location.search);
    const response = await fetch("/api/canvas-locations/" + scope.get("canvas"));
    if (!response.ok) return false;
    const target = await response.json();
    return target.canvas_id === scope.get("canvas") &&
      target.project_id === scope.get("project") && target.scope_id === scope.get("space");
  })()`);
  assert.equal(
    locationAllowed,
    true,
    "the Canvas service should locate the published project",
  );
  const result = await evaluate(
    `fetch(${JSON.stringify(origin + "/__canvas-browser/commit")}, { method: "POST" }).then(async (res) => ({status: res.status, body: await res.text()}))`,
  );
  assert.equal(result.status, 204, result.body);
  await waitFor(
    () => evaluate('document.body.innerText.includes("浏览器实时验收节点")'),
    "the editor to render the committed node",
  );
  const oldTimeOrigin = await evaluate("performance.timeOrigin");
  await request("Page.reload");
  await waitFor(
    () =>
      evaluate(
        `performance.timeOrigin !== ${oldTimeOrigin} && document.body?.innerText.includes("浏览器实时验收节点")`,
      ),
    "the editor to restore the same node on reload",
  );
  process.stdout.write(
    "Chrome received the Yjs delta and restored the rendered node on reload.\n",
  );
} catch (error) {
  if (browserErrors.length)
    process.stderr.write(browserErrors.slice(0, 8).join("\n") + "\n");
  throw error;
} finally {
  socket?.close();
  if (chrome.exitCode === null) {
    chrome.kill();
    await once(chrome, "exit");
  }
  await rm(profile, {
    recursive: true,
    force: true,
    maxRetries: 6,
    retryDelay: 150,
  });
}
