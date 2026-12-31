import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { ModelPicker } from "@/components/generation/model-picker";

import { afterEach, expect, it } from "@jest/globals";

import { mockFn } from "../../../test-mocks";

afterEach(cleanup);

it.each([
  ["first", "deepseek"],
  ["deepseek/deepseek-v4-1-flash", "openai"],
  ["DeepSeek-V4-Pro", "openai"],
])("模型 %s 使用品牌图标，触发器和选项一致", async (key, adapter) => {
  const model = {
    ...models[0],
    key,
    provider_adapter_key: adapter,
    provider_logo_url:
      adapter === "openai" ? "/brand/providers/openai.svg" : undefined,
    provider_name: "OpenAI · 12345678",
  };
  render(
    <ModelPicker
      models={[model]}
      value="first-version"
      compactRows
      compact
      disabled={false}
      onSelect={mockFn()}
    />,
  );
  const trigger = screen.getByRole("button", { name: "生成模型" });
  expect(trigger.querySelector("img")?.getAttribute("src")).toBe(
    "/brand/providers/deepseek.svg",
  );
  fireEvent.keyDown(trigger, { key: "ArrowDown" });
  const option = await screen.findByRole("option", { name: /图像模型/ });
  expect(option.querySelector("img")?.getAttribute("src")).toBe(
    "/brand/providers/deepseek.svg",
  );
});

const models: API.ModelResponse[] = [
  {
    id: "first",
    key: "first",
    display_name: "图像模型",
    provider_name: "供应商甲",
    status: "active",
    provider_status: "active",
    credential_present: true,
    available: true,
    mode_availability: [
      { mode: "text2image", available: true },
      { mode: "image2image", available: false },
    ],
    current_version: { id: "first-version" },
  },
  {
    id: "second",
    key: "second",
    display_name: "停用模型",
    provider_name: "供应商乙",
    status: "disabled",
    provider_status: "active",
    credential_present: true,
    current_version: { id: "second-version" },
  },
];

it("自动模式只切换选择策略，手动选择沿用原始模型", async () => {
  const onSelect = mockFn();
  const automatic = mockFn();
  const props = { models, value: "first-version", disabled: false, onSelect };
  const { rerender } = render(
    <ModelPicker {...props} autoMode={{ active: true, onSelect: automatic }} />,
  );
  const trigger = screen.getByRole("button", { name: "生成模型" });
  expect(trigger.textContent).toBe("自动模式");
  expect(trigger.querySelector('svg[data-icon="inline-end"]')).toBeTruthy();
  fireEvent.keyDown(trigger, { key: "ArrowDown" });
  const choices = await screen.findAllByRole("option");
  expect(choices[0].textContent).toBe("自动模式");
  expect(choices[0].getAttribute("data-checked")).toBe("true");
  expect(choices).toHaveLength(2);
  fireEvent.click(choices[1]);
  expect(onSelect).toHaveBeenCalledWith(models[0]);
  await waitFor(() => expect(screen.queryByRole("listbox")).toBeNull());
  rerender(
    <ModelPicker
      {...props}
      autoMode={{ active: false, onSelect: automatic }}
    />,
  );
  expect(trigger.textContent).toBe("图像模型");
  fireEvent.keyDown(trigger, { key: "ArrowDown" });
  fireEvent.click(await screen.findByRole("option", { name: "自动模式" }));
  expect(automatic).toHaveBeenCalledTimes(1);
  expect(onSelect).toHaveBeenCalledTimes(1);
});

it("自动模式没有可用模型时不伪造可选项", async () => {
  render(
    <ModelPicker
      models={[]}
      value={null}
      disabled={false}
      autoMode={{ active: true, onSelect: mockFn() }}
      onSelect={mockFn()}
      onOpen={mockFn()}
    />,
  );
  const trigger = screen.getByRole("button", { name: "生成模型" });
  expect(trigger.textContent).toBe("暂无可用模型");
  fireEvent.keyDown(trigger, { key: "ArrowDown" });
  expect((await screen.findByRole("listbox")).textContent).toContain(
    "暂无可用模型",
  );
  expect(screen.queryByRole("option")).toBeNull();
});

it("键盘打开模型列表并选择真实模型", async () => {
  const select = mockFn();
  render(
    <ModelPicker
      models={models}
      value={null}
      disabled={false}
      onSelect={select}
    />,
  );
  const trigger = screen.getByRole("button", { name: "生成模型" });
  fireEvent.keyDown(trigger, { key: "ArrowDown" });
  fireEvent.click(await screen.findByRole("option", { name: /图像模型/ }));
  expect(select).toHaveBeenCalledWith(models[0]);
  await waitFor(() => expect(screen.queryByRole("listbox")).toBeNull());
});

