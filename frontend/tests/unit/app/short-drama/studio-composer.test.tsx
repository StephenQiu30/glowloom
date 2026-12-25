import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { StudioComposer } from "@/app/short-drama/studio-composer";

import { afterEach, expect, it, jest } from "@jest/globals";

import { mockFn } from "../../../test-mocks";

afterEach(cleanup);

function paste(editor: HTMLElement, text: string) {
  fireEvent.paste(editor, {
    clipboardData: {
      files: [],
      getData: (kind: string) => (kind === "text/plain" ? text : ""),
    },
  });
}

it("500字计价单位不成为创作输入上限，添加推荐后保留已有长文本", async () => {
  const onStart = mockFn();
  render(<StudioComposer mode="create" disabled={false} onStart={onStart} />);
  const text = "甲".repeat(501);
  const editor = await screen.findByRole("textbox", { name: "剧本创作要求" });
  expect(editor.getAttribute("contenteditable")).toBe("true");
  paste(editor, text);
  fireEvent.click(screen.getByRole("button", { name: "剧本医生" }));
  await waitFor(() => expect(document.activeElement).toBe(editor));
  expect(editor.textContent).toContain(text);
  expect(editor.textContent).toContain("人物动机");
  fireEvent.click(screen.getByRole("button", { name: "开始创作" }));
  expect(onStart).toHaveBeenCalledWith({
    kind: "create",
    prompt: expect.stringContaining(text),
    settings: { market: "中国大陆", episodes: 10 },
  });
});

it.each([
  ["create", "开始创作"],
  ["upload", "开始创作"],
  ["redraw", "创建翻译项目"],
] as const)("%s没有必要输入时不启动项目创建或生成", (mode, label) => {
  const onStart = mockFn();
  render(<StudioComposer mode={mode} disabled={false} onStart={onStart} />);
  const start = screen.getByRole("button", { name: label });
  expect(start.hasAttribute("disabled")).toBe(true);
  fireEvent.click(start);
  expect(onStart).not.toHaveBeenCalled();
});

it("剧本文本忽略纯空白，提交时保留纯文本分行", async () => {
  const onStart = mockFn();
  render(<StudioComposer mode="upload" disabled={false} onStart={onStart} />);
  fireEvent.click(screen.getByRole("button", { name: "粘贴文本" }));
  const editor = screen.getByRole("textbox", { name: "剧本文本" });
  fireEvent.change(editor, { target: { value: "  " } });
  expect(
    screen.getByRole("button", { name: "确认" }).hasAttribute("disabled"),
  ).toBe(true);
  fireEvent.change(editor, {
    target: { value: "第1集：雨夜\n\n△ 门外传来脚步声。" },
  });
  fireEvent.click(screen.getByRole("button", { name: "确认" }));
  fireEvent.click(screen.getByRole("button", { name: "已粘贴文本" }));
  fireEvent.change(screen.getByRole("textbox", { name: "剧本文本" }), {
    target: { value: "放弃修改" },
  });
  fireEvent.click(screen.getByRole("button", { name: "取消" }));
  fireEvent.click(screen.getByRole("button", { name: "开始创作" }));
  expect(onStart).toHaveBeenCalledWith({
    kind: "upload",
    text: "第1集：雨夜\n\n△ 门外传来脚步声。",
    file: undefined,
  });
});

