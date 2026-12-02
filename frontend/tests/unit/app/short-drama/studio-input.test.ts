/** @jest-environment node */
import { setCreationScope } from "@/lib/request";
import { expect, it, jest } from "@jest/globals";
import {
  consumeStudioInput,
  freezeStudioCopy,
  persistStudioInput,
  rememberRedraw,
  restoreStudioInput,
} from "@/app/short-drama/studio-handoff";
import type { PersonalReferenceCopy } from "@/components/media/copy-personal-references";

it("本页仅在同一账号、空间和项目间交接未提交输入，确认消费后释放", async () => {
  const owner = "actor/space",
    project = "project-a";
  const input = { kind: "upload" as const, text: "第一集" };
  await persistStudioInput(owner, project, input);
  expect(await restoreStudioInput("another/space", project)).toBeUndefined();
  expect(await restoreStudioInput("actor/another", project)).toBeUndefined();
  expect(await restoreStudioInput(owner, "other")).toBeUndefined();
  expect(await restoreStudioInput(owner, project)).toEqual(input);
  await consumeStudioInput(owner, project);
  expect(await restoreStudioInput(owner, project)).toBeUndefined();
});

it("本页重试沿用第一次复制的幂等键、原版本与请求内容", async () => {
  await persistStudioInput("owner", "copy", {
    kind: "create",
    prompt: "站台告别",
  });
  const first: PersonalReferenceCopy = {
    key: "first",
    actorID: "actor",
    orgID: "org",
    projectID: "copy",
    session: 1,
    scope: 2,
    input: { expected_project_revision: 7 },
    pins: [],
  };
  const second = {
    ...first,
    key: "second",
    scope: 3,
    input: { expected_project_revision: 8 },
  };
  const [a, b] = await Promise.all([
    freezeStudioCopy("owner", "copy", first),
    freezeStudioCopy("owner", "copy", second),
  ]);
  expect(a.key).toBe(b.key);
  expect(a.input).toEqual(b.input);
  expect((await freezeStudioCopy("owner", "copy", second)).scope).toBe(2);
});

it("转绘回执保留素材和草稿编号，同时释放已上传的文件", async () => {
  await persistStudioInput("actor", "video", {
    kind: "redraw",
    market: "中国大陆",
    style: "水墨",
  });
  await rememberRedraw("actor", "video", { uploadedID: "asset" });
  await rememberRedraw("actor", "video", { draftID: "draft" });
  expect(await restoreStudioInput("actor", "video")).toMatchObject({
    kind: "redraw",
    market: "中国大陆",
    style: "水墨",
    uploadedID: "asset",
    draftID: "draft",
  });
});

it("身份或空间变化会释放原文件和未提交文本", () => {
  persistStudioInput("actor", "p", { kind: "upload", text: "未受理" });
  setCreationScope("another-space");
  expect(restoreStudioInput("actor", "p")).toBeUndefined();
  setCreationScope(null);
});

it("整页重新载入不会找回未受理的原文或文件", () => {
  const file = new File(["未受理"], "场记.txt", { type: "text/plain" });
  persistStudioInput("actor", "fresh", { kind: "upload", text: "场记", file });
  expect(restoreStudioInput("actor", "fresh")).toMatchObject({ file });
  jest.isolateModules(() => {
    const fresh =
      require("@/app/short-drama/studio-handoff") as typeof import("@/app/short-drama/studio-handoff");
    expect(fresh.restoreStudioInput("actor", "fresh")).toBeUndefined();
  });
});