it("供应商由标识展示，菜单和已选模型都隐藏重复后缀", async () => {
  const model = {
    ...models[0],
    display_name: "GPT Image 2.5 Sunburst · OpenAI",
    provider_name: "创作团队接入 · 12345678",
    provider_adapter_key: "openai",
  };
  render(
    <ModelPicker
      models={[model]}
      value="first-version"
      disabled={false}
      onSelect={mockFn()}
    />,
  );
  const trigger = screen.getByRole("button", { name: "生成模型" });
  expect(trigger.textContent).toBe("GPT Image 2.5 Sunburst");
  fireEvent.keyDown(trigger, { key: "ArrowDown" });
  const option = await screen.findByRole("option", {
    name: "GPT Image 2.5 Sunburst",
  });
  expect(option.textContent).toBe("GPT Image 2.5 Sunburst");
  expect(
    Array.from(option.querySelectorAll("span")).some(({ style }) =>
      style.maskImage.includes("/brand/providers/openai.svg"),
    ),
  ).toBe(true);
});

it("打开空目录也能刷新，并显示随后返回的模型和参数", async () => {
  const open = mockFn();
  const props = {
    value: null,
    disabled: false,
    onSelect: mockFn(),
    onOpen: open,
  };
  const { rerender } = render(<ModelPicker {...props} models={[]} />);
  fireEvent.keyDown(screen.getByRole("button", { name: "生成模型" }), {
    key: "ArrowDown",
  });
  expect((await screen.findByRole("listbox")).textContent).toContain(
    "暂无可用模型",
  );
  expect(open).toHaveBeenCalledTimes(1);
  const currentVersion = {
    id: "new-version",
    param_schema: [{ field: "image_size", enum: ["2K"] }],
  } as API.ModelVersion;
  rerender(
    <ModelPicker
      {...props}
      models={[
        {
          ...models[0],
          display_name: "新模型 · 公测",
          current_version: currentVersion,
        },
      ]}
    />,
  );
  const option = await screen.findByRole("option", {
    name: /新模型 · 公测/,
  });
  expect(option.textContent).toBe("新模型 · 公测2K");
  expect(open).toHaveBeenCalledTimes(1);
});

it("仅展示当前模式可用模型，生命周期与Key不能点亮状态", async () => {
  const select = mockFn();
  const { unmount } = render(
    <ModelPicker
      models={models}
      mode="image2image"
      value={null}
      disabled={false}
      onSelect={select}
    />,
  );
  fireEvent.keyDown(screen.getByRole("button", { name: "生成模型" }), {
    key: "ArrowDown",
  });
  await waitFor(() =>
    expect(screen.queryByRole("option", { name: /图像模型/ })).toBeNull(),
  );
  unmount();
  render(
    <ModelPicker
      models={models}
      mode="text2image"
      value={null}
      disabled={false}
      onSelect={select}
    />,
  );
  fireEvent.keyDown(screen.getByRole("button", { name: "生成模型" }), {
    key: "ArrowDown",
  });
  expect(await screen.findByRole("option", { name: /图像模型/ })).toBeTruthy();
  expect(screen.queryByRole("option", { name: /停用模型/ })).toBeNull();
  expect(select).not.toHaveBeenCalled();
});

it("火山方舟模型在列表和选中后使用同一品牌图标和预设名，选择仍返回原对象", async () => {
  const model = {
    ...models[0],
    key: "doubao-seedance-2-0-mini-260615",
    display_name: "Seedance 2.0 Mini",
    provider_adapter_key: "volcengine_ark",
    provider_name: "火山方舟",
    mode_availability: [{ mode: "text2video", available: true }],
  };
  const onSelect = mockFn();
  const props = { models: [model], disabled: false, onSelect };
  const { rerender } = render(<ModelPicker {...props} value={null} />);
  const trigger = screen.getByRole("button", { name: "生成模型" });
  fireEvent.keyDown(trigger, { key: "ArrowDown" });
  const option = await screen.findByRole("option", {
    name: "Seedance 2.0 Mini",
  });
  expect(option.querySelector("img")?.getAttribute("src")).toBe(
    "/brand/providers/volcengine.svg",
  );
  fireEvent.click(option);
  expect(onSelect).toHaveBeenCalledWith(model);
  rerender(<ModelPicker {...props} value="first-version" />);
  expect(trigger.textContent).toBe(model.display_name);
  expect(trigger.querySelector("img")?.getAttribute("src")).toBe(
    "/brand/providers/volcengine.svg",
  );
});

it("搜索对话模型时只在回车后提交匹配的版本，空结果不会误选", async () => {
  const select = mockFn();
  const other = {
    ...models[0],
    key: "writer",
    display_name: "写作模型",
    current_version: { id: "writer-version" },
  };
  render(
    <ModelPicker
      label="对话模型"
      models={[...models, other]}
      disabled={false}
      value="first-version"
      onSelect={select}
    />,
  );
  fireEvent.keyDown(screen.getByRole("button", { name: "对话模型" }), {
    key: "ArrowDown",
  });
  const search = await screen.findByRole("combobox", { name: "搜索对话模型" });
  fireEvent.change(search, { target: { value: "不存在" } });
  await screen.findByText("未找到匹配的模型");
  fireEvent.keyDown(search, { key: "Enter" });
  expect(select).not.toHaveBeenCalled();
  fireEvent.change(search, { target: { value: "写作" } });
  await screen.findByRole("option", { name: "写作模型" });
  fireEvent.keyDown(search, { key: "Enter" });
  expect(select).toHaveBeenCalledTimes(1);
  expect(select).toHaveBeenCalledWith(other);
});