function videoMetadata(duration: number) {
  const element = screen.getByLabelText("预览源视频");
  Object.defineProperty(element, "duration", {
    configurable: true,
    value: duration,
  });
  fireEvent.loadedMetadata(element);
}
function mockPreview() {
  const create = Object.getOwnPropertyDescriptor(URL, "createObjectURL");
  const revoke = Object.getOwnPropertyDescriptor(URL, "revokeObjectURL");
  Object.defineProperty(URL, "createObjectURL", {
    configurable: true,
    value: jest.fn(() => "blob:preview"),
  });
  Object.defineProperty(URL, "revokeObjectURL", {
    configurable: true,
    value: jest.fn(),
  });
  return () => {
    cleanup();
    if (create) Object.defineProperty(URL, "createObjectURL", create);
    else Reflect.deleteProperty(URL, "createObjectURL");
    if (revoke) Object.defineProperty(URL, "revokeObjectURL", revoke);
    else Reflect.deleteProperty(URL, "revokeObjectURL");
  };
}
it("转绘拒绝错误格式，移除已选视频后重新禁止开始", () => {
  const onStart = mockFn();
  const view = render(
    <StudioComposer mode="redraw" disabled={false} onStart={onStart} />,
  );
  const restore = mockPreview();
  const picker = view.container.querySelector('input[type="file"]')!;
  fireEvent.click(screen.getByRole("radio", { name: "转绘" }));
  const start = screen.getByRole("button", { name: "开始转绘" });
  fireEvent.change(picker, {
    target: { files: [new File(["bad"], "notes.txt")] },
  });
  expect(screen.getByRole("alert").textContent).toContain("MP4 或 MOV");
  expect(start.hasAttribute("disabled")).toBe(true);
  fireEvent.change(picker, {
    target: {
      files: [new File(["video"], "source.mp4", { type: "video/mp4" })],
    },
  });
  videoMetadata(61);
  expect(start.hasAttribute("disabled")).toBe(true);
  videoMetadata(6);
  expect(start.hasAttribute("disabled")).toBe(false);
  fireEvent.click(screen.getByRole("button", { name: "移除文件" }));
  expect(start.hasAttribute("disabled")).toBe(true);
  expect(onStart).not.toHaveBeenCalled();
  restore();
});

it("电商简报连同开场钩子和目标市场交给同一短剧项目", async () => {
  const start = mockFn();
  render(<StudioComposer mode="commerce" disabled={false} onStart={start} />);
  const editor = await screen.findByRole("textbox", {
    name: "电商短剧创作要求",
  });
  paste(editor, "帮我介绍这款耳机");
  fireEvent.click(screen.getByRole("button", { name: "开场钩子" }));
  fireEvent.change(screen.getByRole("textbox", { name: "开场钩子" }), {
    target: { value: "末班车来了" },
  });
  fireEvent.click(screen.getByRole("button", { name: "使用" }));
  fireEvent.click(screen.getByRole("button", { name: "生成设置" }));
  fireEvent.keyDown(screen.getByRole("combobox", { name: "目标市场" }), {
    key: "Enter",
  });
  fireEvent.click(await screen.findByRole("option", { name: "海外" }));
  fireEvent.keyDown(document.activeElement!, { key: "Escape" });
  fireEvent.click(screen.getByRole("button", { name: "开始电商短剧" }));
  expect(start).toHaveBeenCalledWith({
    kind: "create",
    settings: { commerce: true, market: "海外", slots: {} },
    prompt:
      "请创作电商短剧。\n帮我介绍这款耳机\n开场钩子：末班车来了\n目标市场：海外",
  });
});

it("进入项目选择技能时保留当前草稿", async () => {
  const start = mockFn();
  render(<StudioComposer mode="create" disabled={false} onStart={start} />);
  paste(
    await screen.findByRole("textbox", { name: "剧本创作要求" }),
    "隔壁电影散场了",
  );
  fireEvent.click(screen.getByRole("button", { name: "技能" }));
  fireEvent.click(screen.getByRole("button", { name: "创建项目并选择技能" }));
  expect(start).toHaveBeenCalledWith({
    kind: "create",
    prompt: "隔壁电影散场了\n计划集数：10\n目标市场：中国大陆",
    settings: { market: "中国大陆", episodes: 10 },
    chooseSkill: true,
  });
});

