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
    ...(mode === "product" ? ["--window-size=1440,900"] : []),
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
  if (mode !== "product") {
    await request("Page.enable");
    await request("Page.addScriptToEvaluateOnNewDocument", {
      source: `window.liveSockets = [];
        window.WebSocket = class extends WebSocket {
          constructor(...args) {
            super(...args);
            if (new URL(this.url).searchParams.get("hocuspocus") === "1")
              window.liveSockets.push(this);
          }
        };`,
    });
  }
  await request("Page.navigate", { url: start });
  if (mode === "product") {
    await waitFor(
      () =>
        evaluate(
          `location.origin === ${JSON.stringify(origin)} && !!document.body`,
        ),
      "the product application",
    );
    const login = (email, password) =>
      evaluate(`fetch("/api/sessions", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": crypto.randomUUID(),
      },
      body: JSON.stringify(${JSON.stringify({
        email,
        password,
        persistent: false,
      })}),
    }).then(async (response) => ({
      status: response.status,
      code: response.ok ? undefined : (await response.json().catch(() => ({}))).code,
      csrf: response.ok ? (await response.json()).csrf_token : undefined,
    }))`);
    const owner = await login(
      process.env.GLOWLOOM_TEST_CANVAS_PRODUCT_EMAIL,
      process.env.GLOWLOOM_TEST_CANVAS_PRODUCT_PASSWORD,
    );
    assert.equal(
      owner.status,
      201,
      `product login: ${owner.code ?? "unexpected status"}`,
    );
    const videoDoc = process.env.GLOWLOOM_TEST_VIDEO_DOCUMENT;
    if (videoDoc) {
      const prompt = '[contenteditable=true][aria-label="创作提示词"]';
      const node = '[aria-label="视频节点：视频回归"]';
      const click = async (selector) => {
        const position = await waitFor(
          () =>
            evaluate(
              `(()=>{const r=document.querySelector(${JSON.stringify(selector)})?.getBoundingClientRect();return r?.width && {x:r.x+r.width/2,y:r.y+r.height/2}})()`,
            ),
          selector,
        );
        for (const type of ["mouseMoved", "mousePressed", "mouseReleased"])
          await request("Input.dispatchMouseEvent", {
            type,
            ...position,
            button: "left",
            clickCount: 1,
          });
      };
      const press = async (name) =>
        waitFor(
          () =>
            evaluate(
              `(()=>{const b=[...document.querySelectorAll("button")].find(b=>b.textContent.trim()===${JSON.stringify(name)}&&!b.disabled);if(!b)return false;b.click();return true})()`,
            ),
          name,
        );
      await request("Page.navigate", {
        url: origin + "/canvas?canvas_id=" + videoDoc,
      });
      await waitFor(
        () =>
          evaluate(
            `!!document.querySelector('[data-canvas-sync="synced"]') && !!document.querySelector('${node}')`,
          ),
        "video editor ready",
      );
      await click(node);

      await click('button[aria-label="查看图片1详情"]');
      await press("移除");
      await press("移除参考及标签");

      await waitFor(
        () =>
          evaluate(
            `!document.body.innerText.includes("移除参考及标签") && !document.body.innerText.includes("已连接 1 项")`,
          ),
        "disconnect reference",
      );
      await click(prompt);
      await request("Input.insertText", { text: "镜头向前移动" });
      const persisted = () =>
        evaluate(
          `document.querySelector('${prompt}')?.innerText.includes("镜头向前移动") && !!document.querySelector('[data-canvas-sync="synced"]') && !document.body.innerText.includes("已连接 1 项")`,
        );
      await waitFor(persisted, "video prompt saved without the removed image");
      const previous = await evaluate("performance.timeOrigin");
      await request("Page.reload");
      await waitFor(
        async () => (await evaluate("performance.timeOrigin")) !== previous,
        "reload video document",
      );
      await waitFor(
        () =>
          evaluate(
            `!!document.querySelector('[data-canvas-sync="synced"]') && !!document.querySelector('${node}')`,
          ),
        "video editor ready",
      );
      await click(node);

      await waitFor(persisted, "video prompt persisted after reload");
      process.stdout.write(
        "Video prompt persisted without the removed image after reload.\n",
      );
    }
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
    await waitFor(
      () =>
        evaluate(`(() => {
          const summary = document.querySelector('button[aria-label^="节点统计"]');
          if (!summary) return false;
          summary.click();
          return true;
        })()`),
      "the Canvas node statistics menu",
    );
    await waitFor(
      () =>
        evaluate(`(() => {
          const information = [...document.querySelectorAll("button")].find(
            (button) => button.textContent.trim() === "查看项目信息",
          );
          if (!information) return false;
          information.click();
          return true;
        })()`),
      "the action to open the Canvas information dialog",
    );
    await waitFor(
      () =>
        evaluate(`[...document.querySelectorAll('[role="dialog"] dt')].some(
          (label) => label.textContent.trim() === "最新修改",
        )`),
      "metadata from the Canvas information dialog",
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
        "X-CSRF-Token": ${JSON.stringify(owner.csrf)},
      };
      const send = async (url, method = "GET", body, key) => {
        const response = await fetch(url, {
          method,
          headers: key ? { ...headers, "Idempotency-Key": key } : headers,
          ...(body ? { body: JSON.stringify(body) } : {}),
        });
        return { status: response.status, body: await response.json() };
      };
      const recovery = await send(${JSON.stringify(`/api/project-creations/${process.env.GLOWLOOM_TEST_CANVAS_PRODUCT_CREATION_REQUEST}`)});
      const createKey = crypto.randomUUID();
      const seedKey=${JSON.stringify(process.env.GLOWLOOM_TEST_ASSET_KEY)};
      const seed={kind:"canvas",name:"独立模板"+seedKey.slice(0,8),template_key:"director-stage-v1"};
      const seeded=await send("/api/canvas-assets","POST",seed,seedKey);
      if(seeded.status!==201)throw new Error("asset seed "+JSON.stringify(seeded));
      const again=await send("/api/canvas-assets","POST",seed,seedKey);
      if(again.status!==201||again.body.id!==seeded.body.id)throw new Error("asset replay "+JSON.stringify(again));
      const seededDoc=await send("/api/canvases/"+seeded.body.id);
      if(seededDoc.status!==200||!seededDoc.body.nodes?.length)throw new Error("missing seeded graph "+seededDoc.status+JSON.stringify(Object.keys(seededDoc.body)));
      const copied=await send("/api/projects/"+seeded.body.project_id+"/copies","POST",{expected_revision:1,target_name:"复制"+seedKey.slice(0,8)},crypto.randomUUID());
      if(copied.status!==202||copied.body.documents!==1)throw new Error("copy freeze "+JSON.stringify(copied));

      const mutate=async (command,key=crypto.randomUUID())=>{
        const result=await send("/api/canvas-assets/commands","POST",command,key);
        if(result.status!==200||result.body.succeeded!==1)throw new Error("asset command "+command.action+JSON.stringify(result));
        return result.body.results[0];
      };
      const favorite={action:"favorite",favorite:true,items:[{id:seeded.body.id,expected_revision:"1"}]};
      const favKey=crypto.randomUUID();
      const fav=await mutate(favorite,favKey);
      if(!fav.favorite||(await mutate(favorite,favKey)).favorite_revision!==fav.favorite_revision)throw new Error("favorite replay");
      const secondary=await send(collection,"POST",{name:"资产子画布",scope:{}},crypto.randomUUID());
      const secondaryID=secondary.body.id;
      const patch=await mutate({action:"rename",name:"资产改名",items:[{id:secondaryID,expected_revision:secondary.body.revision}]});
      if((await send("/api/canvases/"+secondaryID)).body.name!=="资产改名")throw new Error("asset rename did not persist");
      await mutate({action:"delete",items:[{id:secondaryID,expected_revision:patch.revision}]});
      if((await send("/api/canvases/"+secondaryID)).status!==404)throw new Error("asset delete did not persist");
      const child = { name: "浏览器创建的子画布", scope: {} };
      const created = await send(collection, "POST", child, createKey);
      if (created.status !== 201) throw new Error("Canvas create: " + JSON.stringify(created));
      const replay = await send(collection, "POST", child, createKey);
      const id = created.body.id;
      const url = "/api/canvases/" + id;
      const list = await send(collection);
      const assets=await send("/api/canvases?kind=canvas&limit=1&search="+encodeURIComponent(child.name));
      if (assets.status!==200 || assets.body.items?.[0]?.id!==id)throw new Error("Independent asset inventory missing the created document "+JSON.stringify(assets));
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
      const information = await send(url + "/information?page=1&page_size=10");
      const invalidPageSize = await send(url + "/information?page_size=0");
      const deleteKey = crypto.randomUUID();
      const deletion = { expected_revision: read.body.revision };
      const deleted = await send(url, "DELETE", deletion, deleteKey);
      const deletionReplay = await send(url, "DELETE", deletion, deleteKey);
      const gone = await send(url);
      const goneInformation = await send(url + "/information");
      return {
        id,
        recovered: recovery.status === 200 && recovery.body.state === "created" && recovery.body.canvas_id === source,
        createReplay: replay.status === 201 && replay.body.id === id,
        listed: list.status === 200 && list.body.items.some((item) => item.id === id),
        hidWrongScope: wrongScope.status === 404,
        rejectedMissingCSRF: withoutCSRF.status === 403,
        renamed: read.status === 200 && read.body.name === "浏览器重命名的子画布",
        information: information.status === 200 && information.body.id === id &&
          information.body.revision === read.body.revision && !!information.body.updated_at &&
          information.body.usage?.settled_micros === "0",
        rejectedPageSize: invalidPageSize.status === 422,
        hidDeletedInformation: goneInformation.status === 404,
        deleted: deleted.status === 200 && deleted.body.deleted && gone.status === 404,
        deleteReplay: deletionReplay.status === 200 && deletionReplay.body.id === id,
      };
    })()`);
    const { id, ...passed } = management;
    assert.deepEqual(passed, {
      recovered: true,
      createReplay: true,
      listed: true,
      hidWrongScope: true,
      rejectedMissingCSRF: true,
      renamed: true,
      information: true,
      rejectedPageSize: true,
      hidDeletedInformation: true,
      deleted: true,
      deleteReplay: true,
    });
    process.stdout.write(`Product document lifecycle completed for ${id}.\n`);
    process.stdout.write(
      "The product Canvas loaded the migrated node and restored it after reload.\n",
    );

    const sharedCanvas = process.env.GLOWLOOM_TEST_CANVAS_INVITATION_DOCUMENT;
    const invitedEmail = process.env.GLOWLOOM_TEST_CANVAS_INVITATION_EMAIL;
    const invitation =
      await evaluate(`fetch(${JSON.stringify(`/api/canvases/${sharedCanvas}/invitations`)}, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-CSRF-Token": ${JSON.stringify(owner.csrf)},
        "Idempotency-Key": crypto.randomUUID(),
      },
      body: JSON.stringify({ email: ${JSON.stringify(invitedEmail)} }),
    }).then(async (response) => ({ status: response.status, ...await response.json() }))`);
    assert.equal(invitation.status, 201, invitation.code);
    assert.equal(new URL(invitation.url).pathname, "/invitations");
    await request("Network.clearBrowserCookies");
    const recipient = await login(
      invitedEmail,
      process.env.GLOWLOOM_TEST_CANVAS_INVITATION_PASSWORD,
    );
    assert.equal(recipient.status, 201, recipient.code);
    await request("Page.navigate", { url: invitation.url });
    await waitFor(
      () =>
        evaluate(`(() => {
          const accept = [...document.querySelectorAll("button")].find(
            (button) => button.textContent.trim() === "接受并进入画布" && !button.disabled,
          );
          if (!accept) return false;
          accept.click();
          return true;
        })()`),
      "the action to accept the team Canvas invitation",
    );
    await waitFor(
      () =>
        evaluate(`location.pathname === "/canvas" &&
          new URLSearchParams(location.search).get("canvas_id") === ${JSON.stringify(sharedCanvas)} &&
          !!document.querySelector('[data-canvas-sync="synced"]')`),
      "the invited recipient to open the document in the product Canvas",
    );
    const taskList = await evaluate(`(async () => {
      const location = await fetch(${JSON.stringify(`/api/canvas-locations/${sharedCanvas}`)}).then((response) => response.json());
      const response = await fetch("/api/projects/" + location.project_id + "/operations?canvas_id=" + location.canvas_id, {
        headers: { "X-Creation-Scope": location.scope_id },
      });
      return { status: response.status, body: await response.json() };
    })()`);
    assert.equal(taskList.status, 200);
    assert.deepEqual(taskList.body.items, []);
    process.stdout.write(
      "The recipient accepted the invitation and opened the independent Canvas.\n",
    );
  } else {
    await waitFor(
      () =>
        evaluate(
          'document.querySelector("[data-canvas-connection]")?.dataset.canvasConnection === "connected"',
        ),
      "the production Canvas transport to connect",
    );
    assert.equal(await evaluate("liveSockets.length"), 1);
    await evaluate(`liveSockets[0].close();
      const peer = document.createElement("iframe");
      peer.id = "peer";
      peer.src = location.href;
      document.body.append(peer);
      true`);
    await waitFor(
      () =>
        evaluate(`liveSockets.length === 2 &&
        [document,document.querySelector("#peer").contentDocument].every(
          doc => doc?.querySelector('[data-canvas-connection="connected"]')
        )`),
      "one Hocuspocus reconnect and a second editor",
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
    const hasCommittedShape = (doc = "document") =>
      `Array.from(${doc}.querySelectorAll(".canvas-card-frame [data-node-id]")).some(node => node.getAttribute("aria-label")?.includes("浏览器实时验收节点") && node.textContent.includes("远处响起汽笛声"))`;
    await waitFor(
      () =>
        evaluate(
          `(${hasCommittedShape()}) && (${hasCommittedShape('document.querySelector("#peer").contentDocument')})`,
        ),
      "Infinite Canvas to render the committed node",
    );
    const oldTimeOrigin = await evaluate("performance.timeOrigin");
    await request("Page.reload");
    await waitFor(
      () =>
        evaluate(
          `performance.timeOrigin !== ${oldTimeOrigin} && ${hasCommittedShape()}`,
        ),
      "the editor to restore the same node on reload",
    );
    process.stdout.write(
      "Chrome rendered the committed canvas node and restored it on reload.\n",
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
