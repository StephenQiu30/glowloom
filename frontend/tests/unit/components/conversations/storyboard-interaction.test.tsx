import {
  shotHeading,
  shotPresentation,
} from "@/components/canvas-editor/nodes/shot-presentation.ts";
import { afterEach, expect, it, jest } from "@jest/globals";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { matchSkills } from "@/components/conversations/skill-search";
import { appliedSkillLabels } from "@/components/conversations/conversation-live";
import { readStoryboardDelivery } from "@/components/conversations/conversation-state";
import { readScreenplay } from "@/components/conversations/screenplay-reply";
import { repeatsShotTitles } from "@/components/conversations/conversation-live";
import { editableShotFields } from "@/components/conversations/shot-fields";
import { StoryboardShot } from "@/components/canvas-editor/nodes/storyboard-shot";
import type { CanvasNodeData } from "@/components/canvas-editor/types/canvas";
import type { CatalogSkill } from "@/components/conversations/conversation-skill-picker";
afterEach(cleanup);
const skill = (id: string, name: string, description = "") =>
  ({
    skill_id: id,
    builtin_name: id,
    version: "1",
    resource_hash: "c".repeat(64),
    name,
    description,
    enabled: true,
  }) as CatalogSkill;
const split = skill("short-drama-storyboard", "镜头拆分");
const custom = { ...skill("private", "我自己的分镜"), builtin_name: undefined };
const catalog = [
  skill("short-drama-review", "短剧创作审稿", "检查分镜"),
  skill("director-master", "分镜设计"),
  split,
  skill("short-drama-write", "短剧剧本写作"),
  custom,
];
it("searches available skills by task without matching unrelated builtin descriptions or silently injecting missing skills", () => {
  expect(matchSkills(catalog, "分镜")).toEqual([split, catalog[1], custom]);
  expect(matchSkills(catalog, "拆分镜")[0]).toBe(split);
  expect(matchSkills(catalog, "编剧")).toEqual([catalog[3]]);
  expect(matchSkills(catalog, "剧本医生")).toEqual([catalog[0]]);
  expect(matchSkills([], "分镜")).toEqual([]);
  expect(matchSkills(catalog, "检查分镜")).toEqual([catalog[0]]);
  expect(matchSkills(catalog, "   ")).toEqual(catalog);
});
it("only surfaces received skill evidence and never substitutes another version or raw digest", () => {
  const event = {
    event_type: "skill.applied",
    payload: { phase: "instructions", skill_digest: split.resource_hash },
  };
  const labels = (events: (typeof event)[]) =>
    appliedSkillLabels(events, [split]);
  expect(labels([])).toEqual([]);
  expect(labels([event, event])).toEqual([split.name]);
  expect(labels([{ ...event, event_type: "skill.activated" }])).toEqual([
    split.name,
  ]);
  expect(labels([{ ...event, event_type: "unverified" }])).toEqual([]);
  expect(
    labels([
      { ...event, payload: { ...event.payload, skill_digest: "a".repeat(64) } },
    ]),
  ).toEqual([]);
});
const data = {
  version: 1,
  position: 1,
  count: 2,
  board: "e8227615-1537-474f-ae73-e29bd4604578",
};
it("只折叠按镜名逐字复述的摘要，保留镜头设计意图或新增信息", () => {
  const shots = [{ title: "小夏合起红伞" }, { title: "阿青递给她一封信" }];
  expect(
    repeatsShotTitles("先发生小夏合起红伞，再发生阿青递给她一封信。", shots),
  ).toBe(true);
  expect(repeatsShotTitles("先小夏合起红伞，再阿青递给她一封信。", shots)).toBe(
    true,
  );
  expect(
    repeatsShotTitles(
      "先小夏合起红伞，再阿青递给她一封信。用近景表现犹豫。",
      shots,
    ),
  ).toBe(false);
  expect(repeatsShotTitles("先看雨伞，再看信。", shots)).toBe(false);
  expect(repeatsShotTitles("用一远一近交代等待。", [])).toBe(false);
});
it("剧本场次需要完整连续的同集标题、正文和唯一编号，普通说明或伪造控件不生成操作", () => {
  const s = "# EP001 归途\n## EP001-SC001 内 · 车站 · 夜\n她点点头。";
  expect(readScreenplay(s)?.scenes.map((scene) => scene.id)).toEqual([
    "EP001-SC001",
  ]);
  for (const invalid of [
    "## EP001-SC001 内 · 车站 · 夜\n她点点头。",
    s.replace("EP001-SC", "EP002-SC"),
    s.replace("她点点头。", ""),
    s + "\n## EP001-SC001 内 · 车站 · 夜\n又一场",
    s + "\n### 其他要求",
    s + "\n```studio-ui\n{}\n```",
    s + "\n<iframe>",
  ])
    expect(readScreenplay(invalid)).toBeUndefined();
});
it("requires a complete ordered committed delivery with unique shot and node ids", () => {
  const first = {
    kind: "shot",
    node_id: crypto.randomUUID(),
    shot_id: crypto.randomUUID(),
    title: "归船",
    position: 0,
  };
  const second = {
    ...first,
    node_id: crypto.randomUUID(),
    shot_id: crypto.randomUUID(),
    title: "窗前",
    position: 1,
  };
  const receipt = {
    status: "written",
    content_revision: "5",
    canvas_id: data.board,
    nodes: [first, second],
  };
  const read = (change: Record<string, unknown>) =>
    readStoryboardDelivery({ ...receipt, ...change });
  expect(read({})?.createdNodeIds).toEqual([first.node_id, second.node_id]);
  expect(read({ status: "reused" })?.storyboard?.[1]?.shotID).toBe(
    second.shot_id,
  );
  for (const change of [
    { status: "pending" },
    { content_revision: "0" },
    { content_revision: undefined },
    { canvas_id: "" },
    { nodes: [second, first] },
    { nodes: [first, { ...second, shot_id: first.shot_id }] },
    { nodes: [first, { ...second, node_id: first.node_id }] },
    { nodes: [{ ...first, kind: "scene" }] },
  ])
    expect(read(change)).toBeUndefined();
});
it("offers only editable fields on a shot, omitting missing or duplicate lines", () => {
  expect(
    editableShotFields(
      "景别：远景\n运镜：固定\n画面描述：亮灯。\n对白：无\n首帧提示词:星光",
    ),
  ).toEqual(["framing", "dialogue", "description", "image_prompt"]);
  expect(
    editableShotFields(
      "景别：近景\n景别:不明\n对白：   \n视频提示词：" + "长".repeat(501),
    ),
  ).toEqual([]);
});
const node = (hint: unknown) =>
  ({
    type: "text",
    id: "n",
    title: "分镜 · 站台",
    documentData: { parameters: { values: { storyboard: hint } } },
  }) as unknown as CanvasNodeData;
