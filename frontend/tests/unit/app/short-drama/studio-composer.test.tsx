import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { StudioComposer } from "@/app/short-drama/studio-composer";

import { afterEach, expect, it } from "@jest/globals";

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
  });
});

it.each([
  ["create", "开始创作"],
  ["upload", "开始导入"],
  ["redraw", "开始转绘"],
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
  const editor = await screen.findByRole("textbox", { name: "剧本文本" });
  paste(editor, " \n ");
  expect(
    screen.getByRole("button", { name: "开始导入" }).hasAttribute("disabled"),
  ).toBe(true);
  cleanup();
  render(<StudioComposer mode="upload" disabled={false} onStart={onStart} />);
  const importEditor = await screen.findByRole("textbox", { name: "剧本文本" });
  paste(importEditor, "第1集：雨夜\n\n△ 门外传来脚步声。");
  fireEvent.click(screen.getByRole("button", { name: "开始导入" }));
  expect(onStart).toHaveBeenCalledWith({
    kind: "upload",
    text: "第1集：雨夜\n\n△ 门外传来脚步声。",
    file: undefined,
  });
});

it("转绘拒绝错误格式，移除已选视频后重新禁止开始", () => {
  const onStart = mockFn();
  const view = render(
    <StudioComposer mode="redraw" disabled={false} onStart={onStart} />,
  );
  const picker = view.container.querySelector('input[type="file"]')!;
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
  expect(start.hasAttribute("disabled")).toBe(false);
  fireEvent.click(screen.getByRole("button", { name: "移除文件" }));
  expect(start.hasAttribute("disabled")).toBe(true);
  expect(onStart).not.toHaveBeenCalled();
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
  fireEvent.keyDown(document.activeElement!, { key: "Escape" });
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
    prompt: "隔壁电影散场了",
    chooseSkill: true,
  });
});

it("切换集数预设同时更新摘要、数字输入和结构化建项设置", async () => {
  const start = mockFn();
  render(<StudioComposer mode="create" disabled={false} onStart={start} />);
  paste(await screen.findByRole("textbox", { name: "剧本创作要求" }), "灯塔");
  fireEvent.click(screen.getByRole("button", { name: "生成设置" }));
  fireEvent.click(screen.getByRole("button", { name: "10 集" }));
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
  paste(await screen.findByRole("textbox", { name: "剧本文本" }), "第1集 归航");
  fireEvent.click(screen.getByRole("button", { name: "开始导入" }));
  expect(onStart).not.toHaveBeenCalled();
  fireEvent.click(await screen.findByRole("button", { name: "继续生成" }));
  expect(onStart).toHaveBeenCalledTimes(1);
  expect(onStart).toHaveBeenCalledWith(
    expect.objectContaining({ kind: "upload", text: "第1集 归航" }),
  );
});
