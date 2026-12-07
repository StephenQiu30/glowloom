import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { GenerationParameters } from "@/components/generation/generation-parameters";

import { afterEach, expect, it } from "@jest/globals";

import { mockFn } from "../../../test-mocks";

afterEach(cleanup);

it("图片画质和尺寸以可读选项显示，并写回供应商声明的原值", () => {
  const change = mockFn();
  render(
    <GenerationParameters
      fields={[
        {
          field: "quality",
          label: "quality",
          type: "string",
          component: "select",
          enum: ["medium", "high"],
        },
        {
          field: "size",
          label: "size",
          type: "string",
          component: "select",
          enum: ["1024x1024", "1024x1536", "1536x1024"],
        },
      ]}
      params={{ size: "1024x1024", quality: "medium" }}
      maxOutputs={1}
      disabled={false}
      compact
      includeOutputCount={false}
      onChange={change}
    />,
  );
  expect(screen.getByRole("radiogroup", { name: "画质" })).toBeTruthy();
  expect(screen.getByRole("radiogroup", { name: "画面比例" })).toBeTruthy();
  expect(screen.queryByText("自定义")).toBeNull();
  expect(
    screen.getByRole("radio", { name: "1:1" }).getAttribute("aria-checked"),
  ).toBe("true");
  const width = screen.getByRole("textbox", { name: "宽度（像素）" });
  expect(width).toHaveProperty("value", "1024");
  expect(width).toHaveProperty("readOnly", true);
  fireEvent.click(screen.getByRole("radio", { name: "高" }));
  expect(change).toHaveBeenLastCalledWith({
    size: "1024x1024",
    quality: "high",
  });
  fireEvent.click(screen.getByRole("radio", { name: "2:3" }));
  expect(change).toHaveBeenLastCalledWith({
    size: "1024x1536",
    quality: "medium",
  });
});

it("比例与清晰度只展示模型声明的选项，取消选中不清空草稿", () => {
  const change = mockFn();
  render(
    <GenerationParameters
      fields={[
        {
          field: "aspect_ratio",
          label: "比例",
          type: "string",
          component: "select",
          enum: ["16:9", "9:16"],
        },
        {
          field: "resolution",
          label: "清晰度",
          type: "string",
          component: "select",
          enum: ["720P"],
        },
      ]}
      params={{ aspect_ratio: "16:9", resolution: "720P" }}
      maxOutputs={1}
      disabled={false}
      compact
      onChange={change}
    />,
  );
  expect(
    screen.getByRole("radio", { name: "16:9" }).getAttribute("aria-checked"),
  ).toBe("true");
  expect(screen.queryByRole("radio", { name: "1080P" })).toBeNull();
  fireEvent.click(screen.getByRole("radio", { name: "16:9" }));
  expect(change).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("radio", { name: "9:16" }));
  expect(change).toHaveBeenLastCalledWith({
    aspect_ratio: "9:16",
    resolution: "720P",
  });
});
it("Select 数字枚举通过真实选项交互，保留零值与参数类型", async () => {
  const change = mockFn();
  render(
    <GenerationParameters
      fields={[
        {
          field: "seed",
          label: "随机种子",
          type: "integer",
          component: "select",
          enum: [0, 1, 2, 3, 4, 5, 6, 7],
        },
      ]}
      params={{}}
      maxOutputs={1}
      disabled={false}
      compact={false}
      onChange={change}
    />,
  );
  fireEvent.keyDown(screen.getByRole("combobox", { name: "随机种子" }), {
    key: "ArrowDown",
  });
  fireEvent.click(await screen.findByRole("option", { name: "0" }));
  expect(change).toHaveBeenCalledWith({ seed: 0 });
});

it("时长用秒编辑而保留毫秒协议和模型边界", () => {
  const change = mockFn();
  render(
    <GenerationParameters
      fields={[
        {
          field: "duration_ms",
          label: "视频时长（毫秒）",
          type: "integer",
          component: "input",
          min: 4000,
          max: 30000,
          step: 1000,
        },
      ]}
      params={{ duration_ms: 5000 }}
      maxOutputs={1}
      disabled={false}
      compact
      onChange={change}
    />,
  );
  const input = screen.getByRole("spinbutton", { name: "时长（秒）" });
  expect(input).toHaveProperty("value", "5");
  expect(input.getAttribute("min")).toBe("4");
  expect(input.getAttribute("max")).toBe("30");
  expect(
    screen
      .getByRole("slider", { name: "时长（秒）" })
      .getAttribute("aria-valuenow"),
  ).toBe("5");
  fireEvent.change(input, { target: { value: "8" } });
  expect(change).toHaveBeenLastCalledWith({ duration_ms: 8000 });
  fireEvent.change(input, { target: { value: "" } });
  expect(change).toHaveBeenLastCalledWith({ duration_ms: null });
});

it("朗读音色使用模型默认值但不向创作者暴露内部ID输入框", () => {
  render(
    <GenerationParameters
      fields={[
        {
          field: "speaker",
          label: "音色",
          type: "string",
          component: "input",
          default: "provider_voice_key",
        },
      ]}
      params={{ speaker: "provider_voice_key" }}
      maxOutputs={1}
      disabled={false}
      compact
      onChange={() => {}}
    />,
  );
  expect(screen.getByRole("combobox", { name: "音色" }).textContent).toBe(
    "默认音色",
  );
  expect(screen.queryByRole("textbox", { name: "音色" })).toBeNull();
  expect(screen.queryByText("provider_voice_key")).toBeNull();
});

it("毫秒枚举按秒展示但提交原毫秒值", async () => {
  const change = mockFn();
  render(
    <GenerationParameters
      fields={[
        {
          field: "duration_ms",
          label: "时长",
          type: "integer",
          component: "select",
          enum: [5000, 10000],
        },
      ]}
      params={{ duration_ms: 5000 }}
      maxOutputs={1}
      disabled={false}
      compact
      onChange={change}
    />,
  );
  expect(screen.getByRole("combobox", { name: "时长（秒）" }).textContent).toBe(
    "5",
  );
  fireEvent.keyDown(screen.getByRole("combobox", { name: "时长（秒）" }), {
    key: "ArrowDown",
  });
  fireEvent.click(await screen.findByRole("option", { name: "10" }));
  expect(change).toHaveBeenCalledWith({ duration_ms: 10000 });
});
