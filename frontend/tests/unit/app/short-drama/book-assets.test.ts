import { expect, it, jest } from "@jest/globals";
import {
  scriptCast,
  scriptPlaces,
  requiresReview,
  evidenceForEpisode,
  sourceClue,
  reviewSource,
  assetFailure,
  blocksBookDispatch,
  bookIssue,
  bookRetries,
  bookArchiveRuns,
  sameRoleNames,
  processBookGroups,
  sameQuotedProp,
  matchingAssets,
  bookPlan,
  selectedBookParts,
  bookAssetManifest,
  checkedAssetPreviews,
  cardReviewReason,
  mergeReferences,
  reuseFromScript,
} from "@/app/short-drama/book-assets";
import type { openLibraryAsset } from "@/api/bible";
import { openDefinitionNode } from "@/app/short-drama/definition-node";
import { checkedNodes } from "@/components/conversations/asset-delivery";
import { RequestError } from "@/lib/request";
import {
  readBookReceipt,
  retryableBookRun,
} from "@/app/short-drama/book-asset-runs";
const id = (n: number) =>
  "50000000-0000-4000-8000-" + String(n).padStart(12, "0");
const episode = {
  project_id: id(1),
  script_version_id: id(2),
  split_set_id: id(3),
  id: id(4),
  seq_no: 1,
  span_start: 507,
  span_end: 920,
};
const source = { id: id(5), source_lineage_id: id(6), char_count: 920 };
it("全稿校验后只向连续的选集派发，过期的选集不能回落至全剧", () => {
  const eps = [
    episode,
    { ...episode, id: id(7), seq_no: 2, span_start: 920, span_end: 1000 },
    { ...episode, id: id(8), seq_no: 3, span_start: 1000, span_end: 1171 },
  ];
  const plan = bookPlan(id(1), id(2), eps, { ...source, char_count: 1171 });
  expect(selectedBookParts(plan)).toEqual(plan);
  expect(selectedBookParts(plan, [episode.id])).toEqual([plan[0]]);
  expect(selectedBookParts(plan, [id(7), id(8)])).toEqual(plan.slice(1));
  for (const bad of [
    [],
    [id(0)],
    [id(7), id(7)],
    [id(7), episode.id],
    [episode.id, id(8)],
  ])
    expect(() => selectedBookParts(plan, bad)).toThrow();
});
const pin = {
  version_id: id(2),
  source_id: id(5),
  lineage_id: id(6),
  start: 507,
  end: 920,
};
it("跳过卷首，精确绑定分集和来源，拒绝越界、跨版本及不连续的覆盖", () => {
  expect(bookPlan(id(1), id(2), [episode], source)[0]?.pin).toEqual(pin);
  for (const change of [
    { span_end: 1000 },
    { script_version_id: id(7) },
    { span_start: -1 },
    { span_start: 920 },
  ])
    expect(() =>
      bookPlan(id(1), id(2), [{ ...episode, ...change }], source),
    ).toThrow();
  expect(() =>
    bookPlan(
      id(1),
      id(2),
      [episode, { ...episode, id: id(8), span_start: 921, span_end: 950 }],
      { ...source, char_count: 950 },
    ),
  ).toThrow();
});
it("核对独立候选的分集、顺序和范围，拒绝混用画布回执", () => {
  const card = {
    title: "Mira",
    kind: "character",
    candidate_id: id(9),
    position: 0,
  };
  const saved = {
    source: pin,
    status: "staged",
    canvas_id: id(8),
    episode_id: id(4),
    candidates: [card],
  };
  expect(checkedNodes(saved, id(8), pin, id(4))).toEqual([
    { kind: "character", title: "Mira", node: id(9) },
  ]);
  for (const override of [
    { episode_id: id(6) },
    { canvas_id: id(1) },
    { source: { ...pin, end: 919 } },
    { nodes: [card] },
    { candidates: [{ ...card, position: 1 }] },
    { candidates: [{ ...card, node_id: id(7), candidate_id: undefined }] },
    { candidates: [card, { ...card, position: 1 }] },
  ])
    expect(() =>
      checkedNodes({ ...saved, ...override }, id(8), pin, id(4)),
    ).toThrow();
  expect(() => checkedNodes(saved, id(8), pin)).toThrow();
});
it("已有项目只有对应画布和选文的实际落卡回执才可入库", () => {
  const card = { title: "Aurelia", kind: "character", node_id: id(9) };
  const draft = {
    source: pin,
    canvas_id: id(8),
    status: "written",
    nodes: [card],
  };
  expect(checkedNodes(draft, id(8), pin)).toHaveLength(1);
  for (const change of [
    { source: { ...pin, end: 919 } },
    { status: "pending" },
    { canvas_id: id(7) },
    { nodes: [] },
    { nodes: [card, card] },
    { nodes: [{ ...card, kind: "shot" }] },
  ])
    expect(() => checkedNodes({ ...draft, ...change }, id(8), pin)).toThrow();
});
it("只追加新引用，同一角色的版本冲突必须复核，保留已选造型", () => {
  const role = { kind: "character", entry_id: id(3), version_id: id(5) };
  const selected = { ...role, image_id: id(7), image_revision: 1 };
  const prop = { kind: "prop", entry_id: id(6), version_id: id(8) };
  expect(mergeReferences([selected], [role, prop, prop])).toEqual([
    selected,
    prop,
  ]);
  expect(() =>
    mergeReferences([selected], [{ ...role, version_id: id(8) }]),
  ).toThrow();
});

it("只用有年龄介绍且唯一的剧本全名复用短称，保留重名冲突", () => {
  const names = scriptCast(
    "ANNA BLAKE (32, artist), 5-year-old IRIS BROOK, 7-year-old daughter, KARA WOLF. A NEW DAY",
  );
  expect(names).toEqual(["ANNA BLAKE", "IRIS BROOK", "KARA WOLF"]);
  expect(sameRoleNames("iris", names)).toEqual(["iris", "IRIS BROOK"]);
  expect(sameRoleNames("Iris Bond", names)).toEqual(["Iris Bond"]);
  expect(sameRoleNames("iris", [...names, "IRIS FOX"])).toEqual(["iris"]);
});

it("提及、指令矛盾和翻译标题只保留候选，带动作的出镜描述可以入库", () => {
  const body = "ALEX raises her SILVER FOB. The intercom rings.";
  expect(
    requiresReview(
      "character",
      "Morgan",
      "仅被提及，不出镜不发声；按规则不建卡。",
      body,
    ),
  ).toBe(true);
  expect(
    requiresReview("prop", "银色钥匙扣", "ALEX raises her SILVER FOB.", body),
  ).toBe(true);
  expect(
    requiresReview("prop", "silver fob", "Alex raises her SILVER FOB.", body),
  ).toBe(false);
  expect(
    requiresReview("character", "Alex", "出镜但无台词，原文仅提及其名。", body),
  ).toBe(false);
  expect(
    requiresReview("character", "Morgan", "【仅提及】无独立动作。", body),
  ).toBe(true);
  expect(
    requiresReview("character", "Alex", "仅画外音，未出镜。", "ALEX (V.O.)"),
  ).toBe(false);
  expect(requiresReview("prop", "白伞", "举起一把白伞", "她举起一把白伞")).toBe(
    false,
  );
});
it("卡片格式错误和交付失败提示区分，隐藏内部异常", () => {
  expect(assetFailure("domain_contract_mismatch")).toContain("卡片");
  expect(assetFailure("domain_dependency_unavailable")).toContain("回执");
  expect(assetFailure("lease_expired_recovered")).toContain("对账");
  expect(assetFailure("lease_expired_recovered")).toContain("新请求");
  expect(
    assetFailure("provider_pre_send_failed", "private route details"),
  ).toContain("切换解析模型");
  expect(assetFailure("secret_detail")).not.toContain("secret_detail");
});
it("只有本集原文能支撑的名称才允许自动采纳，整段无关外语不能混入", () => {
  const body =
    "INT. CENTRAL HALL – DAY\nALEX taps Mira's positioning wristband.";
  expect(
    requiresReview("character", "BERTA", "ALEX smiles at her.", body),
  ).toBe(true);
  expect(requiresReview("location", "CITY PARK", "Trees", body)).toBe(true);
  expect(requiresReview("prop", "Mira's red kite", "ALEX taps it.", body)).toBe(
    true,
  );
  expect(
    requiresReview("prop", "Alex's positioning wristband", "Alex taps", body),
  ).toBe(true);
  expect(
    requiresReview("prop", "Mira’s positioning wristband", "Taps", body),
  ).toBe(false);
  expect(requiresReview("character", "Lex", "Short name", body)).toBe(true);
  expect(
    requiresReview("character", "Alex Smith", "Acts", body, ["ALEX SMITH"]),
  ).toBe(false);
  expect(
    requiresReview("character", "Alex Jones", "Acts", body, ["ALEX SMITH"]),
  ).toBe(true);
  expect(
    requiresReview("character", "Alex Smith", "Acts", body, [
      "ALEX JONES",
      "ALEX SMITH",
    ]),
  ).toBe(true);
  expect(requiresReview("character", "小月", "说话", "小月举伞")).toBe(false);
  expect(requiresReview("location", "Central Hall", "", body)).toBe(false);
  expect(scriptCast("ALEX SMITH (40s, teacher)")).toEqual(["ALEX SMITH"]);
});

