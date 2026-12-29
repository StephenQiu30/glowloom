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
