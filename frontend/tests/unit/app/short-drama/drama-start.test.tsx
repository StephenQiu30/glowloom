import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, jest } from "@jest/globals";
import {
  serviceGraph,
  serviceDocumentFromEditor,
} from "@/components/canvas/service-graph";
import {
  DramaStart,
  createDramaStartNode,
} from "@/components/canvas/drama-start";

afterEach(cleanup);

it("切换工具页不会创建节点，选中工具后只填入对应提示词", () => {
  const create = jest.fn();
  render(<DramaStart onCreate={create} />);
  fireEvent.click(screen.getByRole("button", { name: "下一页工具" }));
  expect(create).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: /光影变化/ }));
  expect(create).toHaveBeenCalledWith(
    "image",
    "光影变化",
    expect.stringContaining("自然光"),
  );
});
it("剪辑入口创建时间线，关闭起点后释放画布", () => {
  const create = jest.fn();
  render(<DramaStart onCreate={create} />);
  fireEvent.click(screen.getByRole("button", { name: "多轨剪辑器" }));
  expect(create).toHaveBeenCalledWith("timeline", "多轨剪辑器", "");
  fireEvent.click(screen.getByRole("button", { name: "关闭快速新建" }));
  expect(screen.queryByRole("region", { name: "快速新建节点" })).toBeNull();
});

it("角色设定卡随画布保存并恢复生成编辑器草稿", () => {
  const base: API.DocumentDTO = {
    id: crypto.randomUUID(),
    project_id: crypto.randomUUID(),
    revision: "1",
    schema_version: 1,
    operation_version: 1,
    permissions: { read: true, write: true },
    nodes: [],
    edges: [],
  };
  const state = serviceGraph(base, base.id!, base.project_id!);
  const node = createDramaStartNode("image", "角色设定卡", "保持五官一致");
  const saved = serviceDocumentFromEditor(base, { ...state, nodes: [node] });
  const restored = serviceGraph(saved, base.id!, base.project_id!);
  expect(restored.nodes).toHaveLength(1);
  expect(restored.nodes[0]).toMatchObject({
    id: node.id,
    title: "角色设定卡",
    serviceData: {
      config: {
        draft: {
          composer: {
            document: {
              content: [
                {
                  type: "paragraph",
                  content: [{ type: "text", text: "保持五官一致" }],
                },
              ],
            },
          },
        },
      },
    },
  });
});