it("原文可补回漏卡的说话人、完整场头和明确所属的道具，不凭提及推断出场", () => {
  const item = (kind: API.Kind, name: string, n: number) => ({
    name,
    head: {
      id: id(n),
      project_id: id(1),
      kind,
      current_version_id: id(n + 50),
      confirmed_version_id: id(n + 50),
    },
  });
  const chars = [
    item("character", "ALEX LEE", 2),
    item("character", "Robin", 3),
  ];
  const entries = new Map<"character" | "location" | "prop", API.Summary[]>([
    ["character", chars],
    [
      "location",
      [item("location", "TOWER – OFFICE", 4), item("location", "TOWER", 5)],
    ],
    [
      "prop",
      [
        item("prop", "ALEX LEE’S SILVER WATCH", 6),
        item("prop", "Robin's silver watch", 7),
        item("prop", "watch", 8),
      ],
    ],
  ]);
  const body =
    "### INT. TOWER - OFFICE – DAY\n**ALEX (V.O.)**\nRobin is missing.\nHe taps Alex's silver watch.";
  expect(reuseFromScript(id(1), "角色：Robin", [], entries, [])).toEqual([]);
  const refs = reuseFromScript(id(1), body, ["ALEX LEE"], entries, []);
  expect(refs.map((r) => r.entry_id).sort()).toEqual([id(2), id(4), id(6)]);
  expect(
    reuseFromScript(
      id(1),
      "Robin only mentions Alex.",
      ["ALEX LEE"],
      entries,
      [],
    ),
  ).toEqual([]);
  expect(reuseFromScript(id(10), body, ["ALEX LEE"], entries, [])).toEqual([]);
  expect(
    reuseFromScript(id(1), body, ["ALEX LEE", "ALEX LANE"], entries, []).map(
      (r) => r.entry_id,
    ),
  ).toEqual([id(4)]);
  chars.push(item("character", "Alex", 9));
  const homonyms = ["ALEX LEE", "ALEX LANE"];
  expect(
    reuseFromScript(id(1), body, homonyms, entries).map((r) => r.entry_id),
  ).toEqual([id(4)]);
  expect(requiresReview("character", "Alex", "", body, homonyms)).toBe(true);
  expect(
    requiresReview(
      "character",
      "Alex Lane",
      "",
      "**ALEX LANE**\n\nStop.",
      homonyms,
    ),
  ).toBe(false);
  expect(
    reuseFromScript(id(1), body, ["ALEX LEE"], entries, []).some(
      (r) => r.kind === "character",
    ),
  ).toBe(false);
  chars.pop();
  chars[0]!.head.current_version_id = id(53);
  expect(
    reuseFromScript(id(1), body, ["ALEX LEE"], entries, []).some(
      (r) => r.kind === "character",
    ),
  ).toBe(false);
});

it("复用复合场头两处和无台词动作主体，排除对白里转述的动作", () => {
  const item = (kind: API.Kind, name: string, n: number) => ({
    name,
    head: {
      id: id(n),
      project_id: id(1),
      kind,
      current_version_id: id(50 + n),
      confirmed_version_id: id(50 + n),
    },
  });
  const entries = new Map<"character" | "prop" | "location", API.Summary[]>([
    [
      "character",
      [
        item("character", "MIRA LEE", 2),
        item("character", "JACK", 3),
        item("character", "JILL", 4),
      ],
    ],
    [
      "location",
      [item("location", "CENTRAL ROAD", 5), item("location", "JACK'S CAR", 6)],
    ],
  ]);
  const text =
    "### I/E. CENTRAL ROAD / JACK’S CAR – NIGHT\nJack slams his foot on the pedal, with Mira leaning against him.\n**JACK**\n\nJill walks through the door.\nCaller ID: Jill.";
  expect(
    Array.from(
      new Set(
        reuseFromScript(id(1), text, ["MIRA LEE"], entries).map(
          (r) => r.entry_id,
        ),
      ),
    ).sort(),
  ).toEqual([id(2), id(3), id(5), id(6)]);
});
it("无台词的同一人物可以凭原文中的明确动作复用，引用、电话标签和同名简称不算出镜", () => {
  const head = {
    id: id(10),
    project_id: id(1),
    kind: "character" as const,
    current_version_id: id(12),
    confirmed_version_id: id(12),
  };
  const entries = new Map<"character", API.Summary[]>([
    ["character", [{ name: "JILL", head }]],
  ]);
  const refs = (body: string, names = ["JILL STONE"]) =>
    reuseFromScript(id(1), body, names, entries);
  for (const line of [
    "Jill Stone beams, slipping her fingers into his.",
    "Jill hooks a finger into Lee’s collar.",
    "Nora walks, carrying purple-faced Jill in her arms, blue-lipped Kai on her back.",
    "Nora walks, carrying Kai in her arms, blue-lipped Jill on her back.",
    "Nora lifts an unconscious Jill Stone off the ground.",
    "At the door, Jill grips the handle.",
    "Suddenly, Jill rushes out and disappears.",
  ]) {
    expect(refs("### INT. HALL – NIGHT\n" + line)).toEqual([
      { kind: "character", entry_id: id(10), version_id: id(12) },
    ]);
  }
  for (const line of [
    "Caller ID: Jill Stone.",
    "Jill Stone’s handkerchief falls on the ground.",
    "The screen reads “Jill hooks the rope.”",
    "**LEE**\n\nJill Stone beams, right?",
    "He asks if Jill rushes out.",
    "Nora carries Jill Stone’s doll in her arms.",
    "Nora carries a photo of Jill on her back.",
    "Nora imagines carrying Jill in her arms.",
    "Jill Stone's voice filters through.",
    "Jill beams?",
    "If I'm gone, Jill rushes out.",
  ])
    expect(refs(line)).toEqual([]);
  expect(refs("Jill beams.", ["JILL STONE", "JILL WEST"])).toEqual([]);
});
it("同名人物的简称不能把已有设备自动补到另一集", () => {
  const title = "Mira’s holographic pad";
  const entries = new Map<"prop", API.Summary[]>([
    [
      "prop",
      [
        {
          name: title,
          head: {
            id: id(5),
            project_id: id(1),
            kind: "prop",
            current_version_id: id(6),
            confirmed_version_id: id(6),
          },
        },
      ],
    ],
  ]);
  const body = "Mira taps on her holographic pad and presents it to Jo.";
  const cast = ["MIRA LEE", "MIRA PARK"];
  expect(reuseFromScript(id(1), body, [cast[0]!], entries)).toHaveLength(1);
  expect(reuseFromScript(id(1), body, cast, entries)).toEqual([]);
  expect(requiresReview("prop", title, "", body, cast)).toBe(true);
  expect(
    requiresReview(
      "prop",
      title,
      "",
      "Mira’s holographic pad is on the table.",
      cast,
      "Mira’s holographic pad is on the table.",
    ),
  ).toBe(true);
  expect(
    requiresReview(
      "prop",
      "Mira Lee's holographic pad",
      "",
      "Mira Lee taps on her holographic pad.",
      cast,
    ),
  ).toBe(false);
  expect(requiresReview("prop", "Jo's holographic pad", "", body, cast)).toBe(
    true,
  );
});
it("多人共用同类物品时逐句核对所有者，不能以触碰、来电或对话代替归属", () => {
  const text =
    "Mira taps Leo's wrist terminal. At the door, Nina struggles to speak into her wrist terminal. Caller ID: Mira.";
  expect(
    requiresReview("prop", "Nina Fox's wrist terminal", "", text, ["NINA FOX"]),
  ).toBe(false);
  expect(requiresReview("prop", "Mira’s wrist terminal", "", text)).toBe(true);
  expect(
    requiresReview("prop", "Leo Lane’s wrist terminal", "", text, ["LEO LANE"]),
  ).toBe(false);
  expect(
    requiresReview("prop", "Leo Lee’s wrist terminal", "", text, ["LEO LANE"]),
  ).toBe(true);
  expect(
    requiresReview(
      "prop",
      "Mira's wrist terminal",
      "",
      "Mira holds the door for Leo. His wrist terminal vibrates.",
    ),
  ).toBe(true);
  expect(
    requiresReview(
      "prop",
      "Nina's phone",
      "",
      "Nina tells Mira about her phone.",
    ),
  ).toBe(true);
});
it("同前缀复合场头简写只在全剧唯一且没有独立同名地点时复用", () => {
  const text =
    "### INT. HOUSE – HALL / LIFT – NIGHT\n### EXT. HOUSE – LIFT – DAY";
  const { aliases } = scriptPlaces(text);
  const entries = new Map<"character" | "prop" | "location", API.Summary[]>([
    [
      "location",
      [
        {
          name: "HOUSE – LIFT",
          head: {
            id: id(9),
            kind: "location",
            project_id: id(1),
            confirmed_version_id: id(7),
            current_version_id: id(7),
          },
        },
      ],
    ],
  ]);
  expect(
    reuseFromScript(id(1), text.split("\n")[0]!, [], entries, [], aliases),
  ).toEqual([{ entry_id: id(9), kind: "location", version_id: id(7) }]);
  for (const conflict of ["TOWER – LIFT", "LIFT"]) {
    expect(
      scriptPlaces(text + "\n### INT. " + conflict + " – DAY").aliases.size,
    ).toBe(0);
  }
  expect(
    scriptPlaces(
      "### I/E. RIVER ROAD / CAB – DAY\n### EXT. GARAGE – CAB – NIGHT",
    ).aliases.size,
  ).toBe(0);
});

