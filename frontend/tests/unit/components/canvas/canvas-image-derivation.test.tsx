import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, jest } from "@jest/globals";
import type { CanvasNodeData } from "@/components/canvas-editor/types/canvas.ts";
import type { BeginCanvasImageDerivation } from "@/components/canvas-editor/types/canvas-document-integration.ts";
import { mockFn } from "../../../test-mocks";
import { render } from "../../../feedback";
import { TooltipProvider } from "@/components/ui/tooltip";

const decode = mockFn(async () => new Image(80, 40));
const derive = mockFn(() => [{ id: "derived" }]);
jest.doMock("@/components/canvas-editor/lib/canvas-image-data.ts", () => ({
  ...jest.requireActual<
    typeof import("@/components/canvas-editor/lib/canvas-image-data.ts")
  >("@/components/canvas-editor/lib/canvas-image-data.ts"),
  decodeCanvasImage: decode,
}));
jest.doMock(
  "@/components/canvas-editor/lib/canvas-image-derivation.ts",
  () => ({
    deriveCanvasImages: derive,
  }),
);
const { CanvasImageDerivation } =
  require("@/components/canvas-editor/nodes/canvas-image-derivation") as typeof import("@/components/canvas-editor/nodes/canvas-image-derivation");

function image(version: string): CanvasNodeData {
  return {
    id: "source",
    type: "image",
    title: "来源",
    position: { x: 0, y: 0 },
    width: 80,
    height: 40,
    documentData: {
      fileReferences: [
        { purpose: "CONTENT", referenceKey: "main", fileId: "media", version },
      ],
    },
  } as CanvasNodeData;
}

function setup() {
  const bytes = new Blob(["pixels"]);
  jest.spyOn(URL, "createObjectURL").mockReturnValue("blob:authorized");
  const revoke = jest
    .spyOn(URL, "revokeObjectURL")
    .mockImplementation(() => {});
  const confirmSave = mockFn(async () => {});
  const submit = mockFn(async () => confirmSave);
  const readSource = mockFn();
  const begin: BeginCanvasImageDerivation = (_source, signal) => ({
    signal,
    readSource: () => {
      readSource(signal);
      return { signal, bytes: Promise.resolve(bytes) };
    },
    submit,
  });
  const props = {
    kind: "crop" as const,
    begin,
    onApplyLocal: mockFn(),
    onApplied: mockFn(),
    onClose: mockFn(),
  };
  const view = render(
    <TooltipProvider>
      <CanvasImageDerivation {...props} source={image("7")} />
    </TooltipProvider>,
  );
  const rerender = (version: string) =>
    view.rerender(
      <TooltipProvider>
        <CanvasImageDerivation {...props} source={image(version)} />
      </TooltipProvider>,
    );
  return { rerender, props, revoke, readSource, confirmSave, submit };
}

afterEach(() => {
  cleanup();
  jest.restoreAllMocks();
  jest.clearAllMocks();
});

it("特定版本退役后回到同一引用仍需重新打开，并释放原预览", async () => {
  const f = setup();
  await screen.findByRole("button", { name: "确认裁剪" });
  expect(decode.mock.calls[0][0]).toBe("blob:authorized");
  const signal = f.readSource.mock.calls[0][0];
  f.rerender("8");
  f.rerender("7");
  expect((await screen.findByRole("alert")).textContent).toContain("已变化");
  expect(f.readSource).toHaveBeenCalledTimes(1);
  expect(signal.aborted).toBe(true);
  expect(f.revoke).toHaveBeenCalledWith("blob:authorized");
  expect(screen.queryByRole("button", { name: "确认裁剪" })).toBeNull();
});

it("来源变化后继续确认已入队的原批，复用原解码和结果", async () => {
  const f = setup();
  f.confirmSave.mockRejectedValueOnce(new Error("保存待确认"));
  fireEvent.click(await screen.findByRole("button", { name: "确认裁剪" }));
  await screen.findByRole("button", { name: "重试确认保存" });
  f.rerender("8");
  fireEvent.click(screen.getByRole("button", { name: "重试确认保存" }));
  await waitFor(() => expect(f.props.onApplied).toHaveBeenCalledTimes(1));
  expect(f.confirmSave).toHaveBeenCalledTimes(2);
  expect(f.submit).toHaveBeenCalledTimes(1);
  expect(derive).toHaveBeenCalledTimes(1);
});

it("用方向键移动裁剪区域后仍提交原有的比例坐标", async () => {
  const getBounds = HTMLElement.prototype.getBoundingClientRect;
  jest
    .spyOn(HTMLElement.prototype, "getBoundingClientRect")
    .mockImplementation(function (this: HTMLElement) {
      return this.classList.contains("ReactCrop__child-wrapper")
        ? new DOMRect(0, 0, 200, 100)
        : getBounds.call(this);
    });
  setup();
  fireEvent.keyDown(await screen.findByLabelText(/裁剪区域/), {
    key: "ArrowRight",
  });
  fireEvent.click(screen.getByRole("button", { name: "确认裁剪" }));
  await waitFor(() => expect(derive).toHaveBeenCalled());
  expect(derive).toHaveBeenCalledWith(expect.anything(), expect.anything(), {
    kind: "crop",
    params: { x: 0.125, y: 0.12, width: 0.76, height: 0.76 },
  });
});