it("切换集数预设同时更新摘要、数字输入和结构化建项设置", async () => {
  const start = mockFn();
  render(<StudioComposer mode="create" disabled={false} onStart={start} />);
  paste(await screen.findByRole("textbox", { name: "剧本创作要求" }), "灯塔");
  fireEvent.click(screen.getByRole("button", { name: "生成设置" }));
  fireEvent.click(screen.getByRole("radio", { name: "10 集" }));
  expect(
    (screen.getByRole("spinbutton", { name: "计划集数" }) as HTMLInputElement)
      .value,
  ).toBe("10");
  fireEvent.keyDown(document.activeElement!, { key: "Escape" });
  await waitFor(() =>
    expect(
      screen.getByRole("button", { name: "生成设置" }).textContent,
    ).toContain("10 集"),
  );
  fireEvent.click(screen.getByRole("button", { name: "开始创作" }));
  expect(start).toHaveBeenCalledWith(
    expect.objectContaining({
      settings: expect.objectContaining({ episodes: 10 }),
      prompt: expect.stringContaining("计划集数：10"),
    }),
  );
});

it("已登录用户导入无风格剧本时先确认，再原样交付一次", async () => {
  const onStart = mockFn();
  render(
    <StudioComposer
      mode="upload"
      owner={{ actorId: "actor", scopeId: "scope" }}
      disabled={false}
      onStart={onStart}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "粘贴文本" }));
  fireEvent.change(screen.getByRole("textbox", { name: "剧本文本" }), {
    target: { value: "第1集 归航" },
  });
  fireEvent.click(screen.getByRole("button", { name: "确认" }));
  fireEvent.click(screen.getByRole("button", { name: "开始创作" }));
  expect(onStart).not.toHaveBeenCalled();
  fireEvent.click(await screen.findByRole("button", { name: "继续创建" }));
  expect(onStart).toHaveBeenCalledTimes(1);
  expect(onStart).toHaveBeenCalledWith(
    expect.objectContaining({ kind: "upload", text: "第1集 归航" }),
  );
});

it("跨分类搜索并取消题材，保留正文并只提交剩余标签", async () => {
  const start = mockFn();
  render(<StudioComposer mode="create" disabled={false} onStart={start} />);
  paste(await screen.findByRole("textbox", { name: "剧本创作要求" }), "灯塔");
  fireEvent.click(screen.getByRole("button", { name: "题材" }));
  fireEvent.click(screen.getByRole("button", { name: "时间循环" }));
  fireEvent.change(screen.getByRole("searchbox"), {
    target: { value: "侦探" },
  });
  fireEvent.click(screen.getByRole("button", { name: "侦探" }));
  fireEvent.keyDown(document.activeElement!, { key: "Escape" });
  fireEvent.click(
    await screen.findByRole("button", { name: "移除题材时间循环" }),
  );
  fireEvent.click(screen.getByRole("button", { name: "开始创作" }));
  expect(start).toHaveBeenCalledWith(
    expect.objectContaining({
      prompt: expect.stringContaining("灯塔\n题材或主题：侦探"),
    }),
  );
});

it("翻译与转绘共用源文件，切换原片语言避开同语种并隔离转绘参数", () => {
  const start = mockFn();
  const view = render(
    <StudioComposer mode="redraw" disabled={false} onStart={start} />,
  );
  const restore = mockPreview();
  const file = new File(["movie"], "clip.mov");
  fireEvent.change(view.container.querySelector('input[type="file"]')!, {
    target: { files: [file] },
  });
  videoMetadata(6);
  fireEvent.click(screen.getByRole("radio", { name: "英语" }));
  fireEvent.click(screen.getByRole("radio", { name: "转绘" }));
  fireEvent.click(screen.getByRole("radio", { name: "翻译" }));
  fireEvent.click(screen.getByRole("button", { name: "创建翻译项目" }));
  expect(start).toHaveBeenCalledWith({
    kind: "redraw",
    file,
    market: "",
    style: "",
    translation: { source: "en", target: "zh" },
  });
  restore();
});
it("创意和Hook可独立撤销且不会覆盖电商正文", async () => {
  const start = mockFn();
  render(<StudioComposer mode="commerce" disabled={false} onStart={start} />);
  paste(
    await screen.findByRole("textbox", { name: "电商短剧创作要求" }),
    "茶具",
  );
  for (const name of [
    "创意",
    "反差开场",
    "开场钩子",
    "避坑提示",
    "清空创意",
    "开始电商短剧",
  ])
    fireEvent.click(screen.getByRole("button", { name }));
  expect(start).toHaveBeenCalledWith(
    expect.objectContaining({
      prompt:
        "请创作电商短剧。\n茶具\n开场钩子：从用户常遇到的误区开场，用实际操作解释原因。",
    }),
  );
});