it("人物只被点名、来电屏显或明确声明不建卡时，留给作者核对", () => {
  const source = "Luca's phone rings. Caller ID: Mia.";
  expect(
    requiresReview("character", "Mia", "仅被Luca提及，来电显示。", source),
  ).toBe(true);
  expect(
    requiresReview(
      "character",
      "Mia",
      "屏幕来电显示，不建独立角色卡。",
      source,
    ),
  ).toBe(true);
  expect(requiresReview("character", "Mia", "Caller ID only", source)).toBe(
    true,
  );
  expect(
    requiresReview(
      "character",
      "Mia",
      "声音，未出镜",
      "**MIA (V.O.)**\n\nHello.",
    ),
  ).toBe(false);
  expect(
    requiresReview(
      "character",
      "Mia",
      "出场，之前仅被Luca提及。",
      source + " Mia walks in.",
    ),
  ).toBe(false);
});

it("同一动作中先交代姿态再使用随身物品，只有单一明确主体可补充归属", () => {
  const cast = ["NINA FOX", "LIAM DAWSON"];
  for (const [source, title] of [
    [
      "Nina Fox sits on a sofa, rolling her toy truck across the floor.",
      "Nina's toy truck",
    ],
    [
      "Nina climbs onto the porch and plays with her red kite.",
      "Nina's red kite",
    ],
    ["Liam smirks with pride, but his phone suddenly BUZZES.", "Liam's phone"],
    [
      "Nina drops to her knees. Her silver pendant slips from her hand.",
      "Nina's silver pendant",
    ],
    [
      "Nina leans against the wall and raises her hand to check her pocket watch.",
      "Nina's pocket watch",
    ],
  ] as const)
    expect({
      source,
      review: requiresReview("prop", title, "", source, cast),
    }).toEqual({ source, review: false });
  for (const source of [
    "Nina talks to Liam, but his phone rings.",
    "Nina tells her friend about her phone.",
    "Nina watches a woman. Her phone slips from her hand.",
    "Nina sits beside Mira, checking her phone.",
    "Nina glances at Liam, who raises his phone.",
    "Nina smirks. Liam enters. Her phone rings.",
    "Nina sits down.\n\nHer phone rings.",
    "Nina lends Mira her phone.",
    "**LIAM**\n\nNina sits down and checks her phone.",
    "Nina never checks her phone.",
    "Nina stands by a woman. Her phone rings.",
  ])
    expect(requiresReview("prop", "Nina's phone", "", source, cast)).toBe(true);
});
it("来电屏显和台词中的称呼不能单独充当角色证据，后续发声与出镜可以", () => {
  const only =
    "Luca checks his phone. Caller ID: Nina.\n\n**LUCA**\n\nNina? Are you home?";
  expect(
    requiresReview("character", "Nina Fox", "Contact.", only, ["NINA FOX"]),
  ).toBe(true);
  for (const continuation of [
    "\n\n**NINA (V.O.)**\n\nYes.",
    "\n\nNina enters the hall.",
  ])
    expect(
      requiresReview(
        "character",
        "Nina Fox",
        "Speaks or acts.",
        only + continuation,
        ["NINA FOX"],
      ),
    ).toBe(false);
});
it("不能把第二个大写人名或不同人称代词归入首位人物", () => {
  for (const body of [
    "Nina sits with LUCY, checking her phone.",
    "Nina adjusts her collar, but his phone starts ringing.",
    "Nina stands next to TWO STRANGERS. Her phone rings.",
  ])
    expect(requiresReview("prop", "Nina's phone", "", body)).toBe(true);
});

it("核对带集号或来源标记的仅提及声明，保留实际发声和无台词出镜", () => {
  const source = "**LEO**\n\nMara has left.\n\nNina stands by the door.";
  for (const description of [
    "第2集。仅由Leo台词提及，未出镜。",
    "本段仅在别人的对白中被提及。",
    "E02 • Mentioned only in a conversation.",
  ]) {
    expect(requiresReview("character", "Mara", description, source)).toBe(true);
  }
  expect(requiresReview("character", "Nina", "无台词，仅出镜。", source)).toBe(
    false,
  );
});

it("把提及声明归到明确的第三人，保留原文可核实的说话人或动作主体", () => {
  const cast = ["ALEX VALE", "ROBIN GRAY"];
  const line = "原文有对白，Robin 仅被提及。";
  const source = "**ALEX**\n\nWe accept Robin's terms.";
  for (const body of [source, "Alex stands beside Robin's desk."]) {
    expect(requiresReview("character", "ALEX VALE", line, body, cast)).toBe(
      false,
    );
  }
  for (const description of [
    "本集仅被提及。",
    "Alex 仅被提及。",
    "Vale 仅被提及。",
    "Sam 仅被提及。",
    "台词中的 Robin 仅被提及。",
    "Alex 和 Robin 仅被提及。",
    line + "该角色仅被提及。",
  ]) {
    expect(
      requiresReview("character", "ALEX VALE", description, source, cast),
    ).toBe(true);
  }
  for (const body of [
    "Robin mentions Alex.",
    "**SAM**\n\nAlex stands beside Robin.",
  ]) {
    expect(requiresReview("character", "ALEX VALE", line, body, cast)).toBe(
      true,
    );
  }
  expect(
    requiresReview("character", "ALEX VALE", line, source, [
      ...cast,
      "ALEX KING",
    ]),
  ).toBe(true);
  expect(requiresReview("prop", "terms", line, source, cast)).toBe(true);
});

