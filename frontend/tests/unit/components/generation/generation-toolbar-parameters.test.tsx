import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { GenerationToolbarParameters } from "@/components/generation/generation-toolbar-parameters";

import { afterEach, expect, it, jest } from "@jest/globals";

import { mockFn } from "../../../test-mocks";

afterEach(cleanup);

it("创作抽屉展开到静止指针下时不打开参数，移动指针后才预览", async () => {
  jest.useFakeTimers();
  try {
    render(
      <div data-slot="sheet-content">
        <GenerationToolbarParameters
          enabled
          disabled={false}
          maxOutputs={2}
          params={{ output_count: 1 }}
          onChange={mockFn()}
        />
      </div>,
    );
    const trigger = screen.getByRole("button", { name: "生成参数" });
    const pointer = { pointerType: "mouse", clientX: 160, clientY: 462 };
    fireEvent.pointerOver(trigger, pointer);
    fireEvent.pointerMove(trigger, pointer);
    await act(async () => {
      jest.advanceTimersByTime(300);
    });
    expect(screen.queryByRole("dialog", { name: "生成参数" })).toBeNull();
    fireEvent.pointerMove(trigger, { ...pointer, clientX: 165 });
    await act(async () => {
      jest.advanceTimersByTime(200);
    });
    expect(screen.getByRole("dialog", { name: "生成参数" })).toBeTruthy();
  } finally {
    jest.useRealTimers();
  }
});

it("悬停可预览生成数量，移入浮层保持展开并可直接修改", async () => {
  const change = mockFn();
  render(
    <>
      <button type="button">正文</button>
      <GenerationToolbarParameters
        enabled
        disabled={false}
        maxOutputs={2}
        params={{ output_count: 1 }}
        onChange={change}
      />
    </>,
  );
  const editor = screen.getByRole("button", { name: "正文" });
  const trigger = screen.getByRole("button", { name: "生成数量" });
  editor.focus();
  fireEvent.pointerOver(trigger, { pointerType: "mouse" });
  const panel = await screen.findByRole("dialog", { name: "生成数量" });
  expect(document.activeElement).toBe(editor);

  fireEvent.pointerOut(trigger, {
    pointerType: "mouse",
    relatedTarget: editor,
  });
  fireEvent.pointerOver(panel, { pointerType: "mouse" });
  fireEvent.click(screen.getByRole("radio", { name: "2" }));
  expect(change).toHaveBeenCalledWith({ output_count: 2 });

  fireEvent.pointerOut(panel, { pointerType: "mouse", relatedTarget: editor });
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(document.activeElement).toBe(editor);
});

it("数量独立选择，保留模型上限和其他参数且不提交表单", async () => {
  const change = mockFn(),
    submit = mockFn();
  render(
    <form onSubmit={submit}>
      <GenerationToolbarParameters
        enabled
        disabled={false}
        maxOutputs={2}
        params={{ output_count: 1, duration_ms: 5000 }}
        onChange={change}
      >
        参数内容
      </GenerationToolbarParameters>
    </form>,
  );
  fireEvent.click(screen.getByRole("button", { name: "生成数量" }));
  expect(await screen.findByRole("radio", { name: "2" })).toBeTruthy();
  expect(screen.queryByRole("radio", { name: "3" })).toBeNull();
  fireEvent.click(screen.getByRole("radio", { name: "2" }));
  expect(change).toHaveBeenCalledWith({ output_count: 2, duration_ms: 5000 });
  expect(submit).not.toHaveBeenCalled();
});
it("未选择模型不伪造数量时长，参数提示仍可查看", async () => {
  render(
    <GenerationToolbarParameters
      enabled={false}
      disabled={false}
      maxOutputs={8}
      params={{}}
      onChange={() => {}}
    />,
  );
  expect(screen.queryByRole("button", { name: "生成数量" })).toBeNull();
  expect(screen.queryByRole("button", { name: "视频时长" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "生成参数" }));
  expect(
    await screen.findByText("请先选择可用模型，再配置生成参数。"),
  ).toBeTruthy();
});

it("限单张时省略数量入口，并将智能比例以中文展示", () => {
  render(
    <GenerationToolbarParameters
      enabled
      disabled={false}
      maxOutputs={1}
      params={{ aspect_ratio: "adaptive", resolution: "2K" }}
      onChange={() => {}}
    >
      比例和清晰度
    </GenerationToolbarParameters>,
  );
  expect(
    screen.getByRole("button", { name: "生成参数" }).textContent,
  ).toContain("智能比例");
  expect(screen.queryByRole("button", { name: "生成数量" })).toBeNull();
  expect(screen.queryByRole("button", { name: "图片背景" })).toBeNull();
});

it("模型收紧数量上限后，仍可把历史草稿调整为单张", async () => {
  const change = mockFn();
  render(
    <GenerationToolbarParameters
      enabled
      disabled={false}
      maxOutputs={1}
      params={{ output_count: 4 }}
      onChange={change}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "生成数量" }));
  fireEvent.click(await screen.findByRole("radio", { name: "1" }));
  expect(change).toHaveBeenCalledWith({ output_count: 1 });
});

it("真实视频模型的 ratio 与秒制 duration 使用可读摘要并保留字段单位", async () => {
  const change = mockFn();
  render(
    <GenerationToolbarParameters
      enabled
      disabled={false}
      maxOutputs={1}
      duration={{
        field: "duration",
        label: "duration",
        type: "integer",
        component: "input",
        min: 4,
        max: 10,
      }}
      params={{ ratio: "16:9", resolution: "720p", duration: 5 }}
      onChange={change}
    />,
  );
  const parameters = screen.getByRole("button", { name: "生成参数" });
  expect(parameters.textContent).toContain("16:9");
  expect(parameters.textContent).toContain("720p");
  const duration = screen.getByRole("button", { name: "视频时长" });
  expect(duration.textContent).toBe("5s");
  fireEvent.click(duration);
  const input = await screen.findByRole("spinbutton", { name: "时长（秒）" });
  fireEvent.change(input, { target: { value: "8" } });
  expect(change).toHaveBeenCalledWith({
    ratio: "16:9",
    resolution: "720p",
    duration: 8,
  });
});
