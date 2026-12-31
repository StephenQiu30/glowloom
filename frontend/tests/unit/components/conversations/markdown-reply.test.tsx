import { afterEach, expect, it, jest } from "@jest/globals";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { ScriptReading } from "@/app/short-drama/script-reading";
import {
  ConversationReply,
  ReplyQuote,
} from "@/components/conversations/conversation-reply";

afterEach(cleanup);

const cast = [
  "## 人物",
  "",
  "| 人物 | 本集状态 | 身份/关系 | 原文短证据 |",
  "|---|:---:|---|---|",
  "| **埃文 Evan** | 出镜 | 老站长的儿子 | Dad left me the keys to the station. |",
  "| **米娅 Mia** | 出镜 | 站长的徒弟 | He taught me how to read the signals. |",
  "| **诺亚 Noah** | 画外音 | 埃文的同事 | See you at the platform. |",
  "| **老站长** | 仅提及 | 埃文的父亲 | His father used to run this station. |",
  "| **站台其他人员** | 无 | 本集未出现、未提及 | — |",
].join("\n");

it("renders a live and saved character breakdown as one accessible GFM table", () => {
  const view = render(
    <ConversationReply text={cast.split("\n").slice(0, 5).join("\n")} live />,
  );
  const table = screen.getByRole("table");
  expect(
    table.closest('[data-slot="chat-panel-assistant-message"] .typeset-chat'),
  ).toBeTruthy();
  expect(within(table).getAllByRole("row")).toHaveLength(2);
  view.rerender(
    <ConversationReply
      text={cast + "\n\n### 人物关系\n\n- **父子**关系"}
      live={false}
    />,
  );
  expect(screen.getByRole("table")).toBe(table);
  expect(
    within(table)
      .getAllByRole("columnheader")
      .map((cell) => cell.textContent),
  ).toEqual(["人物", "本集状态", "身份/关系", "原文短证据"]);
  expect(within(table).getAllByRole("cell")).toHaveLength(20);
  expect(within(table).getByText("埃文 Evan").tagName).toBe("STRONG");
  expect(within(table).getAllByRole("cell")[1].style.textAlign).toBe("center");
  expect(within(table).getByText("本集未出现、未提及")).toBeTruthy();
  expect(table.textContent).not.toContain("|");
  expect(view.container.querySelector("pre")).toBeNull();
  expect(
    screen.getByRole("heading", { name: "人物关系", level: 3 }),
  ).toBeTruthy();
  expect(screen.getByRole("listitem").textContent).toBe("父子关系");
});