it("只提交与本集原文逐字相符的服务端依据", () => {
  const pin = {
    script_evidence: "Mira opens the locker.",
    script_evidence_digest: "d".repeat(64),
  };
  const body = "Scene 1. Mira opens the locker.";
  expect(evidenceForEpisode(pin, body)).toBe(pin.script_evidence_digest);
  expect(evidenceForEpisode({}, "")).toBeUndefined();
  expect(
    evidenceForEpisode({ ...pin, script_evidence_digest: "wrong" }, body),
  ).toBeUndefined();
  expect(
    evidenceForEpisode({ ...pin, script_evidence: " " }, body),
  ).toBeUndefined();
  expect(evidenceForEpisode(pin, "Mira opens the door.")).toBeUndefined();
});

it("全剧任务先交付候选，关联核实前不写画布或生成媒体", () => {
  const part = bookPlan(id(1), id(2), [episode], source)[0]!;
  expect(bookAssetManifest(part, "model", "a".repeat(64))).toEqual({
    turn_mode: "canvas-draft",
    asset_delivery: "library",
    model_key: "model",
    params: {},
    media_preferences: {},
    skills: [],
    builtin_skills: [{ name: "drama-scene-assets", digest: "a".repeat(64) }],
    studio_context: { episode_id: id(4) },
    script_excerpt: pin,
  });
});
it("用入库版本打开三类图片节点，拒绝过时版本和中断后写入", async () => {
  const signal = new AbortController().signal;
  const receipt = {
    entry_id: id(2),
    version_id: id(3),
    revision: 2,
    canvas_ids: [id(5)],
  };
  for (const kind of ["character", "location", "prop"] as const) {
    const write = jest.fn<typeof openLibraryAsset>(async () => ({
      ...receipt,
      kind,
    }));
    const entry = { ...receipt, kind };
    await expect(
      openDefinitionNode(id(1), id(4), entry, signal, write),
    ).resolves.toBe(id(5));
    expect(write).toHaveBeenCalledWith(
      { pid: id(1), kind, id: id(2) },
      { canvas_id: id(4), expected_revision: 2 },
      expect.objectContaining({ signal }),
    );
    await expect(
      openDefinitionNode(
        id(1),
        id(4),
        { ...entry, version_id: id(6) },
        signal,
        write,
      ),
    ).rejects.toBeInstanceOf(RequestError);
    await expect(
      openDefinitionNode(id(1), id(4), entry, AbortSignal.abort(), write),
    ).rejects.toBeDefined();
    expect(write).toHaveBeenCalledTimes(2);
  }
});
it("区分读选段失败与画布缺少回执，不回显内部错误", () => {
  const msg = assetFailure(
    "domain_dependency_unavailable",
    "剧本选段暂时无法核实，请稍后重试。",
  );
  expect(msg).toContain("剧本选段");
  expect(msg).not.toContain("回执");
  expect(
    assetFailure("domain_dependency_unavailable", "剧本选段 secret"),
  ).not.toContain("secret");
});

it("已入库的画布可先派下一集，同时最多三集且按原顺序串行入库", async () => {
  const occupied = new Set<number>();
  const archived: number[] = [];
  let writing = false;
  let peak = 0;
  let resumed = false;
  let release!: () => void;
  const slower = new Promise<void>((done) => {
    release = done;
  });
  const done = processBookGroups(
    32,
    new AbortController().signal,
    async (index, group) => {
      expect(occupied.has(group)).toBe(false);
      expect(group).toBe(index - (index % 10));
      occupied.add(group);
      peak = Math.max(peak, occupied.size);
      if (index === 20) await slower;
      if (index === 1) resumed = true;
      return index;
    },
    async (index) => {
      expect(writing).toBe(false);
      writing = true;
      await Promise.resolve();
      archived.push(index);
      expect(occupied.delete(index - (index % 10))).toBe(true);
      writing = false;
      return true;
    },
  );
  await new Promise((resolve) => setTimeout(resolve, 0));
  const beforeSlow = [...archived];
  const overlapping = resumed;
  release();
  await done;
  expect(beforeSlow).toEqual([0, 10]);
  expect(overlapping).toBe(true);
  expect(archived).toEqual([
    ...Array.from({ length: 10 }, (_, i) => [i, i + 10, i + 20]).flat(),
    30,
    31,
  ]);
  expect(peak).toBe(3);
  expect(occupied.size).toBe(0);
});
it("整批失败不继续派发，失败后仅在出现明确成功时才补位", async () => {
  for (const previousSuccess of [false, true]) {
    const started: number[] = [];
    const archived: number[] = [];
    await processBookGroups(
      21,
      new AbortController().signal,
      async (index) => {
        started.push(index);
        return index;
      },
      async (index) => {
        archived.push(index);
        if (index === 20) expect(started).toEqual([0, 10, 20]);
        return previousSuccess && index === 20;
      },
    );
    expect(started).toEqual(previousSuccess ? [0, 10, 20, 1, 11] : [0, 10, 20]);
    expect(archived).toEqual(started);
  }
});
it("暂停后不再派发，不采用排队中的回执", async () => {
  const started: number[] = [];
  const archived: number[] = [];
  const controller = new AbortController();
  await expect(
    processBookGroups(
      30,
      controller.signal,
      async (index) => {
        started.push(index);
        return index;
      },
      async (index) => {
        archived.push(index);
        controller.abort();
        return true;
      },
    ),
  ).rejects.toMatchObject({ name: "AbortError" });
  expect(started).toEqual([0, 10, 20]);
  expect(archived).toEqual([0]);
});
it("仅回显可识别的卡片校验失败类型，隔离模型原文", () => {
  const code = "domain_contract_mismatch";
  expect(assetFailure(code, "第 2 张卡的标题格式不符，未写入画布。")).toContain(
    "第 2 张卡的标题",
  );
  for (const reason of [
    "未返回可写入的卡片，请核对选文。",
    "缺少有效的制作说明，未写入画布。",
    "卡片列表缺失或格式不符，未写入画布。",
    "返回了多余字段，未写入画布。",
    "第 2 张卡包含多余字段，未写入画布。",
  ]) {
    const expected = reason.replace("未写入画布。", "本集未入库。");
    expect(assetFailure(code, reason)).toBe(expected);
    expect(assetFailure(code, expected)).toBe(expected);
    expect(assetFailure(code, reason + "secret")).not.toContain("secret");
  }
  expect(assetFailure(code, "模型没有返回完整的卡片 JSON，未写入画布。")).toBe(
    "模型返回的卡片格式不完整，本集未入库。",
  );
  expect(
    assetFailure(
      code,
      "候选缺少有效说明，或与本集原文无法对应。请核对范围后重试。",
    ),
  ).toContain("原文");
  expect(assetFailure("domain_dependency_unavailable")).not.toContain("画布");
  expect(
    assetFailure(code, "第 2 张卡的标题格式不符，未写入画布。原文内容"),
  ).not.toContain("原文内容");
});

