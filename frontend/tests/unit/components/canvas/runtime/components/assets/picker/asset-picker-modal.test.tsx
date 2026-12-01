import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AssetPickerModal } from "@/components/canvas/runtime/components/assets/picker/asset-picker-modal";
const harness = vi.hoisted(() => ({
  scope: 1,
  session: 1,
  payload: vi.fn(),
  props: {} as {
    onAdd: (
      assets: API.AssetSummary[],
      urls: ReadonlyMap<string, string>,
    ) => void;
    onUnifiedSubject?: (
      subject: import("@/components/subjects/unified-contracts").UnifiedSubject,
    ) => Promise<void>;
    selectionLimit?: number;
    confirmLabel?: string;
  },
}));
vi.mock("@/lib/request", () => ({
  getScopeGeneration: () => harness.scope,
  getSessionGeneration: () => harness.session,
}));
vi.mock("@/components/media/project-asset-dialog", () => ({
  ProjectAssetDialog: (props: typeof harness.props) => {
    harness.props = props;
    return <div>项目素材选择</div>;
  },
}));
vi.mock(
  "@/components/canvas/runtime/components/assets/picker/library-picker-content",
  () => ({
    canvasAssetPayload: harness.payload,
    LibraryPickerContent: () => null,
  }),
);
beforeEach(() => {
  harness.payload.mockReset();
  harness.scope = 1;
  harness.session = 1;
});
afterEach(cleanup);
const assets = [{ id: "one" }, { id: "two" }] as API.AssetSummary[];
const urls = new Map([
  ["one", "https://example.invalid/one"],
  ["two", "https://example.invalid/two"],
]);
it("复用弹窗核验的签名，全部转换成功后再插入", () => {
  const insert = vi.fn();
  const close = vi.fn();
  render(
    <AssetPickerModal
      open
      projectId="project"
      onInsert={insert}
      onClose={close}
    />,
  );
  harness.payload
    .mockReturnValueOnce({ kind: "image", title: "one" })
    .mockImplementationOnce(() => {
      throw new Error("预览失效");
    });
  expect(() => harness.props.onAdd(assets, urls)).toThrow("预览失效");
  expect(insert).not.toHaveBeenCalled();
  expect(close).not.toHaveBeenCalled();
  harness.payload
    .mockReturnValueOnce({ kind: "image", title: "one" })
    .mockReturnValueOnce({ kind: "video", title: "two" });
  act(() => harness.props.onAdd(assets, urls));
  expect(harness.payload).toHaveBeenLastCalledWith(assets[1], urls.get("two"));
  expect(insert.mock.calls.map(([item]) => item.title)).toEqual(["one", "two"]);
  expect(close).toHaveBeenCalledTimes(1);
});
it("关闭选择器后拒绝迟到的素材确认", () => {
  const insert = vi.fn();
  const props = { projectId: "project", onInsert: insert, onClose: vi.fn() };
  const view = render(<AssetPickerModal open {...props} />);
  const confirm = harness.props.onAdd;
  view.rerender(<AssetPickerModal open={false} {...props} />);
  expect(() => confirm([assets[0]], urls)).toThrow("画布或创作空间已变化");
  expect(insert).not.toHaveBeenCalled();
});
it("账号范围改变后拒绝迟到素材，替换入口明确限制单选", () => {
  const insert = vi.fn();
  render(
    <AssetPickerModal
      open
      projectId="project"
      kinds={["image"]}
      onInsert={insert}
      onClose={vi.fn()}
    />,
  );
  expect(harness.props.selectionLimit).toBe(1);
  expect(harness.props.confirmLabel).toBe("替换素材");
  const confirm = harness.props.onAdd;
  harness.session++;
  expect(() => confirm([assets[0]], urls)).toThrow("画布或创作空间已变化");
  expect(insert).not.toHaveBeenCalled();
});

it("主体固定版本导入在历史恢复新epoch、空间切换、关闭后均拒绝", async () => {
  const insert = vi.fn();
  let epoch = "old";
  const props = {
    projectId: "project",
    getDocumentEpoch: () => epoch,
    onInsert: insert,
    onClose: vi.fn(),
  };
  const view = render(<AssetPickerModal open {...props} />);
  const subject = {
    id: "subject",
    version_id: "version",
    name: "主演",
  } as import("@/components/subjects/unified-contracts").UnifiedSubject;
  const confirm = harness.props.onUnifiedSubject!;
  epoch = "restored";
  await expect(confirm(subject)).rejects.toThrow("画布或创作空间已变化");
  expect(insert).not.toHaveBeenCalled();
  view.rerender(<AssetPickerModal open={false} {...props} />);
  view.rerender(<AssetPickerModal open {...props} />);
  await act(() => harness.props.onUnifiedSubject!(subject));
  expect(insert).toHaveBeenCalledTimes(1);
  expect(insert).toHaveBeenCalledWith({ kind: "subject", subject });
  harness.scope++;
  await expect(harness.props.onUnifiedSubject!(subject)).rejects.toThrow();
  view.unmount();
  await expect(harness.props.onUnifiedSubject!(subject)).rejects.toThrow();
  expect(insert).toHaveBeenCalledTimes(1);
});
it("媒体核验后发现 epoch 已变化，拒绝写入恢复后的画布", () => {
  let epoch = "one";
  const insert = vi.fn();
  render(
    <AssetPickerModal
      open
      projectId="project"
      getDocumentEpoch={() => epoch}
      onInsert={insert}
      onClose={vi.fn()}
    />,
  );
  const confirm = harness.props.onAdd;
  epoch = "two";
  expect(() => confirm([assets[0]], urls)).toThrow("画布或创作空间已变化");
  expect(insert).not.toHaveBeenCalled();
});

it("切换项目后旧确认闭包不能写入新项目", async () => {
  const insert = vi.fn();
  const view = render(
    <AssetPickerModal
      open
      projectId="old"
      onInsert={insert}
      onClose={vi.fn()}
    />,
  );
  const oldConfirm = harness.props.onUnifiedSubject!;
  view.rerender(
    <AssetPickerModal
      open
      projectId="new"
      onInsert={insert}
      onClose={vi.fn()}
    />,
  );
  await expect(
    oldConfirm({
      id: "subject",
    } as import("@/components/subjects/unified-contracts").UnifiedSubject),
  ).rejects.toThrow();
  expect(insert).not.toHaveBeenCalled();
});
