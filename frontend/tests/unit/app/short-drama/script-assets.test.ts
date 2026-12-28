import { expect, it } from "@jest/globals";
import { scriptAssets } from "@/app/short-drama/script-assets";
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
