// Original built-in artwork. These are catalog entries, never project asset IDs.
export const characterTemplates = [
  {
    id: "keeper",
    name: "灯塔守望者",
    era: "现代",
    age: "中年",
    gender: "男性",
  },
  {
    id: "botanist",
    name: "温室花艺师",
    era: "现代",
    age: "青年",
    gender: "女性",
  },
  { id: "rider", name: "北境游侠", era: "古代", age: "青年", gender: "男性" },
  { id: "curator", name: "博物馆长", era: "近代", age: "老年", gender: "女性" },
  {
    id: "reporter",
    name: "胶片摄影师",
    era: "年代",
    age: "青年",
    gender: "女性",
  },
] as const;

export type CharacterTemplate = (typeof characterTemplates)[number];
export const characterViews = ["full", "portrait", "views"] as const;
export type CharacterView = (typeof characterViews)[number];
export const characterViewNames = {
  full: "立绘图",
  portrait: "肖像特写",
  views: "三视图",
};
export const templateImage = (
  template: CharacterTemplate,
  view: CharacterView,
) => "/design/character-studio/" + template.id + "-" + view + ".webp";
