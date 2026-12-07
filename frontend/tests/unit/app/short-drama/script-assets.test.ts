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
