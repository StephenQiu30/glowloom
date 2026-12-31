import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, jest } from "@jest/globals";
import { mockFn, resetTestMocks } from "../../../test-mocks";
import {
  recordFact,
  proofText,
  place,
  subjectOptions,
} from "@/components/conversations/scene-review-state";

const script = {
  getScriptWorkspace: mockFn(),
  listScriptEpisodes: mockFn(),
  adoptScriptVersion: mockFn(),
  getScriptEpisodeSourceText: mockFn(),
};
const occurrence = {
  previewEpisodeLines: mockFn(),
  getScriptOccurrenceSheet: mockFn(),
  queryScriptOccurrences: mockFn(),
  confirmEpisodeLines: mockFn(),
  decideScriptOccurrences: mockFn(),
};
jest.doMock("@/api/script", () => script);
jest.doMock("@/api/scriptOccurrence", () => occurrence);
const { SceneOccurrences } =
  require("@/components/conversations/scene-occurrences") as typeof import("@/components/conversations/scene-occurrences");

const position = {
  scene_no: 1,
  episode_no: 1,
  episode_id: "epi",
  scene_key: "s",
  structure_id: "h",
  heading: "第一场 港口",
  status: "pending",
};
const queue = {
  coverage: { scenes: 1, verified: 0, lines: 2, reviewed: 0, complete: false },
  queue: [position],
  revision: "hash",
  script_version_id: "v1",
};
const lines = [
  { key: "s", text: "第一场 港口", type: "heading" },
  { key: "i", text: "💍姐姐望向海面。", type: "action" },
];
const sheet = {
  revision: "hash",
  position,
  lines,
  decision: { facts: [], reviewed: [] },
  subjects: [{ kind: "character", id: "sister", name: "青岚" }],
};
beforeEach(() => {
  resetTestMocks();
  script.getScriptWorkspace.mockResolvedValue({
    state: { adopted_version_id: "v1", revision: 4 },
  });
  script.listScriptEpisodes.mockResolvedValue({
    head: { confirmed_split_set_id: "split", split_revision: 1 },
    episodes: [{ seq_no: 1, id: "epi", title: "港口" }],
  });
  occurrence.queryScriptOccurrences.mockResolvedValue(queue);
  occurrence.getScriptOccurrenceSheet.mockResolvedValue(sheet);
});
it("counts scalars, disambiguates names and groups only identical facts", () => {
  const line = lines[1],
    q = proofText(line, "text", 1, "姐姐")!;
  expect(q.end).toBe(3);
  expect(proofText(line, "text", 2, "姐姐")).toBeUndefined();
  expect(proofText(line, "text", 0, "她")).toBeUndefined();
  expect(place(position)).toBe("第 1 集 · 第 1 场 · 港口");
  const subjects = subjectOptions([
    { id: "111111", kind: "character", name: "林" },
    { id: "222222", kind: "character", name: "林" },
  ]);
  expect(subjects[0].label).not.toBe(subjects[1].label);
  const f = {
    subject_id: "a",
    relation: "visible",
    polarity: "positive",
    narrative: "present",
    quotes: [q],
    rejected: false,
  };
  const records = recordFact([f], f);
  expect(records[0].quotes).toHaveLength(1);
  expect(recordFact(records, { ...f, narrative: "flashback" })).toHaveLength(2);
  expect(
    recordFact(records, { ...f, quotes: [{ ...q, line_key: "j" }] })[0].quotes,
  ).toHaveLength(2);
  expect(recordFact(records, { ...f, rejected: true })).toEqual([
    { ...f, rejected: true },
  ]);
});
it("only sends an explicitly verified empty scene and retries the same request after loss", async () => {
  occurrence.decideScriptOccurrences
    .mockRejectedValueOnce(new Error("lost"))
    .mockResolvedValueOnce({ review_revision: 1 });
  render(<SceneOccurrences pid="project" writable />);
  fireEvent.click(await screen.findByRole("button", { name: /第 1 集/ }));
  const done = await screen.findByRole("button", { name: "完成核对" });
  const disabled = () => done.hasAttribute("disabled");
  expect(disabled()).toBe(true);
  fireEvent.click(screen.getByRole("checkbox", { name: "核对第1行" }));
  fireEvent.click(screen.getByRole("checkbox", { name: "核对第2行" }));
  expect(disabled()).toBe(true);
  fireEvent.click(screen.getByRole("checkbox", { name: /确认本场/ }));
  expect(disabled()).toBe(false);
  fireEvent.click(done);
  fireEvent.click(await screen.findByRole("button", { name: "重试原请求" }));
  await screen.findByRole("button", { name: /第 1 集/ });
  expect(occurrence.decideScriptOccurrences).toHaveBeenCalledTimes(2);
  const [before, again] = occurrence.decideScriptOccurrences.mock.calls;
  expect(again).toEqual(before);
  expect(before[1]).toMatchObject({
    expected_revision: "hash",
    structure_id: "h",
    scene_key: "s",
    decision: {
      status: "verified",
      empty_scene: true,
      reviewed: ["s", "i"],
      facts: [],
    },
  });
});
it("displays unresolved coverage and prevents writes in read-only mode", async () => {
  render(<SceneOccurrences pid="project" writable={false} />);
  fireEvent.click(await screen.findByRole("button", { name: "按主体查询" }));
  await screen.findByText(/还有内容未核对/);
  fireEvent.click(screen.getByRole("button", { name: "返回核对清单" }));
  fireEvent.click(await screen.findByRole("button", { name: /第 1 集/ }));
  await screen.findByText(lines[1].text);
  expect(screen.queryByRole("button", { name: "补录关系" })).toBeNull();
  expect(screen.queryByRole("button", { name: "保存进度" })).toBeNull();
});
it("keeps episode line classifications bound to the viewed edition without reposting text", async () => {
  occurrence.queryScriptOccurrences.mockResolvedValue({
    ...queue,
    queue: [],
    coverage: { ...queue.coverage, missing_structures: ["epi"] },
  });
  occurrence.previewEpisodeLines.mockResolvedValue({
    episode_id: "epi",
    script_version_id: "v1",
    script_revision: 4,
    episode_revision: 1,
    source_hash: "proof",
    structure_version: 0,
    lines: lines.map((l) => ({ ...l, suggested: l.type })),
  });
  render(<SceneOccurrences pid="project" writable />);
  fireEvent.click(await screen.findByRole("button", { name: "核对分场" }));
  fireEvent.click(await screen.findByRole("button", { name: "确认分场" }));
  await waitFor(() =>
    expect(occurrence.confirmEpisodeLines).toHaveBeenCalledTimes(1),
  );
  expect(occurrence.confirmEpisodeLines.mock.calls[0][1]).toMatchObject({
    episode_id: "epi",
    script_version_id: "v1",
    script_revision: 4,
    source_hash: "proof",
    choices: [
      { key: "s", type: "heading" },
      { key: "i", type: "action" },
    ],
  });
  expect(
    JSON.stringify(occurrence.confirmEpisodeLines.mock.calls),
  ).not.toContain("姐姐");
});

