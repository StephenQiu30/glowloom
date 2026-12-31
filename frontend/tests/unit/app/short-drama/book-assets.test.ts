import { expect, it } from "@jest/globals";
import {
  scriptCast,
  sameRoleNames,
  bookPlan,
  checkedNodes,
  mergeReferences,
} from "@/app/short-drama/book-assets";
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
it("只有对应画布和选文的实际落卡回执才可入库", () => {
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