it("只对已关联的具名道具去掉同一句话内唯一物件的泛称", () => {
  const name = "toy train";
  const quote = "Mae rolls her toy train.";
  const accepted = { name: "Mae's toy train", quote };
  expect(sameQuotedProp(name, quote, [accepted])).toBe(true);
  expect(sameQuotedProp(name, quote, [])).toBe(false);
  expect(
    sameQuotedProp(name, quote, [
      { ...accepted, quote: "Mae takes her toy train." },
    ]),
  ).toBe(false);
  expect(
    sameQuotedProp(name, quote, [
      { ...accepted, name: "unconfirmed toy train" },
    ]),
  ).toBe(false);
  expect(
    sameQuotedProp(name, quote, [accepted, { name: "Leo's toy train", quote }]),
  ).toBe(false);
  expect(sameQuotedProp("Leo’s toy train", quote, [accepted])).toBe(false);
  const two = "Mae rolls her toy train past the other toy train.";
  expect(sameQuotedProp(name, two, [{ ...accepted, quote: two }])).toBe(false);
  expect(
    sameQuotedProp(name, "Mae rolls her toy trains.", [
      { ...accepted, quote: "Mae rolls her toy trains." },
    ]),
  ).toBe(false);
});

it("分组末尾不足三集以及跨组时不重发、不跳过、不越界", async () => {
  for (const count of [
    0, 1, 9, 10, 11, 19, 20, 21, 23, 29, 30, 31, 41, 58, 59, 60, 61,
  ]) {
    const seen: number[] = [];
    const ordered: number[] = [];
    await processBookGroups(
      count,
      new AbortController().signal,
      async (index) => {
        seen.push(index);
        return index;
      },
      async (index) => {
        ordered.push(index);
        return true;
      },
    );
    expect(seen).toEqual(ordered);
    expect([...seen].sort((a, b) => a - b)).toEqual(
      Array.from({ length: count }, (_, i) => i),
    );
  }
});

it("道具按英文冠词和同一物主的玩具词序复用，保留不同归属、修饰词和一对多歧义", () => {
  const entry = (name: string, n: number) =>
    ({ name, head: { id: id(n), kind: "prop" } }) as API.Summary;
  const cargo = entry("A HEAVY CARGO TRUCK", 2),
    other = entry("heavy cargo truck", 3),
    toy = entry("MAE PARK's steam-train toy", 4);
  const find = (name: string, items = [cargo, toy], cast = ["MAE PARK"]) =>
    matchingAssets("prop", name, cast, items);
  expect(find("The heavy cargo truck")).toEqual([cargo]);
  expect(find("heavy cargo truck")).toEqual([cargo]);
  expect(find("a small cargo truck")).toEqual([]);
  expect(find("Leo's heavy cargo truck")).toEqual([]);
  expect(find("the heavy cargo truck", [cargo, other])).toHaveLength(2);
  expect(find("Mae’s toy steam-train")).toEqual([toy]);
  expect(find("Leo’s toy steam-train")).toEqual([]);
  expect(find("Mae’s toy steam-train", [toy], ["MAE PARK", "MAE LEE"])).toEqual(
    [],
  );
  expect(find("Mae’s steam-train")).toEqual([]);
  expect(find("toy steam-train")).toEqual([]);
  expect(find("Mae’s toy red steam-train")).toEqual([]);
  expect(
    matchingAssets("location", "The heavy cargo truck", [], [cargo]),
  ).toEqual([]);
});

it("书名及归属不明的道具不按普通物件做冠词替换", () => {
  const title = (name: string) =>
    ({ name, head: { id: id(20), kind: "prop" } }) as API.Summary;
  for (const [name, stored] of [
    ["The Hidden Garden", "Hidden Garden"],
    ["The Last Train", "Last Train"],
    ["The red box of photos", "red box of photos"],
    ["the watch", "watch"],
    ["her wrist terminal", "wrist terminal"],
  ]) {
    expect(matchingAssets("prop", name!, [], [title(stored!)])).toEqual([]);
  }
});

it("写卡后读取中断只需恢复关联，任务编号和读取错误都不表示可重新付费", () => {
  const row = {
    no: 11,
    cards: 12,
    linked: 0,
    created: 3,
    review: [],
    rid: id(21),
    error: "连接中断",
  };
  const error = new RequestError("request_unconfirmed");
  expect(bookIssue(error, row)).toContain("已解析");
  expect(bookIssue(error, { ...row, cards: 0 })).toContain("已受理");
  expect(bookIssue(error)).toContain("核对已有任务");
  expect(bookIssue(new RequestError("forbidden", 403), row)).toContain(
    "没有访问权限",
  );
  expect(bookIssue(new RequestError("invalid_receipt"), row)).toContain(
    "不一致",
  );
  expect(assetFailure("execution_failed")).toContain("执行失败");
  const failed = { ...row, no: 12, rid: id(24), cards: 0, retryRun: id(24) };
  expect([...bookRetries([row, failed])]).toEqual([id(24)]);
  expect([...bookRetries([row, failed], [])]).toEqual([]);
  expect([...bookRetries([], [{ retryRun: id(26) }])]).toEqual([id(26)]);
  expect(
    retryableBookRun({
      execution_revision: 1,
      status: "failed",
      failure: { code: "execution_outcome_unknown" },
    }),
  ).toBe(false);
  expect(
    retryableBookRun({
      execution_revision: 1,
      status: "failed",
      failure: { code: "execution_failed" },
    }),
  ).toBe(true);
  expect(retryableBookRun({ execution_revision: 1, status: "completed" })).toBe(
    false,
  );
  expect(retryableBookRun({ execution_revision: 1, status: "cancelled" })).toBe(
    false,
  );
});
it("临时中断最多补读一次，权限、冲突、取消和错误回执均不补读", async () => {
  jest.useFakeTimers();
  try {
    const ctrl = new AbortController();
    const read = jest
      .fn<() => Promise<string>>()
      .mockRejectedValueOnce(new RequestError("request_unconfirmed"))
      .mockResolvedValueOnce("回执");
    const reading = readBookReceipt(ctrl.signal, read);
    await jest.runAllTimersAsync();
    expect(await reading).toBe("回执");
    expect(read).toHaveBeenCalledTimes(2);
    for (const error of [
      new RequestError("invalid_receipt"),
      new RequestError("access", 403),
      new RequestError("busy", 409),
      new RequestError("limit", 429),
      new RequestError("bad_gateway", 502),
    ]) {
      const fail = jest.fn<() => Promise<string>>().mockRejectedValue(error);
      const failure = expect(readBookReceipt(ctrl.signal, fail)).rejects.toBe(
        error,
      );
      await jest.runAllTimersAsync();
      await failure;
      expect(fail).toHaveBeenCalledTimes(error.status === 502 ? 2 : 1);
    }
    const stop = jest.fn(async () => {
      ctrl.abort();
      throw new RequestError("request_unconfirmed");
    });
    await expect(readBookReceipt(ctrl.signal, stop)).rejects.toMatchObject({
      name: "AbortError",
    });
    expect(stop).toHaveBeenCalledTimes(1);
    await expect(readBookReceipt(ctrl.signal, stop)).rejects.toMatchObject({
      name: "AbortError",
    });
    expect(stop).toHaveBeenCalledTimes(1);
  } finally {
    jest.useRealTimers();
  }
});

it("首轮归档与重开详情沿用同一物主优先顺序，仍按原回执验证每张卡", () => {
  const titles = [
    "door key",
    "Mira’s wallet",
    "The bag",
    "wrist terminal",
    "Sam's wrist terminal",
    "a ring",
  ];
  const nodes = titles.map((title, i) => ({
    title,
    node: id(40 + i),
    kind: "prop" as const,
  }));
  const cards = nodes.map(({ title, node, kind }) => ({
    node_id: node,
    canvas_id: id(8),
    kind,
    name: title,
    description: "待核对道具",
    digest: "a".repeat(64),
  }));
  const ordered = checkedAssetPreviews(nodes, id(8), cards);
  expect(ordered.map(({ node }) => node)).toEqual(
    [41, 44, 40, 43, 42, 45].map((n) => id(n)),
  );
  expect(ordered.every(({ title, p }) => p.name === title)).toBe(true);
  expect(nodes.map(({ title }) => title)).toEqual(titles);
  expect(cards.map(({ name }) => name)).toEqual(titles);
  expect(() =>
    checkedAssetPreviews(
      nodes,
      id(8),
      ordered.map(({ p }) => p),
    ),
  ).toThrow(RequestError);
});

