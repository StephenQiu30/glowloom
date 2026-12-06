import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";

import { afterEach, expect, it, jest } from "@jest/globals";
import { SWRConfig } from "swr";

import { mockFn } from "../../../../test-mocks";

jest.doMock("next/navigation", () => ({
  useRouter: () => ({ push: mockFn() }),
}));

const listExploreSkills = jest.fn<() => Promise<API.SkillVersion[]>>();
jest.doMock("@/api/agent", () => ({ listExploreSkills }));

const { ExplorePage } =
  require("@/app/explore/_components/explore-page") as typeof import("@/app/explore/_components/explore-page");
const { PageToolbarContext } =
  require("@/components/layout/page-toolbar") as typeof import("@/components/layout/page-toolbar");

afterEach(cleanup);

function selectTab(name: string) {
  fireEvent.mouseDown(screen.getByRole("tab", { name }), {
    button: 0,
    ctrlKey: false,
  });
}

it("places all categories in the shared header slot and starts with featured work", () => {
  const header = document.createElement("header");
  document.body.append(header);
  const view = render(
    <PageToolbarContext.Provider value={header}>
      <ExplorePage />
    </PageToolbarContext.Provider>,
  );
  expect(
    Array.from(header.querySelectorAll('[role="tab"]')).map(
      (tab) => tab.textContent,
    ),
  ).toEqual([
    "精选",
    "短剧漫剧",
    "影视作品",
    "动画动漫",
    "广告营销",
    "平面设计",
    "电商",
    "其他",
    "技能",
    "活动",
  ]);
  expect(
    screen.getByRole("tab", { name: "精选" }).getAttribute("aria-selected"),
  ).toBe("true");
  expect(screen.queryByRole("tablist", { name: "作品场景" })).toBeNull();
  expect(
    screen.getByRole("button", { name: "声色之间的产品灵感" }),
  ).toBeTruthy();
  view.unmount();
  expect(header.childElementCount).toBe(0);
  header.remove();
});

it("retains the current scene on reselection but resets after a category change", () => {
  render(<ExplorePage />);
  selectTab("影视作品");
  selectTab("视觉设定");
  selectTab("影视作品");
  expect(
    screen.getByRole("tab", { name: "视觉设定" }).getAttribute("aria-selected"),
  ).toBe("true");
  selectTab("短剧漫剧");
  expect(
    screen.getByRole("tab", { name: "短剧作品" }).getAttribute("aria-selected"),
  ).toBe("true");
  selectTab("影视作品");
  expect(
    screen.getByRole("tab", { name: "短片作品" }).getAttribute("aria-selected"),
  ).toBe("true");
});

it("shows published skills with data-driven filters and keeps activity controls separate", async () => {
  listExploreSkills.mockResolvedValue([
    {
      skill_id: "reference-images",
      name: "角色参考图",
      description: "生成角色设定图",
      version: "1.0.0",
      enabled: true,
      generation_kind: "image",
    },
    {
      skill_id: "dialog-review",
      name: "对白审阅",
      description: "检查对白",
      version: "1.0.0",
      enabled: true,
      delivery_kind: "text",
    },
  ]);
  render(
    <SWRConfig value={{ provider: () => new Map() }}>
      <ExplorePage />
    </SWRConfig>,
  );
  expect(listExploreSkills).not.toHaveBeenCalled();
  selectTab("技能");
  const filters = within(
    await screen.findByRole("tablist", { name: "技能分类" }),
  );
  expect(filters.getAllByRole("tab").map((tab) => tab.textContent)).toEqual([
    "全部技能",
    "图片",
    "文本",
  ]);
  expect(
    filters.getByRole("tab", { name: "全部技能", selected: true }),
  ).toBeTruthy();
  expect(screen.getByRole("heading", { name: "对白审阅" })).toBeTruthy();
  selectTab("图片");
  expect(screen.getByRole("heading", { name: "角色参考图" })).toBeTruthy();
  expect(screen.queryByRole("heading", { name: "对白审阅" })).toBeNull();
  selectTab("活动");
  expect(screen.queryByRole("tablist", { name: "作品场景" })).toBeNull();
  expect(screen.queryByRole("button", { name: "发布短片" })).toBeNull();
  expect(screen.queryByRole("tablist", { name: "技能分类" })).toBeNull();
  expect(screen.getByText("活动尚未开放")).toBeTruthy();
});

it("filters labeled examples by the exact advertising scene", () => {
  render(<ExplorePage />);
  selectTab("广告营销");
  expect(screen.queryByText("AI 生成示例")).toBeNull();
  expect(
    screen.queryByRole("button", { name: /声色之间 · 耳机广告/ }),
  ).toBeNull();
  selectTab("社媒营销");
  expect(screen.queryByText("AI 生成示例")).toBeNull();
  expect(
    screen.getByRole("button", { name: /声色之间 · 耳机广告/ }),
  ).toBeTruthy();
  expect(
    screen.queryByRole("button", { name: /声色之间 · 产品概念/ }),
  ).toBeNull();
});

it("opens a labeled drama poster as an image from the studio deep link", async () => {
  render(<ExplorePage initialCategory="work.drama" />);
  const posters = within(screen.getByRole("region", { name: "作品列表" }));
  const first = posters.getByRole("button", {
    name: "雾港来信",
    description: "织光 · 短剧海报示例",
  });
  expect(posters.getAllByRole("button")).toHaveLength(6);
  fireEvent.click(first);
  const dialog = await screen.findByRole("dialog", { name: "雾港来信" });
  expect(within(dialog).getByRole("img").getAttribute("src")).toBe(
    "/design/reference/covers/fog-harbor.webp",
  );
  expect(dialog.querySelector("video")).toBeNull();
});

it("reserves the skill filters and cards while the catalog is pending", () => {
  listExploreSkills.mockReturnValueOnce(new Promise(() => {}));
  render(
    <SWRConfig value={{ provider: () => new Map() }}>
      <ExplorePage initialCategory="skill" />
    </SWRConfig>,
  );
  const status = screen.getByRole("status", { name: "正在加载技能" });
  expect(status.querySelectorAll("li").length).toBeGreaterThan(1);
  expect(screen.queryByText("暂无已发布技能")).toBeNull();
});
