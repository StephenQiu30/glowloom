import { expect, it } from "@jest/globals";
import {
  findPassage,
  watchReadingPosition,
} from "@/app/short-drama/script-location";

it("原文定位保留 Unicode，支持粗体跨节点及多段换行，忽略界面按钮", () => {
  const body = document.createElement("div");
  body.innerHTML =
    "<button>重复</button><p>重复</p><p><strong>Jace</strong>’s wristband.</p><p>他接听了。🎬</p>";
  expect(findPassage(body, "重复")?.toString()).toBe("重复");
  const position = findPassage(body, "Jace’s wristband.\n他接听了。🎬");
  expect(position?.toString()).toBe("Jace’s wristband.他接听了。🎬");
  expect(findPassage(body, "**Jace**")?.toString()).toBe("Jace");
});
it("关闭知识库时只排除本集内部隐藏的文字，弹窗过渡不遮掉整集", () => {
  const workspace = document.createElement("main");
  workspace.setAttribute("aria-hidden", "true");
  const body = document.createElement("article");
  workspace.append(body);
  body.innerHTML =
    '<p>关灯。</p><h3>室内</h3><p><strong>小林</strong>等一下。</p><div aria-hidden="true"><span>关灯。</span></div><span hidden>等一下。</span>';
  expect(findPassage(body, "关灯。")?.toString()).toBe("关灯。");
  expect(findPassage(body, "等一下。")?.toString()).toBe("等一下。");
  expect(
    findPassage(body, "关灯。\n### 室内\n**小林**\n等一下。")?.toString(),
  ).toBe("关灯。室内小林等一下。");
  body.hidden = true;
  expect(findPassage(body, "关灯。")).toBeUndefined();
});

it("只在本集精确命中一处时高亮，不按同名道具猜测位置", () => {
  const body = document.createElement("div");
  body.innerHTML = "<p>Jace’s wristband.</p><p>Jace’s wristband.</p>";
  expect(findPassage(body, "Jace’s wristband.")).toBeUndefined();
  expect(findPassage(body, "Tristan’s wristband.")).toBeUndefined();
  expect(findPassage(body, "　")).toBeUndefined();
});

it("上文延迟排版和助手改宽后仍显示目标段落，手动滚动与收起分集优先", () => {
  const root = document.createElement("section");
  const viewport = document.createElement("div");
  viewport.setAttribute("data-script-scroll", "");
  root.innerHTML = "<div data-reader-row><p>上句</p><p>原句</p></div>";
  const documentBody = document.createElement("div");
  documentBody.append(document.createElement("header"), root);
  viewport.append(documentBody);
  document.body.append(viewport);
  const oldObserver = globalThis.ResizeObserver;
  const hit = document.elementFromPoint;
  let resized = () => {};
  let detached = false;
  const observed: Element[] = [];
  class Observer {
    constructor(fn: () => void) {
      resized = fn;
    }
    observe(item: Element) {
      observed.push(item);
    }
    disconnect() {
      detached = true;
    }
  }
  globalThis.ResizeObserver = Observer as unknown as typeof ResizeObserver;
  document.elementFromPoint = () => root.querySelector("p:last-child");
  try {
    viewport.scrollTop = 2000;
    viewport.getBoundingClientRect = () =>
      ({ left: 10, width: 800, top: 64, height: 600 }) as DOMRect;
    const paragraph = root.querySelector("p:last-child")!;
    let offset = 2100;
    paragraph.getBoundingClientRect = () =>
      ({ top: offset - viewport.scrollTop }) as DOMRect;
    const dispose = watchReadingPosition(root);
    // The document title can wrap without resizing a max-width reader.
    expect(observed).toContain(documentBody);
    offset -= 870;
    resized();
    expect(viewport.scrollTop).toBe(1130);
    offset += 398;
    resized();
    expect(viewport.scrollTop).toBe(1528);
    viewport.scrollTop = 1720;
    offset += 24;
    resized();
    expect(viewport.scrollTop).toBe(1720);
    viewport.dispatchEvent(new Event("scroll"));
    paragraph.remove();
    offset += 200;
    resized();
    expect(viewport.scrollTop).toBe(1720);
    dispose?.();
    expect(detached).toBe(true);
  } finally {
    globalThis.ResizeObserver = oldObserver;
    document.elementFromPoint = hit;
    viewport.remove();
  }
});

it.each(["scroll", "resize"])(
  "深链目标不随上文收缩跳到末集，浏览器先把滚动位置限制到底部（%s 先到）",
  (first) => {
    const viewport = document.createElement("div");
    viewport.setAttribute("data-script-scroll", "");
    const root = document.createElement("section");
    viewport.append(root);
    root.innerHTML =
      '<div data-reader-row="54">第 54 集</div><div data-reader-row="60">第 60 集</div>';
    const target = root.firstElementChild as HTMLElement;
    const oldObserver = globalThis.ResizeObserver;
    const hit = document.elementFromPoint;
    let resized = () => {};
    class Observer {
      constructor(fn: () => void) {
        resized = fn;
      }
      observe() {}
      disconnect() {}
    }
    globalThis.ResizeObserver = Observer as unknown as typeof ResizeObserver;
    document.elementFromPoint = () => null;
    let height = 155000;
    Object.defineProperties(viewport, {
      clientHeight: { value: 850 },
      scrollHeight: { get: () => height },
    });
    viewport.scrollTop = 137000;
    let offset = 137016;
    target.getBoundingClientRect = () =>
      ({ top: offset - viewport.scrollTop }) as DOMRect;
    const stop = watchReadingPosition(root, target);
    try {
      offset = 113016;
      height = 126000;
      viewport.scrollTop = height - viewport.clientHeight;
      if (first === "scroll") viewport.dispatchEvent(new Event("scroll"));
      resized();
      viewport.dispatchEvent(new Event("scroll"));
      expect(viewport.scrollTop).toBe(113000);
      // Subsequent user scroll to the very end must still work.
      viewport.scrollTop = height - viewport.clientHeight;
      viewport.dispatchEvent(new Event("scroll"));
      offset -= 300;
      resized();
      expect(viewport.scrollTop).toBe(125150);
    } finally {
      stop?.();
      document.elementFromPoint = hit;
      globalThis.ResizeObserver = oldObserver;
    }
  },
);
