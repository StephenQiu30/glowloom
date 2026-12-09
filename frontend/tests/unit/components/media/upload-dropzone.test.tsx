import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { UploadDropzone } from "@/components/media/upload-dropzone";

import { afterEach, beforeEach, expect, it, jest } from "@jest/globals";

import { mockFn } from "../../../test-mocks";

const file = new File(["fixture"], "参考.png", { type: "image/png" });
beforeEach(() => {
  jest
    .spyOn(URL, "createObjectURL")
    .mockImplementation((image) => `blob:local/${(image as File).name}`);
  jest.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
});
afterEach(() => {
  cleanup();
  jest.restoreAllMocks();
});
function setup(disabled = false) {
  const onChoose = mockFn(),
    onBrowse = mockFn(),
    onError = mockFn();
  render(
    <UploadDropzone
      file={file}
      disabled={disabled}
      onChoose={onChoose}
      onBrowse={onBrowse}
      onError={onError}
    />,
  );
  return {
    zone: screen.getByRole("group", { name: "文件上传区域" }),
    onChoose,
    onBrowse,
    onError,
  };
}
it("整块上传按钮打开文件选择，嵌套拖入移出保持反馈，放下只选中文件", () => {
  const { zone, onBrowse, onChoose } = setup();
  fireEvent.click(screen.getByRole("button", { name: "更换上传文件" }));
  expect(onBrowse).toHaveBeenCalledTimes(1);
  const dataTransfer = { types: ["Files"], files: [file] };
  fireEvent.dragEnter(zone, { dataTransfer });
  fireEvent.dragEnter(screen.getByText("松开即可添加"), { dataTransfer });
  fireEvent.dragLeave(screen.getByText("松开即可添加"));
  expect(screen.getByText("松开即可添加")).toBeTruthy();
  fireEvent.drop(zone, { dataTransfer });
  expect(onChoose).toHaveBeenCalledWith(file);
  expect(screen.queryByText("松开即可添加")).toBeNull();
});
it("移出上传区恢复原状态，不将文本拖拽当作文件", () => {
  const { zone } = setup();
  fireEvent.dragEnter(zone, { dataTransfer: { types: ["text/plain"] } });
  expect(screen.queryByText("松开即可添加")).toBeNull();
  fireEvent.dragEnter(zone, { dataTransfer: { types: ["Files"] } });
  fireEvent.dragLeave(zone);
  expect(screen.queryByText("松开即可添加")).toBeNull();
});
it("多文件拒绝，不修改调用方当前文件", () => {
  const { zone, onError, onChoose } = setup();
  fireEvent.drop(zone, { dataTransfer: { files: [file, file] } });
  expect(onError).toHaveBeenCalledWith("请每次上传一个文件。");
  expect(onChoose).not.toHaveBeenCalled();
  expect(screen.getByText("参考.png")).toBeTruthy();
});
it("上传中或结果待确认时拒绝拖入、替换和错误覆写", () => {
  const { zone, onError, onChoose, onBrowse } = setup(true);
  fireEvent.click(screen.getByRole("button", { name: "更换上传文件" }));
  fireEvent.dragEnter(zone, { dataTransfer: { types: ["Files"] } });
  fireEvent.drop(zone, { dataTransfer: { files: [file, file] } });
  expect(onChoose).not.toHaveBeenCalled();
  expect(onError).not.toHaveBeenCalled();
  expect(onBrowse).not.toHaveBeenCalled();
  expect(screen.getByText("文件已保留")).toBeTruthy();
});

it("图片选中后预览本地文件，替换和卸载时释放预览地址", () => {
  const props = { onChoose: mockFn(), onBrowse: mockFn(), onError: mockFn() };
  const view = render(<UploadDropzone file={file} {...props} />);
  expect(
    screen
      .getByRole("img", { name: "待上传图片：参考.png" })
      .getAttribute("src"),
  ).toBe("blob:local/参考.png");
  const next = new File(["fixture"], "竖图.jpg", { type: "image/jpeg" });
  view.rerender(<UploadDropzone file={next} {...props} />);
  expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:local/参考.png");
  const preview = screen.getByRole("img", { name: "待上传图片：竖图.jpg" });
  expect(preview.getAttribute("src")).toBe("blob:local/竖图.jpg");
  fireEvent.error(preview);
  expect(screen.getByText("无法预览此图片")).toBeTruthy();
  expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:local/竖图.jpg");
});