it("自动建议不会直接写入，排除后随作者决定保存", async () => {
  const fact = {
    kind: "character",
    subject_id: "sister",
    relation: "visible",
    polarity: "positive",
    narrative: "present",
    rejected: false,
    quotes: [proofText(lines[1], "text", 1, "姐姐")],
  };
  occurrence.getScriptOccurrenceSheet.mockResolvedValue({
    ...sheet,
    suggestions: [fact],
  });
  occurrence.decideScriptOccurrences.mockResolvedValue({ review_revision: 1 });
  render(<SceneOccurrences pid="project" writable />);
  fireEvent.click(await screen.findByRole("button", { name: /第 1 集/ }));
  fireEvent.click(await screen.findByRole("button", { name: "排除" }));
  expect(occurrence.decideScriptOccurrences).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "保存进度" }));
  await waitFor(() =>
    expect(occurrence.decideScriptOccurrences).toHaveBeenCalled(),
  );
  expect(
    occurrence.decideScriptOccurrences.mock.calls[0][1].decision.facts,
  ).toEqual([{ ...fact, rejected: true }]);
});

it("跨集变化显示前次线索，不把未分场建议当作已确认出场", async () => {
  occurrence.queryScriptOccurrences.mockImplementation(
    async (_p: unknown, q: API.OccurrenceQuery) =>
      q.timeline
        ? {
            ...queue,
            visible_scenes: 0,
            voice_scenes: 0,
            mention_scenes: 0,
            items: [
              {
                automatic: true,
                position: {
                  status: "unstructured",
                  episode_no: 3,
                  episode_id: "e3",
                },
                subject: { name: "小雨" },
                relation: "betrays",
                object: { name: "林青" },
                previous: {
                  scene_no: 0,
                  episode_no: 1,
                  automatic: true,
                  subject: { name: "林青" },
                  relation: "allies",
                },
                evidence: [{ quote: { text: "小雨背叛林青" } }],
              },
            ],
          }
        : queue,
  );
  render(<SceneOccurrences pid="project" writable={false} />);
  fireEvent.click(await screen.findByRole("button", { name: "跨集变化" }));
  await screen.findByText(/待核对 · 小雨 · 背叛 · 林青/);
  screen.getByText(/前次建议 · 第 1 集/);
  screen.getByText(/已确认在场或使用 0 场/);
  expect(screen.queryByText(/第 0 场/)).toBeNull();
  expect(screen.queryByText("核对原文")).toBeNull();
});