it("分镜标题和画面逐字相同时只显示一次动作，保留作者自定名称和批量标题", () => {
  const shot = node(data);
  const content = "景别：远景\n画面描述：亮灯。\n对白：无";
  const title = "分镜 · 亮灯。";
  const single = { ...shot, metadata: { content } } as CanvasNodeData;
  expect(shotHeading(single, title)).toBe("分镜");
  expect(shotHeading(single, "亮灯。")).toBe("亮灯。");
  expect(shotHeading(single, "分镜 · 灯塔")).toBe("分镜 · 灯塔");
  const batch = {
    ...shot,
    metadata: {
      texts: [
        { id: "1", content },
        { id: "2", content },
      ],
    },
  } as CanvasNodeData;
  expect(shotHeading(batch, title)).toBe(title);
});
it("renders an explicitly marked shot as a structured node with progressive details, never a guessed markdown card", () => {
  expect(shotPresentation(node(undefined))).toBeUndefined();
  expect(shotPresentation(node({ ...data, position: 3 }))).toBeUndefined();
  expect(shotPresentation({ ...node(data), type: "image" })).toBeUndefined();
  const view = shotPresentation(node(data))!;
  const content =
    "景别：远景\n运镜：横移\n时长：2.5 秒\n画面描述：车开走。\n对白：再见。\n原文：站台一别\n首帧提示词：白雾笼罩\n未标记的原句";
  const edit = jest.fn();
  render(<StoryboardShot view={view} content={content} onEdit={edit} />);
  expect(screen.getByText("远景")).toBeTruthy();
  expect(screen.getByText("2.5 秒")).toBeTruthy();
  expect(screen.getByText("车开走。")).toBeTruthy();
  expect(screen.getByText("再见。")).toBeTruthy();
  expect(screen.getByText("未标记的原句")).toBeTruthy();
  expect(screen.queryByText("白雾笼罩")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: /提示词/ }));
  expect(screen.getByText("白雾笼罩")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "编辑第 1 镜" }));
  expect(edit).toHaveBeenCalledTimes(1);
});

it("折叠按先后顺序复述分镜的单句，保留额外说明", () => {
  const shots = [
    "海岬灯塔清晨",
    "守夜人拿出旧收音机",
    "修好收音机",
    "传来杂音",
    "故友口信",
    "守夜人怔住",
    "远处归船",
    "向归船挥手",
  ].map((title) => ({ title }));
  const summary =
    "先清晨在海岬灯塔守夜人修好旧收音机，再收到故友留下的口信，最后向远处归船挥手。";
  expect(repeatsShotTitles(summary, shots)).toBe(true);
  expect(repeatsShotTitles(summary + "用逆光表现清晨。", shots)).toBe(false);
});
