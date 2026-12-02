/** @jest-environment node */
import "fake-indexeddb/auto";
import { expect, it } from "@jest/globals";
import {
  consumeStudioInput,
  freezeStudioCopy,
  persistStudioInput,
  rememberRedraw,
  restoreStudioInput,
} from "@/app/short-drama/studio-handoff";
import type { PersonalReferenceCopy } from "@/components/media/copy-personal-references";

it("从持久存储恢复同一账号空间与项目的输入，确认消费后删除", async () => {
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

it("两个窗口重开沿用第一次复制的幂等键、原版本与请求内容", async () => {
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
  expect((await freezeStudioCopy("owner", "copy", second)).scope).toBe(3);
});

it("刷新转绘可恢复原视频与草稿，同时释放已上传的文件", async () => {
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
