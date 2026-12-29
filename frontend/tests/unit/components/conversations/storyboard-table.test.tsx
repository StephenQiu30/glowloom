import { afterEach, expect, it } from "@jest/globals";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import {
  ConversationReply,
  ReplyQuote,
} from "@/components/conversations/conversation-reply";
import {
  readStoryboardTable,
  totalDuration,
} from "@/components/conversations/storyboard-table";
import { canvasNodeDirectory } from "@/components/canvas/lib/canvas-node-index";
import type { CanvasNodeData } from "@/components/canvas-editor/types/canvas";

afterEach(cleanup);

const heading = [
  "| 镜号 | 时长 | 摄影角度 | 景别 | 画面内容 | 场景 | 声音 | 备注 | 叙事目的 | 所属 Clip |",
  "|:---|---:|---|---|---|---|---|---|---|---|",
].join("\n");
const first =
  "| 01 | 00:00-00:03 | 平视 | 远景 | 雾气漫过礁石。 | 海湾 | 海浪\\|风声 | 固定 | 交代环境 | C1 |";
const second =
  "| 02 | 3.5s | 仰拍 | 近景 | 灯亮了。 | 塔顶 | 铃声 | 推近 | 暗示归来 | C1 |";
const table = [heading, first, second].join("\n");

it("在引用条展示来源轮次、原文版本和单镜时间，整卡引用保留总镜数", () => {
  const text =
    "| 镜号 | 时长 | 画面 |\n|---|---|---|\n|01|2s|天亮|\n|02|3s|灯塔|";
  const shot = { board: 1, position: 2, version: "ab".repeat(32) };
  const view = render(<ReplyQuote text={text} shot={shot} round="第 1 轮" />);
  expect(view.container.textContent).toContain("第 02 镜 · 2–5 秒");
  expect(view.container.textContent).toContain("第 1 轮");
  expect(view.container.textContent).toContain("版本 abababab");
  view.rerender(
    <ReplyQuote text={text + "\n\n" + text} shot={{ ...shot, board: 2 }} />,
  );
  expect(view.container.textContent).toContain("第 2 组");
  view.rerender(<ReplyQuote text={text} shot={null} />);
  expect(view.container.textContent).toBe("原分镜已变化，请重新选择");
  view.rerender(<ReplyQuote text={text} />);
  expect(view.container.textContent).toBe("分镜 · 2 镜");
});

it("recognizes timed director and compact writing tables without losing extra columns", () => {
  const parsed = readStoryboardTable("夜航\n\n" + table + "\n\n淡出。")!;
  expect(parsed.before).toBe("夜航");
  expect(parsed.after).toBe("淡出。");
  expect(parsed.shots[0]).toEqual({
    number: "01",
    duration: "00:00-00:03",
    angle: "平视",
    framing: "远景",
    picture: "雾气漫过礁石。",
    clip: "C1",
    details: [
      ["场景", "海湾"],
      ["声音", "海浪|风声"],
      ["备注", "固定"],
      ["叙事目的", "交代环境"],
    ],
  });
  expect(totalDuration(parsed.shots)).toBe("6.5 秒");
  const compact = readStoryboardTable(
    "镜号 | 景别/机位 | 运镜 | 画面起止 | 声音\n---|---|---|---|---\n1|平视中景|固定|走出门|脚步",
  )!;
  expect(compact.shots[0]).toMatchObject({
    picture: "走出门",
    movement: "固定",
  });
  expect(totalDuration(compact.shots)).toBeUndefined();
  expect(totalDuration([{ duration: "00:09-00:03" }])).toBeUndefined();
  expect(totalDuration([{ duration: "3 秒" }, {}])).toBeUndefined();
});

