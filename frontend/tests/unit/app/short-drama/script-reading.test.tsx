import { afterEach, expect, it } from "@jest/globals";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { ScriptReading, ScriptPreview } from "@/app/short-drama/script-reading";
afterEach(cleanup);
const text =
  "# 归航\n\n*修订版*\n\n- 记录\n\n## 第一集\n\n### 外景 码头\n\n**小文**\n\n等一下！";
it("按原稿呈现标题、列表、斜体和角色强调，不执行内嵌标签", () => {
  const { container } = render(
    <ScriptReading
      text={text + '\n\n<img src="https://example.invalid/t.png">'}
    />,
  );
  for (const [i, name] of ["归航", "第一集", "外景 码头"].entries())
    expect(screen.getByRole("heading", { level: i + 1, name })).toBeTruthy();
  expect(screen.getByRole("listitem")).toBeTruthy();
  expect(container.querySelector("em")?.textContent).toBe("修订版");
  expect(container.querySelector("strong")?.textContent).toBe("小文");
  expect(container.querySelector("img")).toBeNull();
});
it("仅点击预览后读取本地文件，关闭后仍可再次打开", async () => {
  const file = new File([text], "归航.md");
  let reads = 0;
  Object.defineProperty(file, "text", {
    value: async () => {
      reads++;
      return text;
    },
  });
  render(<ScriptPreview source={file} />);
  expect(reads).toBe(0);
  fireEvent.click(screen.getByRole("button", { name: /归航.md/ }));
  await screen.findByRole("heading", { level: 2, name: "第一集" });
  expect(reads).toBe(1);
  fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.getByRole("button", { name: /归航.md/ })).toBeTruthy();
});
