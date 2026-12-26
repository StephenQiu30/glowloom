import { afterEach, expect, it, jest } from "@jest/globals";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { DramaAssetDetailsDialog } from "@/components/canvas/drama-asset-details";
import { DramaStoryboard } from "@/components/canvas/drama-storyboard";
import { CharacterDialog } from "@/components/canvas/drama-character";
import {
  addDramaNode,
  boardClips,
  createDramaStartNode,
} from "@/components/canvas/drama-nodes";
import { replaceCanvasNodeAsset } from "@/components/canvas-editor/lib/canvas-asset-replacement";
import type { CanvasEditorState } from "@/components/canvas-editor/lib/canvas-document-adapter";
import type { CanvasYjsLiveSession } from "@/components/canvas/yjs-live-session";

afterEach(cleanup);
const button = (name: string) => screen.getByRole("button", { name });
it("选角同组单选、移除与取消不会直接写入已保存的设定", () => {
  const onClose = jest.fn(),
    onApply = jest.fn();
  const initial = { 题材世界: ["都市职场"] };
  render(
    <CharacterDialog
      kind="casting"
      initial={initial}
      disabled={false}
      onApply={onApply}
      onClose={onClose}
    />,
  );
  const dialog = within(screen.getByRole("dialog", { name: "短剧选角" }));
  fireEvent.click(dialog.getByText("县城悬疑"));
  expect(dialog.queryByRole("button", { name: "移除都市职场" })).toBeNull();
  fireEvent.click(button("移除县城悬疑"));
  fireEvent.click(button("取消"));
  expect(initial).toEqual({ 题材世界: ["都市职场"] });
  expect(onClose).toHaveBeenCalledTimes(1);
  expect(onApply).not.toHaveBeenCalled();
});
it("服化道跨标签页保留多选的配饰并只在应用时提交", () => {
  const onApply = jest.fn();
  render(
    <CharacterDialog
      kind="wardrobe"
      initial={{}}
      disabled={false}
      onApply={onApply}
      onClose={jest.fn()}
    />,
  );
  fireEvent.click(screen.getByText("寸头"));
  const tab = screen.getByRole("tab", { name: "配饰与随身道具" });
  fireEvent.keyDown(tab, { key: "Enter" });
  fireEvent.click(button("眼镜"));
  fireEvent.click(button("腕表"));
  expect(onApply).not.toHaveBeenCalled();
  fireEvent.click(button("应用设定"));
  expect(onApply).toHaveBeenCalledWith({
    发型: ["寸头"],
    配饰与随身道具: ["眼镜", "腕表"],
  });
});