it("同批预览必须完整匹配回执，再允许逐卡确认", () => {
  const nodes = [
    { node: id(31), title: "Aurelia", kind: "character" as const },
    { node: id(32), title: "Wristband", kind: "prop" as const },
  ];
  const rows = nodes.map(({ node, title, kind }) => ({
    canvas_id: id(8),
    node_id: node,
    kind,
    name: title,
    digest: "a".repeat(64),
    description: "有原文依据",
  }));
  const preview = (data: API.AssetDraft[]) =>
    checkedAssetPreviews(nodes, id(8), data);
  expect(preview(rows).map((v) => v.p)).toEqual(rows);
  for (const bad of [
    rows.slice(0, 1),
    [...rows, rows[0]!],
    rows.slice().reverse(),
    [rows[0]!, rows[0]!],
    ...[
      { canvas_id: id(9) },
      { node_id: id(33) },
      { name: "Crown" },
      { kind: "character" },
      { digest: "bad" },
      { description: " " },
    ].map((change) => [rows[0]!, { ...rows[1]!, ...change }]),
  ])
    expect(() => preview(bad)).toThrow(RequestError);
});

it("重开时原文证据与自动入库共用判定，保留未核实的卡片与被编辑的旧采用记录", () => {
  const quote = "Jo checks her watch.";
  const p: API.AssetDraft = {
    kind: "prop",
    name: "watch",
    description: "手表",
    script_evidence: quote,
    script_evidence_digest: "a".repeat(64),
    digest: "b".repeat(64),
  };
  const pending = (data: API.AssetDraft, text = quote) =>
    Boolean(cardReviewReason("prop", "watch", data, text, []));
  expect(pending(p)).toBe(false);
  expect(pending(p, "Jo reads a book.")).toBe(true);
  expect(pending({ ...p, script_evidence_digest: undefined })).toBe(true);
  expect(pending({ ...p, description: "仅提及" })).toBe(true);
  expect(pending({ ...p, entry_id: id(5), adopted_digest: p.digest }, "")).toBe(
    false,
  );
  expect(
    pending({ ...p, entry_id: id(5), adopted_digest: "d".repeat(64) }),
  ).toBe(true);
});

it.each(["insufficient_funds", "provider_pre_send_failed"])(
  "明确 %s 时停止补位，仍按顺序归档已派发的任务",
  async (code) => {
    expect(blocksBookDispatch("domain_contract_mismatch")).toBe(false);
    const started: number[] = [];
    const archived: number[] = [];
    let stop = false;
    await processBookGroups(
      60,
      new AbortController().signal,
      async (index) => {
        started.push(index);
        return index;
      },
      async (index) => {
        archived.push(index);
        if (index === 10) stop = blocksBookDispatch(code);
        return index !== 10;
      },
      () => stop,
    );
    expect(started).toEqual([0, 10, 20, 1]);
    expect(archived).toEqual(started);
  },
);
it("分集回执只展示允许的余额和原稿校验提示", () => {
  const reason =
    "整批资产卡都无法与所选剧本中的名称或原句对应，未写入画布。请核对选文后重试。";
  expect(assetFailure("domain_contract_mismatch", reason)).toBe(
    reason.replace("未写入画布。", "本集未入库。"),
  );
  expect(
    assetFailure("domain_contract_mismatch", reason + " secret"),
  ).not.toContain("secret");
  expect(assetFailure("insufficient_funds", "secret")).toContain("积分不足");
  expect(assetFailure("insufficient_funds", "secret")).not.toContain("secret");
});

it("通用通讯设备只保留为候选，不能按同一名字合并不同人物的设备", () => {
  const quote = "Nina takes the wrist terminal back from Jo.";
  const preview = {
    kind: "prop",
    name: "wrist terminal",
    description: "设备",
    script_evidence: quote,
    script_evidence_digest: "e".repeat(64),
    digest: "b".repeat(64),
  };
  expect(cardReviewReason("prop", "wrist terminal", preview, quote, [])).toBe(
    "设备归属",
  );
  expect(requiresReview("prop", "the wrist terminal", "", quote)).toBe(true);
  expect(
    requiresReview(
      "prop",
      "Jo’s wrist terminal",
      "",
      "Nina takes Jo's wrist terminal.",
    ),
  ).toBe(false);
  expect(
    requiresReview("prop", "gold watch", "", "Nina checks her gold watch."),
  ).toBe(false);
  expect(
    requiresReview(
      "prop",
      "Mara's phone",
      "",
      "**NINA**\nMara's phone is missing.",
    ),
  ).toBe(true);
  expect(
    requiresReview(
      "prop",
      "Mara's phone",
      "",
      "If Mara checks her phone, run.",
    ),
  ).toBe(true);
  expect(
    requiresReview("prop", "Jo's cue stick", "", "Jo drops her cue stick."),
  ).toBe(false);
});

it("只对完整的一轮已写卡任务开放免模型补关联，校验集号与运行回执", () => {
  const first = {
    no: 1,
    cards: 4,
    sid: id(1),
    canvas: id(3),
    rid: id(5),
    status: "已写卡",
  };
  const last = { ...first, no: 2, sid: id(2), rid: id(6) };
  expect(bookArchiveRuns([first, last], [1, 2])).toEqual(
    new Map([
      [1, id(5)],
      [2, id(6)],
    ]),
  );
  for (const task of [
    first,
    { ...last, rid: "" },
    { ...last, cards: 0 },
    { ...last, retryRun: id(7) },
    { ...last, no: 3 },
    { ...last, rid: id(5) },
  ])
    expect(bookArchiveRuns([first, task], [1, 2])).toBeUndefined();
  expect(bookArchiveRuns([first], [1, 2])).toBeUndefined();
  expect(bookArchiveRuns([], [])).toBeUndefined();
});

it("优先采用同版服务端已验证的物主和特写或括号动作，拒绝串卡与仅提及", () => {
  for (const [quote, name] of [
    [
      "CLOSE ON JO'S WRIST TERMINAL: An alert flashes.",
      "Jo Lane’s wrist terminal",
    ],
    [
      "(screaming into Jo’s positioning wristband)",
      "Jo's positioning wristband",
    ],
  ] as const) {
    const body =
      "## EPISODE 2\n" +
      (quote.startsWith("(") ? "**MAYA**\n\n" + quote + " Hello!" : quote);
    const data = {
      name,
      kind: "prop",
      script_evidence: quote,
      script_evidence_digest: "f".repeat(64),
    };
    const needs = (d: API.AssetDraft) =>
      Boolean(cardReviewReason("prop", name, d, body, ["JO LANE"]));
    expect(needs(data)).toBe(false);
    expect(needs({ ...data, script_evidence_digest: undefined })).toBe(true);
    expect(needs({ ...data, script_evidence: "MAYA" })).toBe(true);
    expect(needs({ ...data, description: "仅提及" })).toBe(true);
    expect(needs({ ...data, name: "Mae's wrist terminal" })).toBe(true);
  }
});