it("采纳身份揭晓时保留代词和先行词的两处证据", async () => {
  const prior = { key: "a", text: "青岚推门。", type: "action" };
  const current = { key: "b", text: "她原来就是小雨。", type: "action" };
  const quotes = [current, prior].map((l) => proofText(l, "text", 0, l.text));
  occurrence.getScriptOccurrenceSheet.mockResolvedValue({
    ...sheet,
    lines: [lines[0], prior, current],
    subjects: [
      ...sheet.subjects,
      { kind: "character", id: "rain", name: "小雨" },
    ],
    suggestions: [
      {
        kind: "character",
        subject_id: "sister",
        object_id: "rain",
        relation: "identity_reveal",
        polarity: "positive",
        narrative: "present",
        quotes,
      },
    ],
  });
  occurrence.decideScriptOccurrences.mockResolvedValue({ review_revision: 1 });
  render(<SceneOccurrences pid="project" writable />);
  fireEvent.click(await screen.findByRole("button", { name: /第 1 集/ }));
  await screen.findByText(/指代依据 · 青岚推门/);
  fireEvent.click(screen.getByRole("button", { name: "采纳" }));
  fireEvent.click(screen.getByRole("button", { name: "保存进度" }));
  await waitFor(() =>
    expect(occurrence.decideScriptOccurrences).toHaveBeenCalled(),
  );
  const decision = occurrence.decideScriptOccurrences.mock.calls[0][1].decision;
  expect(decision.reviewed.sort()).toEqual(["a", "b"]);
  expect(decision.facts[0].quotes).toEqual(quotes);
});

it("从剧本当前集进入分场，保存后仍停在同一集且正文保持原文", async () => {
  const title = "## EPISODE 9";
  const heading = "### EXT. YARD – DAY";
  script.listScriptEpisodes.mockResolvedValue({
    head: { confirmed_split_set_id: "split", split_revision: 1 },
    episodes: [{ seq_no: 9, id: "ninth", title }],
  });
  occurrence.queryScriptOccurrences.mockResolvedValue({
    ...queue,
    queue: [],
    coverage: { ...queue.coverage, missing_structures: ["ninth"] },
  });
  occurrence.previewEpisodeLines.mockResolvedValue({
    episode_id: "ninth",
    title,
    script_version_id: "v1",
    script_revision: 4,
    episode_revision: 1,
    source_hash: "proof",
    structure_version: 0,
    lines: [{ key: "h", text: heading, suggested: "heading" }],
  });
  occurrence.confirmEpisodeLines.mockResolvedValue({ structure_version: 1 });
  const { rerender } = render(
    <SceneOccurrences pid="project" writable initialEpisodeId="ninth" />,
  );
  expect(
    (await screen.findByRole("combobox", { name: "分集" })).textContent,
  ).toBe("第 9 集 · EPISODE 9");
  expect(await screen.findByText("第 9 集 · EPISODE 9 · 待分场")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "核对分场" }));
  await screen.findByText("EPISODE 9 · 分场核对");
  expect(screen.getByText(heading)).toBeTruthy();
  // Refreshing the parent reader may reset its scroll anchor.
  rerender(<SceneOccurrences pid="project" writable />);
  occurrence.queryScriptOccurrences.mockResolvedValue({
    ...queue,
    queue: [{ ...position, episode_id: "ninth", episode_no: 9, heading }],
  });
  fireEvent.click(screen.getByRole("button", { name: "确认分场" }));
  await screen.findByRole("button", { name: /第 9 集 · 第 1 场 · EXT. YARD/ });
  expect(
    occurrence.queryScriptOccurrences.mock.calls.at(-1)?.[1],
  ).toMatchObject({ episode_id: "ninth" });
  expect(screen.queryByText(/###/)).toBeNull();
});

it("查看证据返回时保留跨集条件，剧本切版后清空旧筛选与游标", async () => {
  occurrence.queryScriptOccurrences.mockResolvedValue({
    ...queue,
    items: [{ position, subject: { name: "青岚" }, evidence: [] }],
  });
  render(<SceneOccurrences pid="project" writable initialEpisodeId="epi" />);
  fireEvent.click(await screen.findByRole("button", { name: "跨集变化" }));
  fireEvent.click(
    await screen.findByRole("button", { name: /第 1 集 · 第 1 场/ }),
  );
  fireEvent.click(await screen.findByRole("button", { name: "返回出场列表" }));
  expect(
    (await screen.findByRole("button", { name: "跨集变化" })).getAttribute(
      "aria-pressed",
    ),
  ).toBe("true");
  expect(
    occurrence.queryScriptOccurrences.mock.calls.at(-1)?.[1],
  ).toMatchObject({ timeline: true, through_episode: "epi" });
  fireEvent.click(
    await screen.findByRole("button", { name: /第 1 集 · 第 1 场/ }),
  );
  script.getScriptWorkspace.mockResolvedValue({
    state: { adopted_version_id: "v2" },
  });
  script.listScriptEpisodes.mockResolvedValue({
    head: { confirmed_split_set_id: "new" },
    episodes: [{ seq_no: 1, id: "new", title: "第一集 新章" }],
  });
  occurrence.queryScriptOccurrences.mockResolvedValue({
    ...queue,
    script_version_id: "v2",
    queue: [],
  });
  fireEvent.click(await screen.findByRole("button", { name: "返回出场列表" }));
  expect(
    (await screen.findByRole("combobox", { name: "分集" })).textContent,
  ).toBe("全部分集");
  expect(
    occurrence.queryScriptOccurrences.mock.calls.at(-1)?.[1],
  ).toMatchObject({ queue: true, episode_id: undefined, cursor: undefined });
});

