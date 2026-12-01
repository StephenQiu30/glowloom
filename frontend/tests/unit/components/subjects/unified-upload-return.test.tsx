import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import type { UnifiedSubject } from "@/components/subjects/unified-contracts";

import { afterEach, beforeEach, expect, it, jest } from "@jest/globals";

import { mockFn } from "../../../test-mocks";

const api = (() => ({ upload: mockFn() }))();

jest.doMock("@/api/subjects", () => ({
  uploadSubjectSource: api.upload,
  createSubject: mockFn(),
  getSubject: mockFn(),
  updateSubject: mockFn(),
  listSubjectVoiceOptions: mockFn(),
  createSubjectVoiceJob: mockFn(),
  getSubjectVoiceJob: mockFn(),
  getSubjectVoiceCommand: mockFn(),
}));

jest.doMock("@/components/subjects/unified-media", () => ({
  UnifiedSubjectMedia: ({ label }: { label: string }) => <span>{label}</span>,
}));

const { UnifiedSubjectEditor } =
  require("@/components/subjects/unified-editor") as typeof import("@/components/subjects/unified-editor");

const actorID = "11111111-1111-4111-8111-111111111111",
  scopeID = "22222222-2222-4222-8222-222222222222",
  asset = "33333333-3333-4333-8333-333333333333";
const existing: UnifiedSubject = {
  id: "44444444-4444-4444-8444-444444444444",
  owner_scope_id: scopeID,
  revision: 1,
  version_id: "55555555-5555-4555-8555-555555555555",
  name: "原主体",
  description: "原描述",
  primary: {
    binding_id: "66666666-6666-4666-8666-666666666666",
    asset_id: asset,
    asset_revision: 1,
    kind: "image",
    mime_type: "image/png",
    file_name: "原图.png",
  },
  references: [],
  favorite: false,
  created_at: "2026-10-28T00:00:00Z",
  updated_at: "2026-10-28T00:00:00Z",
};
beforeEach(() => {
  api.upload.mockReset();
});
afterEach(() => {
  cleanup();
  jest.restoreAllMocks();
});
async function uploadUnknown(initial?: UnifiedSubject) {
  api.upload.mockRejectedValueOnce(new Error("network"));
  render(
    <UnifiedSubjectEditor
      actorID={actorID}
      scopeID={scopeID}
      initial={initial}
      onClose={mockFn()}
      onSaved={mockFn()}
    />,
  );
  fireEvent.change(screen.getByLabelText("名称"), {
    target: { value: "保留的名字" },
  });
  const file = new File(["png"], "参考.png", { type: "image/png" });
  fireEvent.drop(document.querySelector(".unified-subject-main")!, {
    dataTransfer: { files: [file] },
  });
  await screen.findByRole("heading", { name: "上传参考" });
  fireEvent.click(screen.getByRole("checkbox"));
  fireEvent.click(screen.getByRole("button", { name: "上传" }));
  await screen.findByRole("button", { name: "重试原上传" });
  fireEvent.click(screen.getByRole("button", { name: "返回设置" }));
  return file;
}
it("真实设置与上传组合：挂起返回可编辑表单，继续确认保留File/key并完成采用", async () => {
  const file = await uploadUnknown();
  const resume = screen.getByRole("button", { name: "继续确认上传" });
  await waitFor(() => expect(document.activeElement).toBe(resume));
  expect(screen.getByLabelText("名称")).toHaveProperty("disabled", false);
  expect(screen.getByLabelText("名称")).toHaveProperty("value", "保留的名字");
  expect(screen.getByRole("button", { name: "保存" })).toHaveProperty(
    "disabled",
    true,
  );
  api.upload.mockResolvedValue({
    asset: {
      id: asset,
      revision: 1,
      kind: "image",
      mime_type: "image/png",
      file_name: "参考.png",
    },
  });
  fireEvent.click(resume);
  expect(api.upload).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole("button", { name: "重试原上传" }));
  await screen.findByText("主参考图");
  expect(screen.queryByRole("button", { name: "继续确认上传" })).toBeNull();
  expect(screen.getByRole("button", { name: "保存" })).toHaveProperty(
    "disabled",
    false,
  );
  expect(api.upload.mock.calls[1][1]).toBe(file);
  expect(api.upload.mock.calls[1][2].headers["Idempotency-Key"]).toBe(
    api.upload.mock.calls[0][2].headers["Idempotency-Key"],
  );
});
it("明确不采纳未知上传只放弃本表单意图，保留原主参考与名称", async () => {
  await uploadUnknown(existing);
  fireEvent.click(screen.getByRole("button", { name: "不采纳此文件" }));
  expect(screen.getByText("主参考图")).toBeTruthy();
  expect(screen.getByLabelText("名称")).toHaveProperty("value", "保留的名字");
  expect(screen.getByRole("button", { name: "保存" })).toHaveProperty(
    "disabled",
    false,
  );
  expect(api.upload).toHaveBeenCalledTimes(1);
});