it("scopes repeated shot numbers to trusted clip IDs and preserves per-clip timing", () => {
  const text = [
    "| 片段 | 分镜 | 时长(秒) | 画面 |",
    "| --- | --- | --- | --- |",
    "| 片段 01 | 分镜 01 | 2 | 远处车灯 |",
    "| 片段 01 | 分镜 02 | 3 | 车进站 |",
    "| Clip 02 | 镜头 1 | 4 | 红伞抬起 |",
  ].join("\n");
  const { shots } = readStoryboardTable(text)!;
  expect(shots.map((s) => [s.clip, s.number, !!s.localNumber])).toEqual([
    ["01", "01", true],
    ["01", "02", false],
    ["02", "1", true],
  ]);
  render(<ConversationReply text={text} live={false} />);
  const board = screen.getByRole("region", { name: "分镜表" });
  for (const label of ["片段 01", "片段 02", "5 秒", "9 秒"])
    expect(within(board).getByText(label)).toBeTruthy();
  const open = within(board).getByRole("button", {
    name: "查看片段 02 的分镜 01",
  });
  fireEvent.click(open);
  const dialog = screen.getByRole("dialog");
  expect(within(dialog).getByText("红伞抬起")).toBeTruthy();
  fireEvent.mouseDown(
    within(dialog).getByRole("tab", { name: "片段 01 的分镜 01" }),
    { button: 0 },
  );
  expect(within(dialog).getByText("远处车灯")).toBeTruthy();
  expect(within(dialog).queryByText("红伞抬起")).toBeNull();
  for (const bad of ["", "1", "片段 01", "新场景，换个方案"])
    expect(readStoryboardTable(text.replace("Clip 02", bad))).toBeUndefined();
});

it("retains a director's dialogue continuation without guessing the next shot", () => {
  const source =
    "场次 | 目的\n---|---\n码头 | 等待\n\n" +
    heading +
    "\n" +
    first +
    "\n| | | | | | | 谁在那儿？<br>是我。 | | | |\n" +
    second;
  const parsed = readStoryboardTable(source)!;
  expect(parsed.shots).toHaveLength(2);
  expect(parsed.shots[0].details).toContainEqual([
    "声音",
    "海浪|风声\n谁在那儿？\n是我。",
  ]);
  expect(parsed.before).toContain("码头");
  expect(
    readStoryboardTable(source.replace("谁在那儿？", "失去编号 | ")),
  ).toBeUndefined();
});

it("preserves ordinary and malformed tables surrounded by prose, including the final line", () => {
  const view = render(
    <ConversationReply
      text={"开始\n\n| 地点 | 时间 |\n|---|---|\n| 码头 | 破晓 |\n\n结束"}
      live={false}
    />,
  );
  expect(screen.getByText(/码头/)).toBeTruthy();
  expect(screen.getByText("结束")).toBeTruthy();
  view.rerender(
    <ConversationReply
      text={"开场\n\n" + table + "\n| 03 | 还没写完 |\n\n收尾"}
      live={false}
    />,
  );
  expect(screen.queryByRole("region", { name: "分镜表" })).toBeNull();
  expect(screen.getByText(/雾气漫过礁石/)).toBeTruthy();
  expect(screen.getByText(/还没写完/)).toBeTruthy();
});

it("groups complete numbered time headings in an existing reply, without treating ordinary writing as a board", () => {
  const text =
    "先听见潮声。\n\n**第一镜 · 0–2 秒**  \n海水退去。\n\n**第二镜 · 2–5 秒**  \n露出瓶身。\n\n淡出。";
  const parsed = readStoryboardTable(text)!;
  expect(parsed.before).toBe("先听见潮声。");
  expect(parsed.after).toBe("淡出。");
  expect(parsed.shots.map((s) => s.picture)).toEqual([
    "海水退去。",
    "露出瓶身。",
  ]);
  expect(totalDuration(parsed.shots)).toBe("5 秒");
  expect(readStoryboardTable(text, true)).toBeUndefined();
  expect(readStoryboardTable(text.replace("第二镜", "第三镜"))).toBeUndefined();
  expect(readStoryboardTable(text.replace("2–5", "5–2"))).toBeUndefined();
  expect(readStoryboardTable(text.replace("2–5 秒", "特写"))).toBeUndefined();
  expect(
    readStoryboardTable("**第一镜 · 0–2 秒**\n海水退去。"),
  ).toBeUndefined();
});