function storyboard(writable = true) {
  const graph: CanvasEditorState = {
    nodes: [],
    connections: [],
    backgroundMode: "dots",
    showImageInfo: false,
    viewport: { x: 0, y: 0, k: 1 },
  };
  const board = addDramaNode(graph, "drama:storyboard");
  const first = boardClips(board.graph, board.id)[0];
  const draft = createDramaStartNode("video", "草稿", "雨夜");
  draft.serviceData!.config!.draft!.composer!.params = { duration: 10 };
  const original = { ...first, serviceData: draft.serviceData };
  const client = {
    getSnapshot: () => ({ connected: true, writable, migration: false }),
  } as unknown as CanvasYjsLiveSession;
  const fileId = crypto.randomUUID();
  return function renderStoryboard(version?: string) {
    const clip = version
      ? replaceCanvasNodeAsset(original, {
          kind: "video",
          url: "blob:preview-" + version,
          title: "测试视频",
          fileId,
          fileVersion: version,
        })
      : original;
    return (
      <DramaStoryboard
        projectID="test-project"
        boardID={board.id}
        client={client}
        graph={{
          ...board.graph,
          nodes: board.graph.nodes.map((node) =>
            node.id === clip.id ? clip : node,
          ),
        }}
        mediaNodes={[clip]}
        selected={true}
        renderInput={() => "片段编辑器"}
        reading={false}
        connectImage={jest.fn()}
        pickVideo={jest.fn()}
      />
    );
  };
}
it("导入视频按播放时长显示，替换文件版本后不沿用旧时长，不覆盖生成设置", () => {
  const ui = storyboard();
  const { rerender } = render(ui());
  const tile = () => button("片段 01");
  expect(tile().textContent).toContain("10s");
  rerender(ui("3"));
  expect(tile().textContent).not.toContain("10s");
  const preview = tile().querySelector("video")!;
  Object.defineProperty(preview, "duration", {
    value: 1.25,
    configurable: true,
  });
  fireEvent.durationChange(preview);
  expect(tile().textContent).toContain("1.25s");
  rerender(ui("4"));
  expect(tile().textContent).not.toContain("1.25s");
  rerender(ui());
  expect(tile().textContent).toContain("10s");
});
it("只读故事板允许查看片段，禁止编辑结构和选择视频", () => {
  render(storyboard(false)());
  expect(button("单片段模式").hasAttribute("disabled")).toBe(true);
  for (const name of ["片段 01 更多操作", "新增片段", "选择视频"]) {
    expect(screen.queryByRole("button", { name })).toBeNull();
  }
  fireEvent.click(button("全屏编辑"));
  expect(screen.getByRole("dialog", { name: "分镜编辑" })).toBeTruthy();
});
it("全屏列表和平铺独立于画布模式，批量选择时不挂载生成编辑器", () => {
  render(storyboard()());
  fireEvent.click(button("全屏编辑"));
  const dialog = within(screen.getByRole("dialog", { name: "分镜编辑" }));
  expect(dialog.getByText("片段编辑器")).toBeTruthy();
  fireEvent.click(button("收起制作资产库"));
  expect(button("展开制作资产库").getAttribute("aria-expanded")).toBe("false");
  fireEvent.click(dialog.getByRole("radio", { name: "平铺视图" }));
  expect(dialog.getByRole("group", { name: "平铺分镜" })).toBeTruthy();
  expect(dialog.getAllByText("片段编辑器")).toHaveLength(1);
  fireEvent.click(button("批量"));
  expect(dialog.queryByText("片段编辑器")).toBeNull();
  fireEvent.click(dialog.getByRole("checkbox", { name: "全选" }));
  expect(
    dialog
      .getByRole("checkbox", { name: "选择片段 01" })
      .getAttribute("aria-checked"),
  ).toBe("true");
  fireEvent.click(button("取消"));
  fireEvent.click(dialog.getByRole("radio", { name: "列表视图" }));
  expect(dialog.getByText("片段编辑器")).toBeTruthy();
  fireEvent.click(button("关闭分镜编辑"));
  expect(button("单片段模式")).toBeTruthy();
});

it("场景信息只在明确保存时提交，分集多选保留项目中的分集标识", async () => {
  const onSave = jest.fn(),
    onClose = jest.fn();
  const initial = {
    kind: "scene" as const,
    name: "渡口",
    variant: "远景",
    episodes: [],
  };
  render(
    <DramaAssetDetailsDialog
      nodeID="scene1"
      nodes={[]}
      initial={initial}
      episodes={[
        { id: "episode-a", number: 1 },
        { id: "episode-c", number: 3 },
      ]}
      disabled={false}
      onSave={onSave}
      onClose={onClose}
    />,
  );
  expect(button("保存").hasAttribute("disabled")).toBe(true);
  fireEvent.change(screen.getByRole("textbox", { name: "场景视角名称" }), {
    target: { value: "主入口" },
  });
  fireEvent.click(button("出现集数"));
  expect(screen.queryByRole("textbox", { name: "手动标记集数" })).toBeNull();
  fireEvent.click(screen.getByRole("checkbox", { name: "第 3 集" }));
  fireEvent.click(screen.getByRole("checkbox", { name: "第 1 集" }));
  expect(onSave).not.toHaveBeenCalled();
  fireEvent.keyDown(screen.getByRole("dialog", { name: "出现集数选项" }), {
    key: "Escape",
  });
  fireEvent.click(await screen.findByRole("button", { name: "保存" }));
  expect(onSave).toHaveBeenCalledWith({
    ...initial,
    variant: "主入口",
    episodes: [
      { id: "episode-a", number: 1 },
      { id: "episode-c", number: 3 },
    ],
  });
  expect(initial.episodes).toEqual([]);
});
