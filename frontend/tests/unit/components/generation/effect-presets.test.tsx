import { afterEach, expect, it } from "@jest/globals";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { Editor } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import { EffectPresets } from "@/components/generation/effect-presets";

afterEach(cleanup);
it("直接加载本地构图示意，切换配色后保留相机选择，确认前不写入正文", async () => {
  const editor = new Editor({
    extensions: [StarterKit],
    content: "<p>山间</p>",
  });
  try {
    render(<EffectPresets editor={editor} disabled={false} />);
    fireEvent.click(screen.getByRole("button", { name: "效果预设" }));
    expect(
      (await screen.findByAltText("构图示意")).getAttribute("src"),
    ).toMatch(/^\/design\//);
    const camera = () =>
      within(screen.getByRole("radiogroup", { name: "相机" }));
    expect(
      camera()
        .getByRole("radio", { name: "自动" })
        .getAttribute("aria-checked"),
    ).toBe("true");
    fireEvent.click(camera().getByRole("radio", { name: "电影胶片" }));
    fireEvent.mouseDown(screen.getByRole("tab", { name: "配色" }), {
      button: 0,
    });
    fireEvent.click(screen.getByRole("radio", { name: "青橙色调" }));
    fireEvent.mouseDown(screen.getByRole("tab", { name: "相机" }), {
      button: 0,
    });
    expect(
      camera()
        .getByRole("radio", { name: "电影胶片" })
        .getAttribute("aria-checked"),
    ).toBe("true");
    expect(editor.getText()).toBe("山间");
    fireEvent.click(screen.getByRole("button", { name: "确认" }));
    expect(editor.getText()).toContain("效果预设：电影胶片、青橙色调");
  } finally {
    editor.destroy();
  }
});