it("按具名人物取用本人设备的动作核对，保留竞争人物、否定及物件后缀的歧义", () => {
  for (const [line, owner, allowed] of [
    [
      "MIRA (60s, an elderly visitor) rushes forward and quickly retrieves her own phone.",
      "Mira's phone",
      true,
    ],
    [
      "Lian Fox steps forward and retrieves his own wrist terminal.",
      "Lian Fox's wrist terminal",
      true,
    ],
    [
      "Mira thrusts her wrist terminal in Lian's face.",
      "Mira's wrist terminal",
      true,
    ],
    [
      "Mira starts RECORDING VIDEO on her wrist terminal.",
      "Mira's wrist terminal",
      true,
    ],
    ["Lian Fox records audio with his own phone.", "Lian Fox's phone", true],
    ["Mira starts recording on her camera.", "Mira's camera", true],
    [
      "Mira taps on her holographic pad and presents it to Jo.",
      "Mira's holographic pad",
      true,
    ],
    ["Mira Lee swipes on her own tablet.", "Mira Lee's tablet", true],
    [
      "Mira presses her thumb to the biometric seal on her wrist terminal.",
      "Mira's wrist terminal",
      true,
    ],
    [
      "Lian Fox presses his finger against the fingerprint reader on his phone.",
      "Lian Fox's phone",
      true,
    ],
    ["Mira taps on her pad.", "Mira's pad", false],
    ["Mira taps on her holographic pad case.", "Mira's holographic pad", false],
    ["Mira taps on her tablet borrowed from Jo.", "Mira's tablet", false],
    [
      "Mira presses her thumb to the biometric seal on his wrist terminal.",
      "Mira's wrist terminal",
      false,
    ],
    ["Mira taps on her phone if Jo asks.", "Mira's phone", false],
    ["Jo watches Mira tap on her phone.", "Mira's phone", false],
    [
      "**JO**\n\nMira taps on her holographic pad.",
      "Mira's holographic pad",
      false,
    ],
    [
      "Mira starts recording video on her wrist terminal case.",
      "Mira's wrist terminal",
      false,
    ],
    ["Mira checks her wrist terminal case.", "Mira's wrist terminal", false],
    ["Mira's wrist terminal case is red.", "Mira's wrist terminal", false],
    [
      "Mira's wrist terminal case is red. Mira's wrist terminal rings.",
      "Mira's wrist terminal",
      true,
    ],
    ["Mira starts recording video on her badge.", "Mira's badge", false],
    [
      "If Mira starts recording video on her phone, Jo will leave.",
      "Mira's phone",
      false,
    ],
    [
      "**JO**\n\nMira starts recording video on her phone.",
      "Mira's phone",
      false,
    ],
    ["Mira stands by Lian and retrieves his own phone.", "Mira's phone", false],
    [
      "Mira takes her place and asks Jo to retrieve her own phone.",
      "Mira's phone",
      false,
    ],
    [
      "Mira (25, a visitor) rushes forward and retrieves her own phone case.",
      "Mira's phone",
      false,
    ],
    [
      "If Mira thrusts her phone forward, she will drop it.",
      "Mira's phone",
      false,
    ],
    ["**JO**\n\nMira thrusts her phone forward.", "Mira's phone", false],
  ] as const) {
    expect({
      line,
      review: requiresReview(
        "prop",
        owner,
        "",
        "## EPISODE 2\n### INT. ROOM - DAY\n" + line,
        ["Mira", "Lian Fox"],
      ),
    }).toEqual({ line, review: !allowed });
  }
});

it("按当前卡片回执解释待核对原因，不把拿取终端或配件视为物主证明", () => {
  const quote = "Mira snatches the wrist terminal and answers.";
  const title = "Mira's wrist terminal";
  const preview = {
    kind: "prop",
    name: title,
    description: "终端",
    digest: "d".repeat(64),
  };
  const reason = (card: API.AssetDraft) =>
    cardReviewReason("prop", title, card, quote, []);
  expect(reason(preview)).toBe("设备归属");
  expect(reason({ ...preview, name: "Other" })).toBe("名称不符");
  expect(
    reason({ ...preview, entry_id: id(2), adopted_digest: "b".repeat(64) }),
  ).toBe("版本有变");
  expect(
    reason({ ...preview, entry_id: id(2), adopted_digest: preview.digest }),
  ).toBeUndefined();
  const body = "Mira's wrist terminal case is red.";
  expect(
    cardReviewReason(
      "prop",
      title,
      {
        ...preview,
        script_evidence: body,
        script_evidence_digest: "d".repeat(64),
      },
      body,
      [],
    ),
  ).toBe("设备归属");
  expect(
    cardReviewReason(
      "character",
      "Mira",
      { ...preview, kind: "character", name: "Mira" },
      quote,
      [],
    ),
  ).toBe("核对出场");
  expect(
    cardReviewReason(
      "location",
      "Kitchen",
      { ...preview, kind: "location", name: "Kitchen" },
      quote,
      [],
    ),
  ).toBe("核对场景");
  expect(
    cardReviewReason("prop", "bag", { ...preview, name: "bag" }, quote, []),
  ).toBe("缺少依据");
});

it("被救的角色和场头地点不按道具自动入库，已有同版回执也要提示核对", () => {
  const body =
    "### EXT. OCEAN SHAFT – NIGHT\nNora carries Kai in her arms, Jill on her back.\n### INT. NORA'S CAR – DAY";
  const reason = (name: string, adopted = false) =>
    cardReviewReason(
      "prop",
      name,
      {
        kind: "prop",
        name,
        digest: "c".repeat(64),
        ...(adopted && { entry_id: id(4), adopted_digest: "c".repeat(64) }),
      },
      body,
      ["KAI FOX", "JILL STONE"],
      scriptPlaces(
        "### I/E. HOTEL – LOBBY / CENTRAL STAIRWELL – DAY\n### INT. NORA'S CAR – DAY",
      ).locations,
    );
  for (const title of [
    "Kai",
    "JILL STONE",
    "OCEAN SHAFT",
    "Central stairwell",
  ]) {
    expect(reason(title)).toBe("核对类型");
    expect(reason(title, true)).toBe("核对类型");
  }
  expect(reason("Nora’s car", true)).toBeUndefined();
  expect(reason("Jill’s doll", true)).toBeUndefined();
});

it("名称中的地标所有格不自动归为个人物品，普通物件和通讯设备分开提示", () => {
  const reason = (name: string) =>
    cardReviewReason("prop", name, { name, kind: "prop" }, "", ["Mira Lee"]);
  expect(reason("Mira’s wallet")).toBe("道具归属");
  expect(reason("mobile phone of Mira Lee")).toBe("设备归属");
  expect(reason("A holographic map of Ocean City’s water network")).toBe(
    "缺少依据",
  );
  expect(reason("glass of water")).toBe("缺少依据");
  expect(reason("a pair of gloves")).toBe("缺少依据");
});

it("设备屏显只与本集已关联、原文明示、唯一物主的同一设备去重", () => {
  const label = "MIRA POSITIONING WRISTBAND";
  const status = label + " — SIGNAL LOST";
  const accepted = {
    name: "Mira Lee’s positioning wristband",
    quote: "She picks up Mira’s positioning wristband.",
  };
  const cast = ["MIRA LEE", "NORA LEE"];
  expect(sameQuotedProp(label, status, [accepted], cast)).toBe(true);
  expect(sameQuotedProp(label, status, [], cast)).toBe(false);
  expect(
    sameQuotedProp(label, status, [accepted], [...cast, "MIRA JONES"]),
  ).toBe(false);
  expect(
    sameQuotedProp(
      label,
      status,
      [{ ...accepted, name: "Nora's positioning wristband" }],
      cast,
    ),
  ).toBe(false);
  expect(
    sameQuotedProp(
      label,
      status,
      [{ ...accepted, quote: "Mira picks up her positioning wristband." }],
      cast,
    ),
  ).toBe(false);
  expect(
    sameQuotedProp(
      label,
      status,
      [{ ...accepted, name: "Mira's wristband" }],
      cast,
    ),
  ).toBe(false);
  expect(
    sameQuotedProp(label, "They build a " + status, [accepted], cast),
  ).toBe(false);
  expect(sameQuotedProp(label, status, [accepted, accepted], cast)).toBe(false);
});

