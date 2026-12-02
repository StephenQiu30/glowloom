import { cleanup, fireEvent, screen, within } from "@testing-library/react";

import { afterEach, expect, it, jest } from "@jest/globals";

import {
  mockFn,
  mockedFunction,
  restoreGlobals,
  stubGlobal,
} from "../../../test-mocks";

jest.doMock("@/api/media", () => ({
  listMediaLibrary: mockFn(),
  previewLibraryMediaAsset: mockFn(),
}));

jest.doMock("@/components/auth/session", () => ({
  useOptionalSession: () => ({ actor: { id: actorID } }),
}));

jest.doMock("@/components/layout/basic-layout", () => ({
  useLoginDialog: () => mockFn(),
}));

const { render, findFeedback } =
  require("../../../feedback") as typeof import("../../../feedback");
const { listMediaLibrary, previewLibraryMediaAsset } =
  require("@/api/media") as typeof import("@/api/media");
import type { ImportTool } from "@/app/ai-tools/_components/catalog";
const { categories } =
  require("@/app/ai-tools/_components/catalog") as typeof import("@/app/ai-tools/_components/catalog");
const { ToolImportDialog } =
  require("@/app/ai-tools/_components/tool-import-dialog") as typeof import("@/app/ai-tools/_components/tool-import-dialog");

const actorID = "11111111-1111-4111-8111-111111111111";

afterEach(() => {
  cleanup();
  jest.clearAllMocks();
  restoreGlobals();
});

function tool(id: string) {
  const entry = categories
    .flatMap(({ tools }) => tools)
    .find((entry) => entry.id === id);
  if (!entry || !("media" in entry)) throw new Error("expected import tool");
  return entry as ImportTool;
}

it("validates the media type and clears the local preview on unmount", async () => {
  const revokeObjectURL = mockFn();
  stubGlobal(
    "URL",
    class extends URL {
      static createObjectURL = mockFn(() => "blob:http://localhost/test-image");
      static revokeObjectURL = revokeObjectURL;
    },
  );
  const view = render(
    <ToolImportDialog
      tool={tool("image-inpaint")}
      onClose={() => {}}
      onCloseAutoFocus={() => {}}
    />,
  );
  const input = screen.getByLabelText("从本地上传");
  fireEvent.change(input, {
    target: {
      files: [new File(["video"], "sample.mp4", { type: "video/mp4" })],
    },
  });
  expect(await findFeedback("文件类型与此工具不匹配。")).toBeTruthy();
  fireEvent.change(input, {
    target: {
      files: [new File(["image"], "sample.png", { type: "image/png" })],
    },
  });
  expect(screen.getByRole("img", { name: "sample.png" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "生成" })).toBeNull();
  view.unmount();
  expect(revokeObjectURL).toHaveBeenCalledWith(
    "blob:http://localhost/test-image",
  );
});

it("rejects a changed asset version and can retry the same selection", async () => {
  const assetID = "22222222-2222-4222-8222-222222222222";
  const itemID = "33333333-3333-4333-8333-333333333333";
  const media = { id: assetID, revision: 2, kind: "image" };
  mockedFunction(listMediaLibrary).mockResolvedValue({
    current_actor_id: actorID,
    current_org_id: actorID,
    library_id: actorID,
    scope: { kind: "personal" },
    revision: 1,
    page: 1,
    page_size: 20,
    total: 1,
    folders: [],
    items: [
      {
        id: itemID,
        asset_id: assetID,
        media,
        kind: "image",
        title: "参考图",
        revision: 1,
        favorite: false,
        catalog_state: "active",
        updated_at: "2026-11-07T00:00:00Z",
      },
    ],
  });
  mockedFunction(previewLibraryMediaAsset)
    .mockResolvedValueOnce({ asset: { ...media, revision: 3 } })
    .mockResolvedValueOnce({
      asset: media,
      url: "https://media.invalid/sample.png",
      expires_at: new Date(Date.now() + 60_000).toISOString(),
    });
  render(
    <ToolImportDialog
      tool={tool("smart-edit")}
      onClose={() => {}}
      onCloseAutoFocus={() => {}}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "从资产库选择" }));
  const picker = screen.getByRole("dialog", { name: "资产库" });
  const back = within(picker).getByRole("button", { name: "返回智能编辑" });
  expect(document.activeElement).toBe(back);
  fireEvent.click(back);
  const libraryButton = screen.getByRole("button", { name: "从资产库选择" });
  expect(document.activeElement).toBe(libraryButton);
  fireEvent.click(libraryButton);
  expect(
    within(picker)
      .getAllByRole("tab")
      .map((tab) => tab.textContent),
  ).toEqual(["图片", "视频"]);
  const confirm = within(picker).getByRole<HTMLButtonElement>("button", {
    name: "确认",
  });
  expect(confirm.disabled).toBe(true);
  fireEvent.click(
    await within(picker).findByRole("button", { name: "参考图" }),
  );
  fireEvent.click(confirm);
  expect(await findFeedback()).toBeTruthy();
  expect(within(picker).getByText("已选择 1 个素材")).toBeTruthy();
  fireEvent.click(confirm);
  expect(await screen.findByRole("img", { name: "参考图" })).toBeTruthy();
  expect(document.activeElement).toBe(
    screen.getByRole("button", { name: "更换素材" }),
  );
  expect(previewLibraryMediaAsset).toHaveBeenCalledWith(
    { item_id: itemID, scope: "personal" },
    expect.objectContaining({ signal: expect.any(AbortSignal) }),
  );
});