it("只提交本行明确采纳的说话人与版本，不自动绑定同名台词", async () => {
  occurrence.queryScriptOccurrences.mockResolvedValue({
    ...queue,
    queue: [],
    coverage: { ...queue.coverage, missing_structures: ["epi"] },
  });
  occurrence.previewEpisodeLines.mockResolvedValue({
    episode_id: "epi",
    script_version_id: "v1",
    script_revision: 4,
    episode_revision: 1,
    source_hash: "proof",
    structure_version: 0,
    characters: [
      { kind: "character", id: "a", name: "Alice Stone", version_id: "v2" },
    ],
    lines: [
      { ...lines[0], suggested: "heading" },
      ...["a1", "a2"].map((key) => ({
        key,
        text: "ALICE: Where?",
        suggested: "dialogue",
        speaker: "ALICE",
        speaker_candidate_id: "a",
      })),
    ],
  });
  render(<SceneOccurrences pid="project" writable />);
  fireEvent.click(await screen.findByRole("button", { name: "核对分场" }));
  fireEvent.click(
    await screen.findByRole("button", { name: "第2行绑定 Alice Stone" }),
  );
  expect(screen.getByText("已绑定 1 / 2 行台词")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "确认分场" }));
  await waitFor(() =>
    expect(occurrence.confirmEpisodeLines).toHaveBeenCalledTimes(1),
  );
  expect(
    occurrence.confirmEpisodeLines.mock.calls[0][1].choices.slice(1),
  ).toEqual([
    {
      key: "a1",
      type: "dialogue",
      speaker_binding: { character_id: "a", version_id: "v2" },
    },
    { key: "a2", type: "dialogue" },
  ]);
});

it("复核时保留旧版，仅在明确解除后提交清除请求，筛选不改变行序", async () => {
  occurrence.queryScriptOccurrences.mockResolvedValue({
    ...queue,
    queue: [],
    coverage: { ...queue.coverage, missing_structures: ["epi"] },
  });
  occurrence.previewEpisodeLines.mockResolvedValue({
    episode_id: "epi",
    script_version_id: "v1",
    script_revision: 5,
    episode_revision: 4,
    source_hash: "proof",
    structure_version: 1,
    requires_ack: true,
    characters: [
      { kind: "character", id: "a", name: "Alice Stone", version_id: "v3" },
    ],
    lines: [
      { key: "h", text: "港口。", suggested: "action" },
      {
        key: "say",
        text: "ALICE: Where?",
        suggested: "voiceover",
        speaker: "ALICE",
        speaker_candidate_id: "a",
        speaker_binding: { character_id: "a", version_id: "v2" },
      },
    ],
  });
  render(<SceneOccurrences pid="project" writable />);
  fireEvent.click(await screen.findByRole("button", { name: "核对分场" }));
  fireEvent.click(await screen.findByRole("checkbox", { name: "只看台词" }));
  expect(screen.queryByText("港口。")).toBeNull();
  expect(
    screen.getByRole("combobox", { name: "第2行说话人" }).textContent,
  ).toContain("已固定旧版");
  fireEvent.click(screen.getByRole("button", { name: "第2行解除绑定" }));
  const confirm = screen.getByRole("button", { name: "确认分场" });
  expect(confirm.hasAttribute("disabled")).toBe(true);
  fireEvent.click(screen.getByRole("checkbox", { name: /确认重新分场/ }));
  fireEvent.click(confirm);
  await waitFor(() =>
    expect(occurrence.confirmEpisodeLines).toHaveBeenCalledTimes(1),
  );
  expect(occurrence.confirmEpisodeLines.mock.calls[0][1]).toMatchObject({
    ack_invalidate: true,
    choices: [
      { key: "h", type: "action" },
      { key: "say", type: "voiceover", clear_speaker: true },
    ],
  });
  expect(
    JSON.stringify(occurrence.confirmEpisodeLines.mock.calls),
  ).not.toContain("v3");
});
