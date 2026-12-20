import { fireEvent, render, screen, within } from "@testing-library/react";
import { expect, it, jest } from "@jest/globals";
import { FlowEditor } from "@/components/conversations/creation-flow-editor";
import {
  checkFlow,
  flowMethods,
  readFlowNodes,
} from "@/components/conversations/creation-flow";

const brief = {
  name: "提案问题",
  enabled: true,
  entries: ["canvas"],
  flow_eligible: true,
  builtin_name: "questions",
  resource_hash: "a".repeat(64),
  delivery_kind: "text",
};
const draft = {
  ...brief,
  name: "分镜卡片",
  builtin_name: "storyboard",
  resource_hash: "b".repeat(64),
  delivery_kind: "canvas-cards",
};
const methods = [brief, draft];

it("edits a bounded graph and validates dependencies before applying a write", () => {
  const apply = jest.fn();
  render(
    <FlowEditor
      onClose={() => {}}
      disabled={false}
      control={{
        methods,
        apply,
        clear: () => {},
        flow: undefined,
        issue: undefined,
        error: undefined,
      }}
    />,
  );
  fireEvent.change(screen.getByLabelText("第 1 步任务"), {
    target: { value: "检查方向" },
  });
  fireEvent.click(screen.getByRole("button", { name: "添加步骤" }));
  fireEvent.change(screen.getByLabelText("第 2 步方法"), {
    target: { value: "storyboard" },
  });
  fireEvent.change(screen.getByLabelText("第 2 步任务"), {
    target: { value: "输出镜头" },
  });
  const link = within(
    screen.getByRole("group", { name: "第 1 步前置步骤" }),
  ).getByRole("button");
  fireEvent.click(link);
  fireEvent.click(screen.getByRole("button", { name: "用于本轮" }));
  expect(screen.getByRole("alert").textContent).toContain("循环");
  expect(apply).not.toHaveBeenCalled();
  fireEvent.click(link);
  fireEvent.click(screen.getByRole("button", { name: "用于本轮" }));
  expect(apply).toHaveBeenCalledWith([
    {
      id: "s1",
      title: "提案问题",
      skill: "questions",
      task: "检查方向",
      digest: brief.resource_hash,
      after: [],
    },
    {
      id: "s2",
      title: "分镜卡片",
      skill: "storyboard",
      task: "输出镜头",
      digest: draft.resource_hash,
      after: ["s1"],
    },
  ]);
});

it("excludes unsupported methods, strips untrusted metadata and never substitutes a changed method", () => {
  expect(
    flowMethods([
      ...methods,
      { ...draft, flow_eligible: false },
      { ...brief, enabled: false },
    ]),
  ).toEqual(methods);
  const a = {
    id: "s1",
    title: "开场",
    skill: "questions",
    task: "核对",
    digest: brief.resource_hash,
    after: [],
  };
  const b = {
    ...a,
    id: "s2",
    skill: "storyboard",
    digest: draft.resource_hash,
  };
  expect(checkFlow([a, b], methods)).toContain("所有分支");
  expect(checkFlow([a, { ...b, after: ["s1"] }], methods)).toBeUndefined();
  expect(checkFlow([{ ...a, digest: "d".repeat(64) }], methods)).toContain(
    "重新选择",
  );
  expect(
    readFlowNodes({ nodes: [{ ...a, tools: ["pay"], role: "admin" }] }),
  ).toEqual([a]);
  expect(readFlowNodes({ nodes: [{ ...a, after: [{}] }] })).toBeUndefined();
});

it("keeps an image proposal at the only terminal and explains the separate approval", () => {
  const final = {
    ...brief,
    name: "单张画面报价",
    builtin_name: "frame",
    required_input: "single_image_flow",
    resource_hash: "f".repeat(64),
  };
  const options = [brief, draft, final];
  const start = {
    id: "s1",
    title: "方案",
    task: "检查方向",
    skill: "questions",
    digest: brief.resource_hash,
    after: [],
  };
  const pending = {
    id: "s2",
    title: final.name,
    task: "检查报价",
    skill: "frame",
    digest: final.resource_hash,
    after: ["s1"],
  };
  expect(checkFlow([start, pending], options)).toBeUndefined();
  expect(
    checkFlow([start, pending, { ...start, id: "s3", after: ["s2"] }], options),
  ).toContain("所有分支");
  expect(
    checkFlow(
      [
        start,
        pending,
        {
          ...pending,
          id: "s3",
          skill: "storyboard",
          digest: draft.resource_hash,
        },
      ],
      options,
    ),
  ).toContain("一个");
  render(
    <FlowEditor
      disabled={false}
      onClose={() => {}}
      control={{
        methods: options,
        apply: jest.fn(),
        clear: () => {},
        flow: undefined,
        issue: undefined,
        error: undefined,
      }}
    />,
  );
  expect(
    (screen.getByLabelText("第 1 步方法") as HTMLSelectElement).value,
  ).toBe("questions");
  fireEvent.change(screen.getByLabelText("第 1 步方法"), {
    target: { value: "frame" },
  });
  expect(screen.getByText(/批准报价后才会生成/)).toBeTruthy();
});