it("从偏好入口创建项目时保留正文并请求打开项目模型面板", async () => {
  const start = mockFn();
  render(<StudioComposer mode="commerce" disabled={false} onStart={start} />);
  paste(
    await screen.findByRole("textbox", { name: "电商短剧创作要求" }),
    "雨天旅行",
  );
  fireEvent.click(screen.getByRole("button", { name: "生成设置" }));
  fireEvent.click(
    screen.getByRole("button", { name: "创建项目并设置模型与偏好" }),
  );
  expect(start).toHaveBeenCalledWith(
    expect.objectContaining({
      openPreferences: true,
      prompt: expect.stringContaining("雨天旅行"),
    }),
  );
});

it("上传和拖放共用校验，移除后可重新选择并提交原文件", () => {
  const onStart = mockFn();
  render(<StudioComposer mode="upload" disabled={false} onStart={onStart} />);
  const upload = screen.getByRole("button", { name: "上传剧本" });
  const start = screen.getByRole("button", { name: "开始创作" });
  const file = new File(["第一集"], "雨夜.txt");
  fireEvent.drop(upload, { dataTransfer: { files: [file, file] } });
  expect(screen.getByRole("alert").textContent).toContain("一个剧本");
  fireEvent.drop(upload, {
    dataTransfer: { files: [new File(["x"], "视频.mov")] },
  });
  expect(screen.getByRole("alert").textContent).toContain("20 MB");
  expect(start.hasAttribute("disabled")).toBe(true);
  fireEvent.drop(upload, { dataTransfer: { files: [file] } });
  expect(screen.getByText("9 Bytes")).toBeTruthy();
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.queryByRole("button", { name: "粘贴文本" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "移除 · 参考内容" }));
  expect(start.hasAttribute("disabled")).toBe(true);
  fireEvent.change(screen.getByLabelText("选择剧本文件"), {
    target: { files: [file] },
  });
  fireEvent.click(start);
  expect(onStart).toHaveBeenCalledWith({ kind: "upload", file, text: "" });
});

it("出海市场、滑杆与自定义集数同步，空集数阻止建项", async () => {
  const start = mockFn();
  render(<StudioComposer mode="create" disabled={false} onStart={start} />);
  paste(await screen.findByRole("textbox", { name: "剧本创作要求" }), "渡口");
  fireEvent.click(screen.getByRole("button", { name: "生成设置" }));
  fireEvent.click(screen.getByRole("radio", { name: "出海剧本" }));
  const input = screen.getByRole("spinbutton", {
    name: "计划集数",
  }) as HTMLInputElement;
  expect(input.value).toBe("10");
  fireEvent.keyDown(screen.getByRole("slider", { name: "生成集数" }), {
    key: "ArrowRight",
  });
  expect(input.value).toBe("30");
  fireEvent.change(input, { target: { value: "" } });
  expect(
    screen
      .getByRole("button", { name: "创建项目并设置模型与偏好" })
      .hasAttribute("disabled"),
  ).toBe(true);
  fireEvent.change(input, { target: { value: "12" } });
  fireEvent.keyDown(input, { key: "Escape" });
  await waitFor(() =>
    expect(
      screen.getByRole("button", { name: "生成设置" }).textContent,
    ).toContain("面向海外市场 · 12 集"),
  );
  fireEvent.click(screen.getByRole("button", { name: "开始创作" }));
  expect(start).toHaveBeenCalledWith(
    expect.objectContaining({
      settings: expect.objectContaining({ market: "海外", episodes: 12 }),
    }),
  );
});
