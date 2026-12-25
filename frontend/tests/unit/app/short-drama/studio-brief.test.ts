import { expect, it } from "@jest/globals";
import { readStudioBrief, studioBrief } from "@/app/short-drama/studio-brief";
it("从服务端恢复分段元数据与空行，保留电商模式", () => {
  const input = readStudioBrief({
    revision: 1,
    draft: {
      params: {
        studio_v1_0: '{"mode":"commerce","market":"海',
        studio_v1_1: '外","episodes":5}',
      },
      document: {
        content: [
          { content: [{ text: "第一幕" }] },
          {},
          { content: [{ text: "第二幕" }] },
        ],
      },
    },
  });
  expect(input).toMatchObject({
    kind: "create",
    prompt: "第一幕\n\n第二幕",
    settings: { commerce: true, market: "海外", episodes: 5 },
  });
});
it("建项不发送本机文件或文件名", () => {
  const brief = studioBrief({
    kind: "upload",
    text: "",
    file: new File(["private"], "private.docx"),
  });
  expect(brief.needs_file).toBe(true);
  expect(JSON.stringify(brief)).not.toContain("private");
});
it("拒绝恢复已修改或非建项草稿", () => {
  expect(() => readStudioBrief({ revision: 2, draft: {} })).toThrow();
  expect(() =>
    readStudioBrief({
      revision: 1,
      draft: { params: {}, document: { content: [] } },
    }),
  ).toThrow();
});

it("翻译草稿恢复语种并要求重选未上传文件", () => {
  const translation = { source: "zh", target: "ja" };
  const brief = studioBrief({
    kind: "redraw",
    market: "",
    style: "",
    file: new File(["video"], "local.mp4"),
    translation,
  });
  expect(brief).toEqual({
    mode: "translation",
    needs_file: true,
    source_language: "zh",
    target_language: "ja",
  });
  expect(
    readStudioBrief({
      revision: 1,
      draft: {
        params: { studio_v1_0: JSON.stringify(brief) },
        document: { content: [] },
      },
    }),
  ).toMatchObject({ kind: "redraw", needsFile: true, translation });
});