it("reads time ranges in numbered headings and keeps scene and viewpoint details", () => {
  const text = [
    "**分镜表（5秒）**",
    "1. **镜头1 (0-2秒)**  \n   - 场景：厨房\n   - 视角：全景\n   - 描述：面团鼓起。",
    "2. **镜头2（2-5秒）**\n   - 场景：窗边\n   - 视角：特写\n   - 描述：蒸汽凝成水珠。",
  ].join("\n\n");
  const parsed = readStoryboardTable(text)!;
  expect(totalDuration(parsed.shots)).toBe("5 秒");
  expect(parsed.shots[1]).toMatchObject({
    number: "2",
    duration: "2-5秒",
    angle: "特写",
    picture: "蒸汽凝成水珠。",
    details: [["场景", "窗边"]],
  });
  expect(readStoryboardTable(text, true)).toBeUndefined();
  for (const broken of [
    text.replace("镜头2", "镜头1"),
    text.replace("2-5秒", "5-2秒"),
    text.replace("2-5秒", "稍后"),
    text.replace("视角", "旁白"),
    text.replace("描述", "备注"),
    text + "\n   - 时长：8秒",
    text + "\n   - 画面：另一个动作",
  ])
    expect(readStoryboardTable(broken)).toBeUndefined();
  render(<ConversationReply text={text} live={false} />);
  fireEvent.click(screen.getByRole("button", { name: "查看分镜 02" }));
  const dialog = screen.getByRole("dialog", { name: "分镜 02" });
  expect(within(dialog).getByText("窗边")).toBeTruthy();
  expect(within(dialog).getByText("特写")).toBeTruthy();
  expect(within(dialog).getByText("蒸汽凝成水珠。")).toBeTruthy();
});

it("reads complete labeled shots from a prior reply and keeps incompatible lists as written", () => {
  const story = [
    "雨夜的末班车",
    "1. **镜头一：全景**  \n   - **时长**：3秒  \n   - **景别**：全景\n   - **运镜**：推进\n   - **画面**：车进站\n   - **声音**：车轮",
    "2. **镜头二：特写**  \n   - **时长**：2秒\n   - **景别**：特写\n   - **运镜**：固定\n   - **画面内容**：抬起红伞\n   - **声音**：雨声",
    "**说明**：镜头保持安静。",
  ].join("\n\n");
  const parsed = readStoryboardTable(story)!;
  expect(parsed.before).toBe("雨夜的末班车");
  expect(parsed.after).toBe("**说明**：镜头保持安静。");
  expect(totalDuration(parsed.shots)).toBe("5 秒");
  expect(parsed.shots[1]).toEqual({
    number: "2",
    duration: "2秒",
    framing: "特写",
    movement: "固定",
    picture: "抬起红伞",
    details: [["声音", "雨声"]],
  });
  expect(readStoryboardTable(story, true)).toBeUndefined();
  for (const incomplete of [
    story.replace("2. **镜头二", "3. **镜头二"),
    story.replace("镜头二", "镜头三"),
    story.replace("2秒", "0秒"),
    story.replace("画面内容", "场景"),
    story.replace("声音", "景别"),
    story.replace("景别**：特写", "景别**：近景"),
    story.replace("抬起红伞", ""),
    story.replace("车进站", "车进站\n额外一行"),
    "01 | 3秒 | 站台 | 全景\n\n02 | 2秒 | 雨声 | 特写",
  ])
    expect(readStoryboardTable(incomplete)).toBeUndefined();
});

it("leaves prose, code, ordinary tables and ambiguous or incomplete rows intact", () => {
  for (const text of [
    "镜头一，远景。镜头二，近景。",
    "|镜号|名称|声音|\n|-|-|-|\n|1|小岛|风|",
    heading,
    table + "\n| 03 |",
    table.replace("02", "01"),
    table.replace("景别", "运镜").replace("摄影角度", "运镜"),
    table.replace("海湾", "<img src=x>"),
    "~~~\n" + table + "\n~~~",
    table.replace("灯亮了。", ""),
    "x".repeat(65536) + table,
  ])
    expect(readStoryboardTable(text)).toBeUndefined();
});

it("streams only complete rows, opens a read-only shot viewer and restores focus", async () => {
  const view = render(
    <ConversationReply
      text={heading + "\n" + first + "\n| 02 | 3.5s | 仰拍 | 近景 | 灯"}
      live
    />,
  );
  const board = screen.getByRole("region", { name: "分镜表" });
  expect(within(board).getAllByRole("listitem")).toHaveLength(1);
  expect(within(board).getByRole("button").hasAttribute("disabled")).toBe(true);
  expect(board.textContent).not.toContain("3.5s");
  view.rerender(
    <ConversationReply text={"开场\n\n" + table + "\n\n淡出。"} live={false} />,
  );
  expect(screen.getByText("开场")).toBeTruthy();
  expect(screen.getByText("淡出。")).toBeTruthy();
  expect(screen.getAllByText("片段 C1")).toHaveLength(1);
  expect(screen.queryByText("叙事目的")).toBeNull();
  expect(screen.queryByRole("navigation", { name: "本轮分镜" })).toBeNull();
  const trigger = screen.getByRole("button", { name: "查看分镜 02" });
  fireEvent.click(trigger);
  const detail = screen.getByRole("dialog", { name: "分镜 02" });
  expect(within(detail).getByText("暗示归来")).toBeTruthy();
  fireEvent.mouseDown(within(detail).getByRole("tab", { name: "01" }), {
    button: 0,
  });
  expect(within(detail).getByText("海浪|风声")).toBeTruthy();
  expect(within(detail).queryByText("暗示归来")).toBeNull();
  expect(within(detail).queryByText(/调整|制作|生成视频/)).toBeNull();
  fireEvent.keyDown(document, { key: "Escape" });
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(document.activeElement).toBe(trigger);
  view.rerender(<ReplyQuote text={table} />);
  expect(screen.getByText("分镜 · 2 镜")).toBeTruthy();
});

