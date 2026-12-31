import { expect, it } from "@jest/globals";
import {
  scriptAssets,
  matchingDefinitions,
} from "@/app/short-drama/script-assets";
it("按类型合并角色场景与显式道具，排除旁白和集标题", () => {
  expect(
    scriptAssets(
      "第1集：归航\n外景 码头 黄昏\n小林（轻声）：还有船吗？\n小林：等等！\n旁白：天黑了\n道具：船票、航灯\n场景：码头",
    ).map((x) => [x.kind, x.name]),
  ).toEqual([
    ["location", "码头"],
    ["character", "小林"],
    ["prop", "船票"],
    ["prop", "航灯"],
  ]);
});
it("区分跨行发言、转场和动作，不将分集或时间信息建为角色", () => {
  expect(
    scriptAssets(
      "## Chapter 3\n### EXT. BEACH – DAY\n**JEN (V.O.)**\n\nWait!\nVFX SHOT: Waves crash.\nSUPER: Next day\nI/E. CAB - NIGHT\nJEN\nLook.",
    ).map((x) => x.name),
  ).toEqual(["BEACH", "JEN", "CAB"]);
});

it("保留跨区域的长场头，排除屏幕内容和剪辑指令", () => {
  const place = "UPPER DECK – SOUTH TOWER / ATMOSPHERIC WATER-RECYCLING SHAFT";
  const script = [
    "## EPISODE 5",
    "### I/E. " + place + " – DAY",
    "FLASHBACK BEGINS (FOOTAGE)",
    "**MOMENTS LATER**",
    "BALANCE: 0 CREDITS.",
    "CLOSE ON: An empty wallet.",
    "INTERCUT WITH: Train.",
    "QUICK INTERCUT: Tower.",
    "QUICK FLASHBACK: Wallet.",
    "MATCH CUT TO: Clouds.",
    "**JEN (V.O.)**",
    "Where?",
    "Jen: Here.",
  ].join("\n");
  expect(scriptAssets(script).map(({ name }) => name)).toEqual([place, "JEN"]);
});

it("显式别名和同名都参与冲突检测，不凭相似度或其他项目的别名合并", () => {
  const entries = [
    { name: "Dr. Young", head: { id: "a" } },
    { name: "JEN", head: { id: "b" } },
    { name: "Jen Brown", head: { id: "c" } },
  ];
  const subjects = [
    { id: "a", aliases: ["ＪＥＮ", "JEN", "Jen   Young"] },
    { id: "z", aliases: ["Jen"] },
  ];
  expect(matchingDefinitions(entries, " Jen ", subjects)).toEqual(
    entries.slice(0, 2),
  );
  expect(matchingDefinitions(entries, "Jen Young", subjects)).toEqual([
    entries[0],
  ]);
  expect(matchingDefinitions(entries, "Young", subjects)).toEqual([]);
  expect(matchingDefinitions(entries, " ", subjects)).toEqual([]);
});

it("区分纯画外音和具名对白，定位实际发言行而不是前文同名片段", () => {
  const rows = scriptAssets(
    "JEN listens to the RADIO.\n\n**RADIO (V.O.)**\nListen.\n**JEN (V.O.)**\nWhere?\n\n**JEN**\nNow!",
  );
  expect(rows).toMatchObject([
    { name: "RADIO", sourceLine: 2, voiceOnly: true },
    { name: "JEN", sourceLine: 7, voiceOnly: false },
  ]);
});