it("只把本集能唯一定位的引文作为阅读线索，不授权自动采用", () => {
  const phrase = "dialing Lee on his wrist terminal";
  const line = "Mira runs past Ana, " + phrase + ".";
  const body = "SCENE 1\n" + line + "\nCUT.";
  const description = "设备属于Lee，原文“" + phrase + "”。";
  expect(sourceClue(description, body)).toBe(line);
  expect(sourceClue("另有「晨光照进卧室的窗户」", "晨光照进卧室的窗户。")).toBe(
    "晨光照进卧室的窗户。",
  );
  expect(sourceClue(description, body + line)).toBeUndefined();
  expect(sourceClue(description, "Mira runs past Ana.")).toBeUndefined();
  expect(sourceClue("使用「Lee」", body)).toBeUndefined();
  expect(sourceClue("没有引用 " + phrase, body)).toBeUndefined();
  expect(
    sourceClue(
      description,
      " ".repeat(10) + "a".repeat(500) + line + "b".repeat(200),
    ),
  ).toBe(phrase);
  const preview = { name: "Lee’s wrist terminal", description };
  expect(evidenceForEpisode(preview as API.AssetDraft, body)).toBeUndefined();
  expect(cardReviewReason("prop", preview.name, preview, body, ["LEE"])).toBe(
    "设备归属",
  );
});

it("待核对设备按物件展示原句，操作人和来电者不能凭线索自动入库", () => {
  const call = "Ren holds onto Joy, dialing Sam on his wrist terminal.";
  const borrowed = "Sam hears Ren’s voice and snatches the WRIST TERMINAL.";
  const box = "Sam sets down the wrist terminal case.";
  const name = "Sam’s wrist terminal";
  const item: API.AssetDraft = { kind: "prop", name };
  const lines = [call, box, borrowed].join("\n");
  expect(reviewSource(item, lines)).toEqual({ matches: [call, borrowed] });
  expect(
    reviewSource({ ...item, name: "wrist terminal of Sam" }, borrowed),
  ).toEqual({ clue: borrowed });
  expect(reviewSource({ ...item, name: "wrist terminal" }, call)).toEqual({
    clue: call,
  });
  expect(reviewSource(item, box)).toEqual({});
  expect(reviewSource({ ...item, name: "Sam’s wristband" }, lines)).toEqual({});
  expect(reviewSource({ ...item, kind: "character" }, lines)).toEqual({});
  expect(
    reviewSource({ ...item, name: "阿遥的手机" }, "阿遥拿起手机。"),
  ).toEqual({ clue: "阿遥拿起手机。" });
  expect(
    reviewSource({ ...item, name: "阿遥的手机" }, "阿遥拿起手机壳。"),
  ).toEqual({});
  expect(evidenceForEpisode(item, lines)).toBeUndefined();
  expect(cardReviewReason("prop", name, item, lines, ["Sam"])).toBe("设备归属");
});

it("同名设备保留本集各段文字，不能让首个匹配替第二人作证", () => {
  const a = "Ana picks up her wrist terminal.";
  const b = "Lee snatches the WRIST TERMINAL and speaks.";
  const body = [
    a,
    "An old wrist terminal case.",
    "He reads terminally.",
    b,
  ].join("\n");
  const p = {
    kind: "prop",
    name: "wrist terminal",
    description: "Lee 正在说话",
    script_evidence: a,
    script_evidence_digest: "a".repeat(64),
  };
  expect(reviewSource(p, body)).toEqual({ matches: [a, b] });
  expect(reviewSource({ ...p, script_evidence: undefined }, body)).toEqual({
    matches: [a, b],
  });
  expect(reviewSource({ ...p, name: "Ana’s wrist terminal" }, body)).toEqual({
    evidence: a,
  });
  expect(reviewSource(p, a)).toEqual({ evidence: a });
  expect(reviewSource(p, b)).toEqual({});
  expect(reviewSource({ ...p, kind: "location" }, body)).toEqual({
    evidence: a,
  });
  expect(
    reviewSource({ ...p, name: "手机" }, "小禾拿起手机。\n阿玉放下手机。"),
  ).toEqual({ matches: ["小禾拿起手机。", "阿玉放下手机。"] });
});

it("跨集同类道具的泛称必须核对物主，保留已确认的选择", () => {
  const a = "Ari rushes to the electric car.";
  const b = "The electric car pulls away.";
  const p = {
    name: "the electric car",
    kind: "prop",
    digest: "a".repeat(64),
    script_owner_conflict: true,
  };
  const reason = (preview: API.AssetDraft) =>
    cardReviewReason("prop", p.name, preview, a, []);
  expect(reason(p)).toBe("区分物主");
  expect(
    reason({
      ...p,
      script_evidence: a,
      script_evidence_digest: "b".repeat(64),
    }),
  ).toBe("区分物主");
  expect(
    reason({ ...p, entry_id: id(1), adopted_digest: p.digest }),
  ).toBeUndefined();
  expect(
    reason({ ...p, entry_id: id(1), adopted_digest: "c".repeat(64) }),
  ).toBe("版本有变");
  expect(reviewSource(p, a)).toEqual({ clue: a });
  expect(reviewSource(p, [a, b].join("\n"))).toEqual({ matches: [a, b] });
  expect(reviewSource(p, "Electric carpeting")).toEqual({});
  expect(reviewSource({ ...p, name: "the " }, a)).toEqual({});
});

it("同名人物的场头可以指明地点，不能用来给车辆指认物主", () => {
  const title = "MIRA'S ELECTRIC CAR";
  const body = "INT. " + title + " – DAY";
  const cast = ["MIRA FOX", "MIRA LEE"];
  const p = {
    name: title,
    script_evidence: body,
    script_evidence_digest: "c".repeat(64),
  };
  expect(cardReviewReason("prop", title, p, body, cast)).toBe("道具归属");
  expect(cardReviewReason("prop", title, { name: title }, body, cast)).toBe(
    "道具归属",
  );
  expect(cardReviewReason("location", title, p, body, cast)).toBeUndefined();
  expect(
    cardReviewReason("prop", title, p, body, ["MIRA LEE"]),
  ).toBeUndefined();
});

it("来电者不建人物卡不影响明确写了物主的设备，道具自身的否定仍阻止入库", () => {
  const excerpt = "Tristan’s wrist terminal BUZZES. Caller ID: Valerie.";
  const cast = ["TRISTAN VANCE", "VALERIE KROEGER"];
  const info =
    "以所有格明示归属 TRISTAN VANCE。来电显示对象 Valerie 仅作屏幕信息，不建人物卡。";
  const review = (title: string, description: string) =>
    requiresReview("prop", title, description, excerpt, cast, excerpt);
  expect(review("Tristan’s wrist terminal", info)).toBe(false);
  expect(
    review("Tristan’s wrist terminal", info.replace("人物卡", "独立角色卡")),
  ).toBe(false);
  expect(review("Tristan’s wrist terminal", info + "不建道具卡。")).toBe(true);
  expect(review("Tristan’s wrist terminal", "不建人物卡、道具卡。")).toBe(true);
  expect(
    requiresReview("prop", "Tristan’s wrist terminal", info, excerpt, cast),
  ).toBe(true);
  expect(review("Tristan’s wrist terminal", "来电显示，不建卡。")).toBe(true);
  const note =
    "归特里斯坦所有；来电者 Valerie 仅为显示名，不建卡。待核对项：界面与造型。";
  expect(review("Tristan’s wrist terminal", note)).toBe(false);
  expect(review("Tristan’s wrist terminal", note + "不建道具卡。")).toBe(true);
  expect(
    review("Tristan’s wrist terminal", note.replace("Valerie", "Mira")),
  ).toBe(true);
  expect(
    review("Tristan’s wrist terminal", note.replace("不建卡", "不建道具卡")),
  ).toBe(true);
  expect(review("wrist terminal", note)).toBe(true);
  expect(review("Valerie’s wrist terminal", note)).toBe(true);
  expect(
    requiresReview("prop", "Tristan’s wrist terminal", note, excerpt, cast),
  ).toBe(true);
  expect(
    requiresReview(
      "prop",
      "Tristan’s wrist terminal",
      note,
      "Tristan’s wrist terminal BUZZES.",
      cast,
      "Tristan’s wrist terminal",
    ),
  ).toBe(true);
  expect(review("Valerie’s wrist terminal", info)).toBe(true);
  expect(review("wrist terminal", info)).toBe(true);
  expect(
    requiresReview("character", "Valerie", info, excerpt, cast, excerpt),
  ).toBe(true);
});