it("keeps quote previews plain and readable across table cells", () => {
  const { container } = render(<ReplyQuote text={cast} />);
  expect(container.textContent).toContain(
    "人物 本集状态 身份/关系 原文短证据 埃文 Evan 出镜",
  );
  expect(container.textContent).not.toMatch(/[|*#]/);
  expect(container.querySelector("table")).toBeNull();
});

it("keeps ordinary tables on either side of the interactive storyboard", () => {
  const text = [
    "地点 | 时间\n---|---\n站台 | 清晨",
    "| 镜号 | 时长 | 画面内容 |\n|---|---|---|\n| 01 | 3s | 推门进站 |",
    "人物 | 台词\n---|---\n**站长** | 早安\\|您好<br>请上车。",
  ].join("\n\n");
  render(<ConversationReply text={text} live={false} />);
  expect(screen.getByRole("region", { name: "分镜表" })).toBeTruthy();
  const tables = screen.getAllByRole("table");
  expect(tables).toHaveLength(2);
  expect(
    screen
      .getByRole("region", { name: "分镜表" })
      .closest("[data-not-typeset]"),
  ).toBeTruthy();
  expect(within(tables[0]).getByRole("cell", { name: "站台" })).toBeTruthy();
  const line = within(tables[1]).getAllByRole("cell")[1];
  expect(line.textContent).toBe("早安|您好请上车。");
  expect(line.querySelector("br")).toBeTruthy();
});

it("does not discard text from an extra cell in an unrecognized table", () => {
  const text = "| 角色 | 台词 |\n|---|---|\n| 站长 | 快上车 | **末班车** |";
  render(<ConversationReply text={text} live={false} />);
  const table = screen.getByRole("table");
  expect(table.textContent).toContain("快上车");
  expect(within(table).getByText("末班车").tagName).toBe("STRONG");
});

it("uses the same table styles for a Markdown script and keeps a text file literal", () => {
  const view = render(<ScriptReading text={cast} />);
  expect(screen.getByRole("table").getAttribute("data-slot")).toBe("table");
  expect(screen.getByRole("table").closest(".typeset")).toBeTruthy();
  view.rerender(<ScriptReading text={cast} markdown={false} />);
  expect(screen.queryByRole("table")).toBeNull();
  expect(view.container.textContent).toBe(cast);
});

it("keeps fenced examples literal and renders safe inline content without loading model images", () => {
  const value = [
    "\`\`\`md",
    cast,
    "\`\`\`",
    "",
    "> **核对** \`|符号|\` ~~旧版~~",
    "",
    "[原文](https://example.org/script) [危险](javascript:alert(1))",
    "![图注](https://example.org/remote.png) <img src=x onerror=alert(1)>",
  ].join("\n");
  const { container } = render(<ConversationReply text={value} live={false} />);
  expect(screen.queryByRole("table")).toBeNull();
  expect(container.querySelector("pre code")?.textContent?.trim()).toBe(cast);
  expect(container.querySelector("blockquote code")?.textContent).toBe(
    "|符号|",
  );
  expect(container.querySelector("del")?.textContent).toBe("旧版");
  expect(screen.getByRole("link").getAttribute("href")).toBe(
    "https://example.org/script",
  );
  expect(container.textContent).toContain("危险");
  expect(container.textContent).toContain("图注");
  expect(container.querySelector("img")).toBeNull();
});

it("only offers to copy completed fenced code and keeps reply copy lossless", async () => {
  const text = "示例\n\n\`\`\`ts\nconst value = 42;\n\`\`\`";
  const view = render(<ConversationReply text={text} live />);
  expect(screen.queryByRole("button", { name: "复制代码" })).toBeNull();
  view.rerender(
    <ConversationReply
      text={text}
      live={false}
      actions={{ showAttribution: true, useReplyLabel: "使用" }}
    />,
  );
  const clipboard = Object.getOwnPropertyDescriptor(navigator, "clipboard");
  const writeText = jest
    .fn<Clipboard["writeText"]>()
    .mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText },
  });
  try {
    fireEvent.click(screen.getByRole("button", { name: "复制代码" }));
    expect(writeText.mock.calls[0][0].trim()).toBe("const value = 42;");
    fireEvent.click(screen.getByRole("button", { name: "复制回复" }));
    expect(await screen.findByText("已复制回复")).toBeTruthy();
    expect(writeText).toHaveBeenLastCalledWith(text);
  } finally {
    if (clipboard) Object.defineProperty(navigator, "clipboard", clipboard);
    else Reflect.deleteProperty(navigator, "clipboard");
  }
});

