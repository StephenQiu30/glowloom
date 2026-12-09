import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import assert from "node:assert/strict";

const [chromium, start, mode] = process.argv.slice(2);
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
  if (mode === "product") {
    await waitFor(
      () =>
        evaluate(
          `location.origin === ${JSON.stringify(origin)} && !!document.body`,
        ),
      "the product application",
    );
    const login = await evaluate(`fetch("/api/sessions", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": crypto.randomUUID(),
      },
      body: JSON.stringify(${JSON.stringify({
        email: process.env.GLOWLOOM_TEST_CANVAS_PRODUCT_EMAIL,
        password: process.env.GLOWLOOM_TEST_CANVAS_PRODUCT_PASSWORD,
        persistent: false,
      })}),
    }).then(async (response) => ({
      status: response.status,
      code: response.ok ? undefined : (await response.json().catch(() => ({}))).code,
      csrf: response.ok ? (await response.json()).csrf_token : undefined,
    }))`);
    assert.equal(
      login.status,
      201,
      `product login: ${login.code ?? "unexpected status"}`,
    );
    // Reload so the application hydrates from the session just issued by Backend.
    await request("Page.navigate", { url: start });
    const label = JSON.stringify(process.env.GLOWLOOM_TEST_CANVAS_PRODUCT_NODE);
    const rendered = () =>
      evaluate(
        `location.pathname === "/canvas" && document.body?.innerText.includes(${label})`,
      );
    await waitFor(rendered, "the migrated document in the product Canvas");
    const previous = await evaluate("performance.timeOrigin");
    await request("Page.reload");
    await waitFor(
      async () =>
        (await evaluate("performance.timeOrigin")) !== previous &&
        (await rendered()),
      "the migrated document after reloading the product Canvas",
    );
    const management = await evaluate(`(async () => {
      const source = new URLSearchParams(location.search).get("canvas_id");
      const result = await fetch("/api/canvas-locations/" + source);
      if (!result.ok) throw new Error("Canvas location: " + result.status);
      const locationInfo = await result.json();
      const collection = "/api/projects/" + locationInfo.project_id + "/canvases";
      const headers = {
        "Content-Type": "application/json",
        "X-Creation-Scope": locationInfo.scope_id,
        "X-CSRF-Token": ${JSON.stringify(login.csrf)},
      };
      const send = async (url, method = "GET", body, key) => {
        const response = await fetch(url, {
          method,
          headers: key ? { ...headers, "Idempotency-Key": key } : headers,
          ...(body ? { body: JSON.stringify(body) } : {}),
        });
        return { status: response.status, body: await response.json() };
      };
      const createKey = crypto.randomUUID();
      const child = { name: "浏览器创建的子画布", scope: {} };
      const created = await send(collection, "POST", child, createKey);
      if (created.status !== 201) throw new Error("Canvas create: " + JSON.stringify(created));
      const replay = await send(collection, "POST", child, createKey);
      const id = created.body.id;
      const url = "/api/canvases/" + id;
      const list = await send(collection);
      const wrongScope = await fetch(url, {
        headers: { "X-Creation-Scope": crypto.randomUUID() },
      });
      const withoutCSRF = await fetch(url, {
        method: "DELETE",
        headers: { "Content-Type": "application/json", "X-Creation-Scope": locationInfo.scope_id,
          "Idempotency-Key": crypto.randomUUID() },
        body: JSON.stringify({ expected_revision: created.body.revision }),
      });
      const renamed = await send(url, "PATCH",
        { name: "浏览器重命名的子画布", expected_revision: created.body.revision }, crypto.randomUUID());
      if (renamed.status !== 200) throw new Error("Canvas rename: " + JSON.stringify(renamed));
      const read = await send(url);
      const deleteKey = crypto.randomUUID();
      const deletion = { expected_revision: read.body.revision };
      const deleted = await send(url, "DELETE", deletion, deleteKey);
      const deletionReplay = await send(url, "DELETE", deletion, deleteKey);
      const gone = await send(url);
      return {
        id,
        createReplay: replay.status === 201 && replay.body.id === id,
        listed: list.status === 200 && list.body.items.some((item) => item.id === id),
        hidWrongScope: wrongScope.status === 404,
        rejectedMissingCSRF: withoutCSRF.status === 403,
        renamed: read.status === 200 && read.body.name === "浏览器重命名的子画布",
        deleted: deleted.status === 200 && deleted.body.deleted && gone.status === 404,
        deleteReplay: deletionReplay.status === 200 && deletionReplay.body.id === id,
      };
    })()`);
    const { id, ...passed } = management;
    assert.deepEqual(passed, {
      createReplay: true,
      listed: true,
      hidWrongScope: true,
      rejectedMissingCSRF: true,
      renamed: true,
      deleted: true,
      deleteReplay: true,
    });
    process.stdout.write(`Product document lifecycle completed for ${id}.\n`);
    process.stdout.write(
      "The product Canvas loaded the migrated node and restored it after reload.\n",
    );
  } else {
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
  }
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