it("从本地添加先打开原生选择器，取消选择不弹空白上传对话框", async () => {
  const nativeClick = jest.spyOn(HTMLInputElement.prototype, "click");
  render(
    <UnifiedSubjectEditor
      actorID={actorID}
      scopeID={scopeID}
      onClose={mockFn()}
      onSaved={mockFn()}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "从本地添加" }));
  expect(nativeClick).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole("heading", { name: "上传参考" })).toBeNull();
  const input = screen.getByLabelText("选择主参考文件");
  expect(input).toHaveProperty("multiple", true);
  expect(screen.getByLabelText("选择音色文件")).toHaveProperty(
    "multiple",
    false,
  );
  fireEvent.change(input, { target: { files: [] } });
  expect(screen.queryByRole("heading", { name: "上传参考" })).toBeNull();
  fireEvent.change(input, {
    target: {
      files: [
        new File(["png"], "主图.png", { type: "image/png" }),
        new File(["png"], "补充.png", { type: "image/png" }),
      ],
    },
  });
  expect(await screen.findByRole("heading", { name: "上传参考" })).toBeTruthy();
  expect(api.upload).not.toHaveBeenCalled();
  nativeClick.mockRestore();
});

it("原生多图上传按首张主图其余补充采用，不在第一张完成后提前关闭", async () => {
  const secondAsset = "77777777-7777-4777-8777-777777777777";
  api.upload
    .mockResolvedValueOnce({
      asset: {
        id: asset,
        revision: 1,
        kind: "image",
        mime_type: "image/png",
        file_name: "主图.png",
      },
    })
    .mockResolvedValueOnce({
      asset: {
        id: secondAsset,
        revision: 1,
        kind: "image",
        mime_type: "image/png",
        file_name: "补充.png",
      },
    });
  render(
    <UnifiedSubjectEditor
      actorID={actorID}
      scopeID={scopeID}
      onClose={mockFn()}
      onSaved={mockFn()}
    />,
  );
  fireEvent.change(screen.getByLabelText("选择主参考文件"), {
    target: {
      files: [
        new File(["png"], "主图.png", { type: "image/png" }),
        new File(["png"], "补充.png", { type: "image/png" }),
      ],
    },
  });
  await screen.findByRole("heading", { name: "上传参考" });
  fireEvent.click(screen.getByRole("checkbox"));
  fireEvent.click(screen.getByRole("button", { name: "上传" }));
  expect(await screen.findByText("主参考图")).toBeTruthy();
  expect(screen.getByText("补充参考1")).toBeTruthy();
  expect(api.upload).toHaveBeenCalledTimes(2);
  expect(screen.queryByRole("heading", { name: "上传参考" })).toBeNull();
});

it("补充入口多图上传追加到原主参考，不替换主图", async () => {
  api.upload
    .mockResolvedValueOnce({
      asset: {
        id: "77777777-7777-4777-8777-777777777777",
        revision: 1,
        kind: "image",
        mime_type: "image/png",
        file_name: "补充1.png",
      },
    })
    .mockResolvedValueOnce({
      asset: {
        id: "88888888-8888-4888-8888-888888888888",
        revision: 1,
        kind: "image",
        mime_type: "image/png",
        file_name: "补充2.png",
      },
    });
  render(
    <UnifiedSubjectEditor
      actorID={actorID}
      scopeID={scopeID}
      initial={existing}
      onClose={mockFn()}
      onSaved={mockFn()}
    />,
  );
  fireEvent.change(screen.getByLabelText("选择补充参考文件"), {
    target: {
      files: [
        new File(["png"], "补充1.png", { type: "image/png" }),
        new File(["png"], "补充2.png", { type: "image/png" }),
      ],
    },
  });
  await screen.findByRole("heading", { name: "上传参考" });
  fireEvent.click(screen.getByRole("checkbox"));
  fireEvent.click(screen.getByRole("button", { name: "上传" }));
  expect(await screen.findByText("补充参考2")).toBeTruthy();
  expect(screen.getByText("主参考图")).toBeTruthy();
  expect(screen.getByLabelText("名称")).toHaveProperty("value", "原主体");
  expect(api.upload).toHaveBeenCalledTimes(2);
});