it("shows four complete shots with explicit access to later shots and their details", () => {
  const text = [
    "| 镜号 | 时长 | 画面内容 |",
    "| --- | --- | --- |",
    ...Array.from({ length: 6 }, (_, i) => `| ${i + 1} | 2s | 灯光 ${i + 1} |`),
  ].join("\n");
  render(<ConversationReply text={text} live={false} />);
  const board = within(screen.getByRole("region", { name: "分镜表" }));
  expect(board.getByText("6 镜")).toBeTruthy();
  expect(board.getByText("12 秒")).toBeTruthy();
  expect(board.getAllByRole("listitem")).toHaveLength(4);
  const toggle = board.getByRole("button", { name: "展开其余 2 镜" });
  fireEvent.click(toggle);
  expect(toggle.getAttribute("aria-expanded")).toBe("true");
  expect(board.getAllByRole("listitem")).toHaveLength(6);
  fireEvent.click(toggle);
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  fireEvent.click(board.getByRole("button", { name: "查看分镜 04" }));
  expect(screen.getAllByRole("tab")).toHaveLength(6);
});

it("uses only the current marked node's camera fields in the conversation directory", () => {
  const node = {
    id: "n",
    type: "text",
    title: "灯塔",
    documentData: {
      parameters: {
        values: {
          storyboard: {
            version: 1,
            board: crypto.randomUUID(),
            position: 1,
            count: 1,
          },
        },
      },
    },
    metadata: {
      primaryTextId: "selected",
      texts: [
        { id: "other", content: "运镜：固定" },
        {
          id: "selected",
          content:
            "景别：远景\n运镜：推近\n时长：4 秒\n对白：等你回来\n视频提示词：隐藏的细节",
        },
      ],
    },
  } as unknown as CanvasNodeData;
  const [mention] = canvasNodeDirectory([node]).mentions;
  expect(mention.shotSummary).toEqual({
    framing: "远景",
    movement: "推近",
    duration: "4 秒",
  });
  expect(JSON.stringify(mention)).not.toMatch(/等你回来|隐藏的细节/);
  expect(
    canvasNodeDirectory([{ ...node, documentData: undefined }]).mentions[0]
      .shotSummary,
  ).toBeUndefined();
});

it("keeps shot details and focus accessible when comparing a table", () => {
  render(<ConversationReply text={table} live={false} />);
  fireEvent.click(screen.getByRole("button", { name: "表格视图" }));
  const grid = screen.getByRole("table", { name: "分镜对照" });
  expect(
    within(grid).getByRole("columnheader", { name: "叙事目的" }),
  ).toBeTruthy();
  expect(within(grid).getByText("海浪|风声")).toBeTruthy();
  const trigger = within(grid).getByRole("button", { name: "查看分镜 02" });
  fireEvent.click(trigger);
  expect(screen.getByRole("dialog")).toBeTruthy();
  fireEvent.keyDown(document, { key: "Escape" });
  fireEvent.click(screen.getByRole("button", { name: "列表视图" }));
  expect(screen.queryByRole("table")).toBeNull();
  expect(screen.getByRole("button", { name: "查看分镜 02" })).toBeTruthy();
});

it("asks directly from the comparison without opening a dialog", () => {
  const asked: string[] = [];
  render(
    <ConversationReply
      text={table}
      live={false}
      actions={{
        showAttribution: true,
        useReplyLabel: "使用",
        onAskShot: (_, label) => asked.push(label),
      }}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "表格视图" }));
  fireEvent.click(screen.getByRole("button", { name: "追问分镜 02" }));
  expect(asked).toEqual(["分镜 02"]);
  expect(screen.queryByRole("dialog")).toBeNull();
});
