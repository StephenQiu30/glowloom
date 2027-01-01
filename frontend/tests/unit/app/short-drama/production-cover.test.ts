import { expect, it } from "@jest/globals";
import {
  productionCover,
  projectedAssets,
} from "@/app/short-drama/production-cover";
import { emptyDirectorConfig } from "@/components/canvas-editor/director/director-model";
import { createDirectorDocument } from "@/components/canvas-editor/director/director-workspaces";
import {
  emptyTimelineConfig,
  editTimeline,
} from "@/components/canvas-editor/timeline/timeline-model";

it("导演台优先使用当前工作区指定的封面，不用其他机位或旧工作区的图片替代", () => {
  const scene = emptyDirectorConfig();
  const shot = scene.shots[0];
  const photo = () => ({
    asset_id: crypto.randomUUID(),
    id: crypto.randomUUID(),
    name: "机位拍摄",
    created_at: new Date().toISOString(),
  });
  const first = photo(),
    latest = photo();
  shot.screenshots = [first, latest];
  const node = (director: API.DirectorConfig) =>
    productionCover({ node_type: "director", config: { director } });
  expect(node(createDirectorDocument(scene))?.id).toBe(latest.asset_id);
  scene.cover = { shot_id: shot.id, asset_id: first.asset_id };
  const document = createDirectorDocument(scene);
  expect(node(document)).toMatchObject({ id: first.asset_id, kind: "image" });
  expect(node({ ...document, mode: "dynamic" })?.id).toBeUndefined();
  expect(node({ ...document, version: 0 })).toBeUndefined();
});

it("剪辑封面取第一个可见画面，并使用全片时长，不依赖片段数组的存储顺序", () => {
  const video = () => ({
    id: crypto.randomUUID(),
    project_id: crypto.randomUUID(),
    kind: "video",
    revision: 1,
    duration_ms: 2000,
    file_name: "镜头",
  });
  const a = video(),
    b = video();
  const timeline = editTimeline(emptyTimelineConfig(), {
    type: "add",
    assets: [{ asset: a }, { asset: b }],
  });
  const cover = () =>
    productionCover({ node_type: "timeline", config: { timeline } });
  timeline.clips.reverse();
  expect(cover()).toMatchObject({ id: a.id, kind: "video", label: "00:04" });
  timeline.tracks[0].visible = false;
  expect(cover()?.id).toBeUndefined();
  expect(
    productionCover({
      node_type: "timeline",
      config: { timeline: { version: 0 } },
    }),
  ).toBeUndefined();
});

it("按入库标识关联图片、道具和旧主体封面，排除同名副本", () => {
  const node = (id: string, link: string) =>
    ({
      id,
      title: "同名",
      node_type: "image",
      config: { editor: { parameters: { values: { libraryEntryId: link } } } },
      media_ref: { asset_id: id + "-media" },
    }) as API.NodeDTO;
  const index = projectedAssets([
    node("a", "a"),
    node("b", "a"),
    node("c", "c"),
    node("prop", "prop"),
    {
      id: "legacy",
      node_type: "subject",
      config: { subject: { local: { primary: { asset_id: "photo" } } } },
    } as API.NodeDTO,
  ]);
  expect([...index.keys()]).toEqual(["a", "c", "prop", "legacy"]);
  expect(index.get("prop")?.image).toBe("prop-media");
  expect(index.get("legacy")?.image).toBe("photo");
});