it.each([
  ["**夜景（外）。**镜头推进", "夜景（外）。镜头推进", "夜景（外）。"],
  ["她说**“不要走”**然后转身", "她说“不要走”然后转身", "“不要走”"],
  ["用**第 2 集（夜）**接上。", "用第 2 集（夜）接上。", "第 2 集（夜）"],
  ["**第 2 集**开场", "第 2 集开场", "第 2 集"],
  ["引用：~~“旧片”~~已撤下", "引用：“旧片”已撤下", "“旧片”"],
])(
  "checks display, finite stream and quotation for %s",
  (input, summary, mark) => {
    const view = render(<ConversationReply text="" live />);
    for (let index = 1; index <= input.length; index++) {
      view.rerender(<ConversationReply text={input.slice(0, index)} live />);
      expect(view.container.querySelector("img,script")).toBeNull();
    }
    expect(view.container.textContent).toBe(summary);
    expect(view.container.querySelector("strong,del")?.textContent).toBe(mark);
    view.rerender(<ConversationReply text={input} live={false} />);
    expect(view.container.textContent).toBe(summary);
    view.rerender(<ReplyQuote text={input} />);
    expect(view.container.textContent).toBe(summary);
  },
);
it.each([
  ["访问 https://example.org/script。继续核对", "https://example.org/script"],
  ["https://example.org/path，稍后。", "https://example.org/path"],
  ["https://example.org/中文/剧本。", "https://example.org/中文/剧本"],
  [
    "[原文](https://example.org/中文) 与 " +
      String.fromCharCode(96) +
      "**原样。**显示" +
      String.fromCharCode(96),
    "https://example.org/中文",
  ],
])(
  "limits bare links and preserves explicit destinations %s",
  (input, href) => {
    const view = render(<ConversationReply text={input} live={false} />);
    expect(screen.getByRole("link").getAttribute("href")).toBe(
      new URL(href).href,
    );
    if (input.includes("原样"))
      expect(view.container.querySelector("code")?.textContent).toBe(
        "**原样。**显示",
      );
  },
);
it("continues to block unsafe URLs and remote image rendering", () => {
  const view = render(
    <ConversationReply
      text="![图注](https://example.org/i.png) [测试](javascript:alert(1))"
      live={false}
    />,
  );
  expect(view.container.querySelector("a, img, script")).toBeNull();
  expect(view.container.textContent).toBe("图注 测试");
});
it("restores the same table after a stream cut anywhere in the row", () => {
  const input =
    "| 人物 | 关系 |\n| --- | --- |\n| **小李（弟）。**上场 | 兄弟\\|朋友<br>访问 https://example.org/script。继续核对 |";
  const view = render(<ConversationReply text="" live />);
  for (let index = 1; index <= input.length; index++)
    view.rerender(<ConversationReply text={input.slice(0, index)} live />);
  const table = screen.getByRole("table");
  expect(table.querySelector("strong")?.textContent).toBe("小李（弟）。");
  expect(table.querySelector("br")).toBeTruthy();
  expect(table.textContent).toContain("兄弟|朋友");
  expect(screen.getByRole("link").getAttribute("href")).toBe(
    "https://example.org/script",
  );
  view.rerender(<ConversationReply text={input} live={false} />);
  expect(screen.getByRole("table")).toBe(table);
  const expected = table.innerHTML;
  view.unmount();
  render(<ConversationReply text={input} live={false} />);
  expect(screen.getByRole("table").innerHTML).toBe(expected);
});

it("keeps a scrolled table and the selected option when a stream adds interactive blocks", () => {
  const form =
    '```studio-ui\n{"component":"Choice","label":"道具","options":["红伞","车票"]}\n```';
  const board = "| 镜号 | 景别 | 画面 |\n|---|---|---|\n| 01 | 特写 | 纸船 |";
  const view = render(<ConversationReply text={cast} live />);
  const table = screen.getByRole("table");
  const scroller = table.parentElement!;
  scroller.scrollLeft = 140;
  view.rerender(<ConversationReply text={cast + "\n\n" + form} live />);
  expect(screen.getByRole("table")).toBe(table);
  const option = screen.getByRole("button", { name: "红伞" });
  fireEvent.click(option);
  const text = [cast, form, board, "尾声"].join("\n\n");
  view.rerender(<ConversationReply text={text} live />);
  expect(screen.getByRole("region", { name: "分镜表" })).toBeTruthy();
  view.rerender(
    <ConversationReply text={text} live={false} apply={() => {}} />,
  );
  expect(screen.getByRole("table").parentElement).toBe(scroller);
  expect(scroller.scrollLeft).toBe(140);
  expect(screen.getByRole("button", { name: "红伞" })).toBe(option);
  expect(option.getAttribute("aria-pressed")).toBe("true");
});

it("recognizes separate top-level boards inside one document, preserving code, links and footnotes", () => {
  const board = "| 镜号 | 景别 | 画面 |\n|---|---|---|\n| 01 | 特写 | 纸船 |";
  const source = [
    "[资料][ref] 和注释[^1]",
    board,
    "````md\n" + board + "\n```studio-ui\n{}\n```\n````",
    board.replace("纸船", "落叶"),
    "> " + board.replaceAll("\n", "\n> "),
    "[ref]: https://example.org/story",
    "[^1]: 注释详情",
  ].join("\n\n");
  const view = render(<ConversationReply text={source} live={false} />);
  const boards = screen.getAllByRole("region", { name: "分镜表" });
  expect(boards).toHaveLength(2);
  expect(boards[0].textContent).toContain("纸船");
  expect(boards[1].textContent).toContain("落叶");
  expect(view.container.querySelector("pre code")?.textContent).toContain(
    "```studio-ui",
  );
  expect(view.container.querySelector("blockquote table")).toBeTruthy();
  expect(screen.getByRole("link", { name: "资料" }).getAttribute("href")).toBe(
    "https://example.org/story",
  );
  expect(view.container.textContent).toContain("注释详情");
  view.rerender(<ReplyQuote text={source} />);
  expect(view.container.textContent).toBe("分镜 · 2 组 · 2 镜");
});
it("preserves references across a real studio form without making a nested example actionable", () => {
  const form =
    '```studio-ui\n{"component":"Choice","label":"道具","options":["红伞","钥匙"]}\n```';
  const text = [
    "[场景][ref]",
    "~~~md\n" + form + "\n~~~",
    form,
    "[ref]: https://example.org/scene",
  ].join("\n\n");
  const view = render(
    <ConversationReply text={text} apply={() => {}} live={false} />,
  );
  expect(screen.getByRole("link", { name: "场景" }).getAttribute("href")).toBe(
    "https://example.org/scene",
  );
  expect(screen.getAllByRole("button", { name: "红伞" })).toHaveLength(1);
  expect(view.container.querySelector("pre code")?.textContent).toContain(
    "studio-ui",
  );
});
it("does not offer complete-code copy or actions for unfinished replies", () => {
  const source = "示例\n\n```ts\nconst value =";
  const view = render(
    <ConversationReply
      text={source}
      live={false}
      actions={{
        showAttribution: true,
        useReplyLabel: "使用",
        truncated: true,
      }}
    />,
  );
  expect(screen.queryByRole("button", { name: "复制代码" })).toBeNull();
  expect(screen.getByRole("button", { name: "复制未完回复" })).toBeTruthy();
  expect(view.container.querySelector("pre code")?.textContent).toContain(
    "const value",
  );
  view.rerender(
    <ConversationReply
      text={
        '```studio-ui\n{"component":"Choice","label":"道具","options":["车票","伞"]}'
      }
      live={false}
      apply={() => {}}
    />,
  );
  expect(screen.queryByRole("button", { name: "放入草稿" })).toBeNull();
  expect(screen.getByText(/交互内容不完整/)).toBeTruthy();
  view.rerender(
    <ReplyQuote
      text={
        '开场\n\n```studio-ui\n{"component":"Choice","label":"道具","options":["车票","伞"]}'
      }
    />,
  );
  expect(view.container.textContent).not.toMatch(/component|车票/);
  expect(view.container.textContent).toContain("交互内容不完整");
});
it("历史示意报价不能伪装成报价卡，也不提供引用、复制、填入操作", () => {
  const text = [
    "<call>operation_quote</call>",
    '{"status":"mock_quote_result","quote_id":"q_demo_001"}',
    "已取得真实估价。",
    "```studio-ui",
    '{"component":"Choice","label":"是否确认","options":["确认报价并提交生成","暂不确认"]}',
    "```",
  ].join("\n");
  const { container } = render(
    <ConversationReply
      text={text}
      live={false}
      apply={jest.fn()}
      actions={{
        onQuote: jest.fn(),
        onUseReply: jest.fn(),
        useReplyLabel: "放入草稿",
        showAttribution: false,
      }}
    />,
  );
  expect(container.textContent).toContain("正式报价");
  expect(container.textContent).not.toMatch(
    /示意返回|mock_quote|确认报价并提交生成|已取得真实估价/u,
  );
  expect(screen.queryByRole("button")).toBeNull();
});
