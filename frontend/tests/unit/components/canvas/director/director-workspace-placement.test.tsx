import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
  type RenderOptions,
} from "@testing-library/react";
import type { ComponentProps } from "react";
import type { DirectorImportDialogProps } from "@/components/canvas-editor/director/director-import-dialog.tsx";
import type { DirectorViewport } from "@/components/canvas-editor/director/director-viewport.tsx";

import { afterEach, beforeEach, expect, it, jest } from "@jest/globals";

import { mockFn } from "../../../../test-mocks";

const captured = (() => ({
  viewport: null as ComponentProps<typeof DirectorViewport> | null,
  importer: null as DirectorImportDialogProps | null,
  picker: null as ComponentProps<typeof ProjectAssetDialog> | null,
  preview: mockFn(),
  list: mockFn(),
  embeddedAssets: false,
  realPicker: false,
}))();

jest.doMock("@/api/media", () => ({
  getMediaPreview: captured.preview,
  listMediaLibrary: captured.list,
}));

jest.doMock("@/api/canvases", () => ({
  readDirectorRecovery: mockFn().mockResolvedValue({ draft: null }),
  saveDirectorRecovery: mockFn().mockResolvedValue({ revision: 1 }),
  deleteDirectorRecovery: mockFn().mockResolvedValue(undefined),
}));

jest.doMock(
  "@/components/canvas-editor/director/director-project-assets.tsx",
  () => {
    const { DirectorProjectAssets } = jest.requireActual<
      typeof import("@/components/canvas-editor/director/director-project-assets.tsx")
    >("@/components/canvas-editor/director/director-project-assets.tsx");
    return {
      DirectorProjectAssets: (
        props: ComponentProps<typeof DirectorProjectAssets>,
      ) =>
        captured.embeddedAssets ? <DirectorProjectAssets {...props} /> : null,
    };
  },
);

jest.doMock("next/dynamic", () => ({
  __esModule: true,
  default:
    () =>
    (
      props:
        | ComponentProps<typeof ProjectAssetDialog>
        | ComponentProps<
            typeof import("@/components/canvas-editor/director/director-stage-dialog").DirectorStageDialog
          >,
    ) => {
      if ("scene" in props) {
        const { DirectorStageDialog } = jest.requireActual<
          typeof import("@/components/canvas-editor/director/director-stage-dialog")
        >("@/components/canvas-editor/director/director-stage-dialog");
        return <DirectorStageDialog {...props} />;
      }
      captured.picker = props;
      return captured.realPicker ? (
        <ProjectAssetDialog {...props} />
      ) : (
        <div data-testid="asset-picker" />
      );
    },
}));

jest.doMock(
  "@/components/canvas-editor/director/director-viewport.tsx",
  () => ({
    DirectorViewport: (props: ComponentProps<typeof DirectorViewport>) => {
      captured.viewport = props;
      return null;
    },
  }),
);

jest.doMock(
  "@/components/canvas-editor/director/director-import-dialog.tsx",
  () => ({
    DirectorImportDialog: (props: DirectorImportDialogProps) => {
      captured.importer = props;
      return <div data-testid="local-import" />;
    },
  }),
);

jest.doMock("@/components/canvas-editor/director/director-capture.tsx", () => ({
  DirectorCapture: () => null,
  DirectorGallery: () => null,
}));

jest.doMock(
  "@/components/canvas-editor/director/director-view-preferences.ts",
  () => ({
    ...jest.requireActual<
      typeof import("@/components/canvas-editor/director/director-view-preferences")
    >("@/components/canvas-editor/director/director-view-preferences"),
    directorHelpSeen: () => true,
    markDirectorHelpSeen: () => {},
  }),
);

const { render, findFeedback } =
  require("../../../../feedback") as typeof import("../../../../feedback");
const { CanvasDirectorWorkspace } =
  require("@/components/canvas-editor/director/canvas-director-workspace.tsx") as typeof import("@/components/canvas-editor/director/canvas-director-workspace.tsx");
const { directorTransform, emptyDirectorConfig } =
  require("@/components/canvas-editor/director/director-model.ts") as typeof import("@/components/canvas-editor/director/director-model.ts");
const {
  activeDirectorScene,
  createDirectorDocument,
  validateDirectorDocument,
  switchDirectorWorkspace,
} =
  require("@/components/canvas-editor/director/director-workspaces.ts") as typeof import("@/components/canvas-editor/director/director-workspaces.ts");
const { ProjectAssetDialog } =
  require("@/components/media/project-asset-dialog") as typeof import("@/components/media/project-asset-dialog");

const projectID = "10000000-0000-4000-8000-000000000001";
const model = {
  id: "10000000-0000-4000-8000-000000000002",
  project_id: projectID,
  kind: "model",
  file_name: "模型.glb",
} as API.AssetSummary;
const imageAssets = ["背景甲", "背景乙"].map(
  (name, index) =>
    ({
      ...model,
      id: `10000000-0000-4000-8000-00000000000${index + 3}`,
      kind: "image",
      file_name: name,
    }) as API.AssetSummary,
);
function mount(
  options: Pick<
    ComponentProps<typeof CanvasDirectorWorkspace>,
    "compact" | "onExpand" | "returnLabel"
  > &
    Pick<RenderOptions, "wrapper"> & { dirty?: boolean } = {},
) {
  let config: API.DirectorConfig = createDirectorDocument(
    emptyDirectorConfig(),
  );
  let epoch = "opening-epoch";
  let writable = true;
  const listeners = new Set<() => void>();
  const snapshot = () => ({
    writable,
    dirty: options.dirty ?? false,
    migration: false,
    document: {
      nodes: [
        { id: "director", serviceData: { config: { director: config } } },
        ...imageAssets.map((asset) => ({
          id: asset.id!,
          type: "image",
          title: asset.file_name,
          serviceData: { media_ref: { asset_id: asset.id } },
        })),
      ],
    },
  });
  let view = snapshot();
  const notify = () => {
    view = snapshot();
    listeners.forEach((listener) => listener());
  };
  const client = {
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    getSnapshot: () => view,
    getDocumentEpoch: () => epoch,
    director: {
      read: () => null,
      retain: mockFn(),
      discard: mockFn(),
      change: mockFn(
        (
          _id: string,
          next: API.DirectorConfig,
          baseline: API.DirectorConfig,
          expectedEpoch: string,
        ) => {
          if (!writable || epoch !== expectedEpoch || baseline !== config)
            throw new Error("场景版本冲突");
          config = next;
          notify();
        },
      ),
    },

    waitForSavedSnapshot: mockFn(
      async (
        check: () => void,
        _signal: AbortSignal | undefined,
        matches: (d: API.DocumentDTO) => boolean,
      ) => {
        check();
        const document = {
          nodes: [
            { id: "director", config: { director: structuredClone(config) } },
          ],
        };
        if (!matches(document)) throw new Error("保存目标已变化");
        return { document };
      },
    ),
    waitForSaved: mockFn(async () => ({
      nodes: [
        { id: "director", config: { director: structuredClone(config) } },
      ],
    })),
  };
  const workspace = (owner: typeof client) => (
    <CanvasDirectorWorkspace
      client={
        owner as unknown as ComponentProps<
          typeof CanvasDirectorWorkspace
        >["client"]
      }
      nodeID="director"
      canvasID="canvas"
      projectID={projectID}
      compact={options.compact}
      returnLabel={options.returnLabel}
      onExpand={options.onExpand}
    />
  );
  const rendered = render(workspace(client), { wrapper: options.wrapper });
  return {
    unmount: rendered.unmount,
    replaceClient: () => rendered.rerender(workspace({ ...client })),
    client,
    setConfig: (next: API.DirectorConfig) =>
      act(() => {
        config = next;
        notify();
      }),
    scene: () => activeDirectorScene(validateDirectorDocument(config)),
    changeScope: (
      scope: "epoch" | "mode" | "readonly" | "conflict",
      afterPublish?: () => void,
    ) =>
      act(() => {
        if (scope === "epoch") epoch = "new-epoch";
        if (scope === "mode")
          config = switchDirectorWorkspace(
            validateDirectorDocument(config),
            "dynamic",
            false,
            0,
          );
        if (scope === "readonly") writable = false;
        if (scope === "conflict") {
          const concurrent = validateDirectorDocument(config);
          concurrent.workspaces.static.background = "#ffffff";
          config = concurrent;
        }
        notify();
        afterPublish?.();
      }),
  };
}
const undo = () =>
  screen.getByRole("button", {
    name: "撤销",
  }) as HTMLButtonElement;
async function importModel() {
  fireEvent.click(screen.getByRole("button", { name: "导入本地角色" }));
  await act(async () => {
    captured.importer!.guard();
    await captured.importer!.onAdd(model);
    captured.importer!.onClose();
  });
}
beforeEach(() => {
  captured.viewport = null;
  captured.importer = null;
  captured.picker = null;
  captured.embeddedAssets = false;
  captured.realPicker = false;
  captured.preview.mockReset();
  captured.list.mockReset();
});
afterEach(cleanup);

function observeCanvasEvents() {
  const events: string[] = [];
  const wrapper: RenderOptions["wrapper"] = ({ children }) => (
    <div
      onMouseDown={() => events.push("drag")}
      onPointerDown={(event) => {
        if (!(event.target as Element).closest("[data-canvas-no-zoom]"))
          events.push("pan");
      }}
      onDoubleClick={() => events.push("double-click")}
      onKeyDown={(event) => {
        if (
          !(event.target as Element).closest("[data-canvas-shortcuts-ignore]")
        )
          events.push("shortcut");
      }}
    >
      {children}
    </div>
  );
  return { events, wrapper };
}

it.each(["blank", "text", "icon"])(
  "lets the compact director card %s reach canvas drag, pan and shortcuts",
  (part) => {
    const { events, wrapper } = observeCanvasEvents();
    mount({ compact: true, wrapper });
    const card = screen.getByRole("region", { name: "导演台节点" });
    const target =
      part === "text"
        ? within(card).getByText("3D导演台")
        : part === "icon"
          ? card.querySelector("svg")!
          : card;

    fireEvent.mouseDown(target, { button: 0 });
    fireEvent.pointerDown(target, { button: 0 });
    fireEvent.doubleClick(target);
    fireEvent.keyDown(target, { key: "v" });

    expect(events).toEqual(["drag", "pan", "double-click", "shortcut"]);
  },
);

it("keeps the enter-director button isolated and expands only on click", async () => {
  const { events, wrapper } = observeCanvasEvents();
  const onExpand = mockFn();
  mount({ compact: true, wrapper, onExpand });
  const button = screen.getByRole("button", { name: "进入导演台" });

  fireEvent.pointerDown(button, { button: 0 });
  fireEvent.mouseDown(button, { button: 0 });
  fireEvent.doubleClick(button);
  fireEvent.focus(button);
  fireEvent.keyDown(button, { key: "v" });

  expect(events).toEqual([]);
  expect(onExpand).not.toHaveBeenCalled();
  fireEvent.click(button);
  expect(onExpand).toHaveBeenCalledTimes(1);
});

it("从画布直接搭景，取消后不提交场景，普通入口不会重新进入搭景", async () => {
  const { client, changeScope } = mount({ compact: true });
  const start = screen.getByRole("button", { name: "AI 搭景" });
  start.focus();
  fireEvent.click(start);
  const dialog = await screen.findByRole("dialog", { name: "AI 搭景" });
  expect(
    within(dialog)
      .getByRole("button", { name: "生成 3D 场景" })
      .hasAttribute("disabled"),
  ).toBe(true);
  fireEvent.change(within(dialog).getByRole("textbox", { name: "场景描述" }), {
    target: { value: "一个人" },
  });
  expect(
    within(dialog)
      .getByRole("button", { name: "生成 3D 场景" })
      .hasAttribute("disabled"),
  ).toBe(false);
  changeScope("epoch");
  expect(
    within(dialog)
      .getByRole("button", { name: "生成 3D 场景" })
      .hasAttribute("disabled"),
  ).toBe(true);
  fireEvent.click(within(dialog).getByRole("button", { name: "取消" }));
  fireEvent.click(screen.getByRole("button", { name: "返回画布" }));
  await waitFor(() => expect(document.activeElement === start).toBe(true));
  expect(client.director.change).not.toHaveBeenCalled();
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "进入导演台" }));
  });
  expect(screen.queryByRole("dialog", { name: "AI 搭景" })).toBeNull();
});
it("只读画布没有搭景入口，仍可打开导演台查看", () => {
  const { changeScope } = mount({ compact: true });
  changeScope("readonly");
  expect(screen.queryByRole("button", { name: "AI 搭景" })).toBeNull();
  expect(
    screen.getByRole("button", { name: "进入导演台" }).hasAttribute("disabled"),
  ).toBe(false);
});

it("returns keyboard focus to the canvas director card after closing the workspace", async () => {
  mount({ compact: true });
  const enter = screen.getByRole("button", { name: "进入导演台" });
  enter.focus();
  fireEvent.click(enter);
  const workspace = within(screen.getByRole("dialog", { name: "导演台" }));
  fireEvent.click(workspace.getByRole("button", { name: "返回画布" }));
  await waitFor(() => expect(document.activeElement === enter).toBe(true));
});

it("按 Esc 只取消数值编辑或当前放置，再按才退出导演台", async () => {
  const { client } = mount({ compact: true });
  fireEvent.click(screen.getByRole("button", { name: "进入导演台" }));
  const exposure = screen.getByRole("spinbutton", { name: "曝光" });
  act(() => exposure.focus());
  fireEvent.change(exposure, { target: { value: "2.5" } });
  fireEvent.keyDown(exposure, { key: "Escape" });
  expect(client.director.change).not.toHaveBeenCalled();
  await importModel();
  const dialog = screen.getByRole("dialog", { name: "导演台" });
  expect(captured.viewport!.placement).toBeTruthy();
  fireEvent.keyDown(dialog, { key: "Escape" });
  expect(captured.viewport!.placement).toBeUndefined();
  expect(screen.queryByRole("dialog", { name: "导演台" })).toBe(dialog);
  fireEvent.keyDown(dialog, { key: "Escape" });
  await waitFor(() =>
    expect(screen.queryByRole("dialog", { name: "导演台" })).toBeNull(),
  );
});

it("未确认保存时 Esc 和返回资产库共用同一退出确认，关闭确认不退出工作区", async () => {
  mount({ compact: true, dirty: true, returnLabel: "返回资产库" });
  fireEvent.click(screen.getByRole("button", { name: "进入导演台" }));
  const workspace = screen.getByRole("dialog", { name: "导演台" });
  fireEvent.keyDown(workspace, { key: "Escape" });
  const confirm = screen.getByRole("dialog", { name: "编辑尚未保存确认" });
  expect(
    within(confirm).getByRole("button", { name: "保存并返回资产库" }),
  ).toBeTruthy();
  fireEvent.keyDown(confirm, { key: "Escape" });
  await waitFor(() =>
    expect(
      screen.queryByRole("dialog", { name: "编辑尚未保存确认" }),
    ).toBeNull(),
  );
  fireEvent.click(screen.getByRole("button", { name: "返回资产库" }));
  fireEvent.click(screen.getByRole("button", { name: "继续编辑" }));
  expect(screen.queryByRole("dialog", { name: "导演台" })).toBe(workspace);
});

it("returns focus to the project picker button after cancel without starting placement", async () => {
  captured.realPicker = true;
  projectAsset();
  const { client } = mount({ compact: true });
  fireEvent.click(screen.getByRole("button", { name: "进入导演台" }));
  const choose = screen.getByRole("button", { name: "从项目选择角色" });
  choose.focus();
  fireEvent.click(choose);
  const picker = within(screen.getByRole("dialog", { name: "参考素材" }));
  fireEvent.click(picker.getByRole("button", { name: "取消" }));
  await waitFor(() => expect(document.activeElement === choose).toBe(true));
  expect(client.director.change).not.toHaveBeenCalled();
});

it("keeps a disabled director control from leaking gestures to the card", async () => {
  const { events, wrapper } = observeCanvasEvents();
  const { setConfig } = mount({ compact: true, wrapper });
  setConfig({ version: 2 } as API.DirectorConfig);

  const button = screen.getByRole("button", {
    name: "进入导演台",
  }) as HTMLButtonElement;
  expect(button.disabled).toBe(true);
  const zone = button.parentElement!;
  expect(zone.hasAttribute("data-canvas-no-zoom")).toBe(true);
  expect(zone.hasAttribute("data-canvas-shortcuts-ignore")).toBe(true);

  fireEvent.pointerDown(zone, { button: 0 });
  fireEvent.mouseDown(zone, { button: 0 });
  fireEvent.doubleClick(zone);
  fireEvent.keyDown(zone, { key: "v" });
  expect(events).toEqual([]);
});

it("keeps wheel over the director card from zooming the canvas", async () => {
  mount({ compact: true });
  expect(
    screen
      .getByRole("region", { name: "导演台节点" })
      .hasAttribute("data-canvas-wheel-scroll"),
  ).toBe(true);
});

it("keeps the interactive director workspace isolated from canvas gestures", async () => {
  const { events, wrapper } = observeCanvasEvents();
  mount({ wrapper });
  const workspace = screen.getByRole("region", { name: "导演台工作区" });
  const title = within(workspace).getByText("3D导演台");

  fireEvent.mouseDown(title, { button: 0 });
  fireEvent.pointerDown(title, { button: 0 });
  fireEvent.doubleClick(title);
  fireEvent.keyDown(title, { key: "v" });

  expect(events).toEqual([]);
});

it("stages an uploaded model, places it once at the ground coordinate and records undo/redo", async () => {
  const { client, scene } = mount();
  await importModel();
  expect(client.director.change).not.toHaveBeenCalled();
  expect(client.waitForSavedSnapshot).not.toHaveBeenCalled();
  expect(undo().disabled).toBe(true);
  expect(captured.viewport!.placement).toBeTruthy();
  const place = captured.viewport!.onPlace!;
  act(() => {
    place([3, 0.5, 7]);
    place([3, 0.5, 7]);
  });
  expect(client.director.change).toHaveBeenCalledTimes(1);
  expect(scene().objects[0]).toMatchObject({
    kind: "actor",
    asset_id: model.id,
    transform: { position: [3, 0.5, 7] },
  });
  expect(undo().disabled).toBe(false);
  fireEvent.click(undo());
  expect(scene().objects).toEqual([]);
  fireEvent.click(screen.getByRole("button", { name: "重做" }));
  expect(scene().objects).toHaveLength(1);
});

it("cancels uploaded-model placement without inserting or removing its asset", async () => {
  const { client, scene } = mount();
  await importModel();
  fireEvent.click(screen.getByRole("button", { name: "取消" }));
  expect(captured.viewport!.placement).toBeUndefined();
  expect(scene().objects).toEqual([]);
  expect(client.director.change).not.toHaveBeenCalled();
});

it.each(["epoch", "mode", "readonly"] as const)(
  "blocks uploaded-model handoff after %s changes",
  async (scope) => {
    const { client, changeScope } = mount();
    fireEvent.click(screen.getByRole("button", { name: "导入本地角色" }));
    changeScope(scope);
    await expect(captured.importer!.onAdd(model)).rejects.toThrow();
    expect(client.director.change).not.toHaveBeenCalled();
    expect(captured.viewport!.placement).toBeUndefined();
  },
);

it.each(["mode", "readonly", "conflict"] as const)(
  "does not insert a staged model after %s changes",
  async (scope) => {
    const { scene, changeScope } = mount();
    await importModel();
    changeScope(scope);
    act(() => captured.viewport!.onPlace!([1, 2, 3]));
    expect(scene().objects).toEqual([]);
    expect((await findFeedback()).textContent).toBeTruthy();
  },
);

it("换代后视口收到当前正式场景，不会重读旧待放置模型", async () => {
  const { scene, changeScope, client } = mount();
  fireEvent.click(screen.getByRole("button", { name: "从项目选择角色" }));
  await act(async () => captured.picker!.onAdd([model]));
  expect(captured.viewport!.scene.objects[0].asset_id).toBe(model.id);
  expect(captured.viewport!.placement).toBeTruthy();
  changeScope("epoch");
  expect(captured.viewport!.documentEpoch).toBe("new-epoch");
  expect(captured.viewport!.placement).toBeUndefined();
  expect(captured.viewport!.scene).toEqual(scene());
  expect(captured.viewport!.scene.objects).toEqual([]);
  expect(client.director.change).not.toHaveBeenCalled();
});

it("queues project models as actors and preserves remaining assets when placement is cancelled", async () => {
  const { client, scene } = mount();
  fireEvent.click(screen.getByRole("button", { name: "从项目选择角色" }));
  await act(async () =>
    captured.picker!.onAdd([
      model,
      { ...model, id: "10000000-0000-4000-8000-000000000003" },
    ]),
  );
  expect(screen.queryByTestId("asset-picker")).toBeNull();
  expect(client.director.change).not.toHaveBeenCalled();
  act(() => captured.viewport!.onPlace!([1, 0, 2]));
  expect(scene().objects).toHaveLength(1);
  expect(scene().objects[0].kind).toBe("actor");
  expect(captured.viewport!.placement).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "取消" }));
  expect(scene().objects).toHaveLength(1);
  fireEvent.click(undo());
  expect(scene().objects).toEqual([]);
});

it("places a project multi-selection in separate undoable transactions", async () => {
  const { client, scene } = mount();
  fireEvent.click(screen.getByRole("button", { name: "从项目选择角色" }));
  await act(async () =>
    captured.picker!.onAdd([
      model,
      { ...model, id: "10000000-0000-4000-8000-000000000003" },
    ]),
  );
  act(() => captured.viewport!.onPlace!([1, 0, 2]));
  act(() => captured.viewport!.onPlace!([3, 0, 4]));
  expect(client.director.change).toHaveBeenCalledTimes(2);
  expect(scene().objects.map((object) => object.transform.position)).toEqual([
    [1, 0, 2],
    [3, 0, 4],
  ]);
  expect(captured.viewport!.placement).toBeUndefined();
  fireEvent.click(undo());
  expect(scene().objects).toHaveLength(1);
  fireEvent.click(undo());
  expect(scene().objects).toEqual([]);
});

it("places a flat background as a billboard, with no panorama mutation", async () => {
  const { client, scene } = mount();
  fireEvent.mouseDown(screen.getByRole("tab", { name: "背景" }), {
    button: 0,
    ctrlKey: false,
  });
  fireEvent.click(screen.getByRole("button", { name: "添加背景" }));
  fireEvent.click(screen.getByRole("button", { name: "从项目选择" }));
  await act(async () => captured.picker!.onAdd([{ ...model, kind: "image" }]));
  expect(client.director.change).not.toHaveBeenCalled();
  act(() => captured.viewport!.onPlace!([2, 1, 3]));
  expect(scene().objects[0]).toMatchObject({
    kind: "billboard",
    asset_id: model.id,
    transform: { position: [2, 1, 3] },
  });
  expect(scene().panorama).toBeUndefined();
});

it("rejects a mixed-project batch before staging any object", async () => {
  const { client } = mount();
  fireEvent.click(screen.getByRole("button", { name: "从项目选择角色" }));
  await expect(
    captured.picker!.onAdd([model, { ...model, project_id: "other-project" }]),
  ).rejects.toThrow("素材归属");
  expect(client.director.change).not.toHaveBeenCalled();
  expect(captured.viewport!.placement).toBeUndefined();
});

it("uses the palette name for a newly placed cube", async () => {
  const { scene } = mount();
  fireEvent.mouseDown(screen.getAllByRole("tab", { name: "物体" })[0], {
    button: 0,
    ctrlKey: false,
  });
  fireEvent.click(screen.getByRole("button", { name: /立方体/ }));
  act(() => captured.viewport!.onPlace!([0, 0.5, 0]));
  expect(scene().objects[0].name).toBe("立方体");
});

it.each(["epoch", "mode", "readonly"] as const)(
  "blocks project-asset confirmation after %s changes",
  async (scope) => {
    const { client, changeScope } = mount();
    fireEvent.click(screen.getByRole("button", { name: "从项目选择角色" }));
    changeScope(scope);
    await expect(captured.picker!.onAdd([model])).rejects.toThrow();
    expect(client.director.change).not.toHaveBeenCalled();
  },
);

it("saves a panorama directly with undo, without creating a ground-placement object", async () => {
  const { client, scene } = mount();
  fireEvent.mouseDown(screen.getByRole("tab", { name: "背景" }), {
    button: 0,
    ctrlKey: false,
  });
  fireEvent.click(screen.getByRole("button", { name: "添加背景" }));
  fireEvent.mouseDown(
    within(screen.getByRole("dialog")).getByRole("tab", { name: "全景背景" }),
    { button: 0, ctrlKey: false },
  );
  fireEvent.click(screen.getByRole("button", { name: "从项目选择" }));
  await act(async () => captured.picker!.onAdd([{ ...model, kind: "image" }]));
  expect(client.director.change).toHaveBeenCalledTimes(1);
  expect(scene().panorama?.asset_id).toBe(model.id);
  expect(captured.viewport!.placement).toBeUndefined();
  fireEvent.click(undo());
  expect(scene().panorama).toBeUndefined();
});

function openCanvasBackground(kind: "billboard" | "panorama" = "panorama") {
  fireEvent.mouseDown(screen.getByRole("tab", { name: "背景" }), {
    button: 0,
    ctrlKey: false,
  });
  fireEvent.click(screen.getByRole("button", { name: "添加背景" }));
  fireEvent.mouseDown(
    within(screen.getByRole("dialog")).getByRole("tab", {
      name: kind === "panorama" ? "全景背景" : "平面背景",
    }),
    { button: 0, ctrlKey: false },
  );
  fireEvent.click(screen.getByRole("button", { name: "从画布选择" }));
}
function pendingPreview() {
  let resolve!: (value: API.Preview) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<API.Preview>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  captured.preview.mockReturnValueOnce(promise);
  return { resolve, reject };
}
function previewSignal(index = 0): AbortSignal | undefined {
  return captured.preview.mock.calls[index]?.[1]?.signal;
}
it.each(["billboard", "panorama"] as const)(
  "cancels a pending canvas %s after closing without applying its late response",
  async (kind) => {
    const { client, scene } = mount();
    const pending = pendingPreview();
    openCanvasBackground(kind);
    fireEvent.click(screen.getByRole("button", { name: "背景甲" }));
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    await act(async () => pending.resolve({ asset: imageAssets[0] }));
    expect(client.director.change).not.toHaveBeenCalled();
    expect(scene().panorama).toBeUndefined();
    expect(captured.viewport!.placement).toBeUndefined();
    expect(previewSignal()?.aborted).toBe(true);
  },
);
it("only applies the latest canvas background selection when responses arrive out of order", async () => {
  const { client, scene } = mount();
  const first = pendingPreview();
  const second = pendingPreview();
  openCanvasBackground();
  fireEvent.click(screen.getByRole("button", { name: "背景甲" }));
  fireEvent.click(screen.getByRole("button", { name: "背景乙" }));
  await act(async () => second.resolve({ asset: imageAssets[1] }));
  await act(async () => first.resolve({ asset: imageAssets[0] }));
  expect(client.director.change).toHaveBeenCalledTimes(1);
  expect(scene().panorama?.asset_id).toBe(imageAssets[1].id);
  expect(previewSignal()?.aborted).toBe(true);
  fireEvent.click(undo());
  expect(scene().panorama).toBeUndefined();
});
it.each(["epoch", "mode", "readonly"] as const)(
  "cancels a canvas background request when %s changes and ignores late failures",
  async (scope) => {
    const { client, changeScope } = mount();
    const pending = pendingPreview();
    openCanvasBackground();
    fireEvent.click(screen.getByRole("button", { name: "背景甲" }));
    changeScope(scope);
    await act(async () => pending.reject(new Error("过期请求失败")));
    expect(client.director.change).not.toHaveBeenCalled();
    expect(screen.queryByText("过期请求失败")).toBeNull();
    expect(previewSignal()?.aborted).toBe(true);
  },
);
it("cancels canvas background loading on unmount", async () => {
  const { client, unmount } = mount();
  const pending = pendingPreview();
  openCanvasBackground();
  fireEvent.click(screen.getByRole("button", { name: "背景甲" }));
  unmount();
  await act(async () => pending.resolve({ asset: imageAssets[0] }));
  expect(client.director.change).not.toHaveBeenCalled();
  expect(previewSignal()?.aborted).toBe(true);
});
it("keeps an active canvas background failure retryable", async () => {
  const { client, scene } = mount();
  const first = pendingPreview();
  openCanvasBackground();
  fireEvent.click(screen.getByRole("button", { name: "背景甲" }));
  await act(async () => first.reject(new Error("图片读取失败")));
  expect(screen.getByText("图片读取失败")).toBeTruthy();
  const retry = pendingPreview();
  fireEvent.click(screen.getByRole("button", { name: "背景甲" }));
  await act(async () => retry.resolve({ asset: imageAssets[0] }));
  expect(client.director.change).toHaveBeenCalledTimes(1);
  expect(scene().panorama?.asset_id).toBe(imageAssets[0].id);
});

function projectAssetPreview(asset: API.AssetSummary): API.Preview {
  return {
    asset,
    url: "https://storage.example.test/director-asset",
    expires_at: new Date(Date.now() + 60_000).toISOString(),
  };
}

function projectAsset(kind: "model" | "image" = "model") {
  const asset = {
    ...model,
    kind,
    file_name: "项目验证素材",
    revision: 1,
  };
  captured.list.mockImplementation(({ kind: requested }) => ({
    current_actor_id: projectID,
    current_org_id: projectID,
    library_id: projectID,
    revision: 1,
    scope: { kind: "project", project_id: projectID },
    page: 1,
    page_size: 20,
    total: requested === kind ? 1 : 0,
    items:
      requested === kind
        ? [
            {
              id: asset.id,
              asset_id: asset.id,
              kind: asset.kind,
              catalog_state: "active",
              media: asset,
            },
          ]
        : [],
  }));
  return asset;
}

function findProjectAsset() {
  return within(screen.getByLabelText("当前项目素材")).findByRole("button", {
    name: /项目验证素材/,
  });
}

it.each(["model", "panorama"] as const)(
  "嵌入素材的 %s 选择跨代次后立即失效，新选择可继续",
  async (kind) => {
    captured.embeddedAssets = true;
    const asset = projectAsset(kind === "model" ? "model" : "image");
    const { client, changeScope, scene } = mount();
    if (kind === "panorama") {
      fireEvent.mouseDown(screen.getByRole("tab", { name: "背景" }), {
        button: 0,
        ctrlKey: false,
      });
      fireEvent.mouseDown(screen.getByRole("tab", { name: "全景背景" }), {
        button: 0,
        ctrlKey: false,
      });
    }
    const old = pendingPreview();
    const pick = await findProjectAsset();
    fireEvent.click(pick);
    const oldSignal = previewSignal();
    changeScope("epoch");
    expect(oldSignal?.aborted).toBe(true);
    const current = pendingPreview();
    fireEvent.click(pick);
    expect(captured.preview).toHaveBeenCalledTimes(2);
    await act(async () => old.resolve(projectAssetPreview(asset)));
    expect(client.director.change).not.toHaveBeenCalled();
    expect(captured.viewport!.placement).toBeUndefined();
    changeScope("conflict");
    await act(async () => current.resolve(projectAssetPreview(asset)));
    if (kind === "model") act(() => captured.viewport!.onPlace!([1, 0, 2]));
    expect(client.director.change).toHaveBeenCalledTimes(1);
    expect(client.director.change.mock.calls[0][3]).toBe("new-epoch");
    expect(scene().background).toBe("#ffffff");
    expect(
      kind === "model"
        ? scene().objects[0].asset_id
        : scene().panorama?.asset_id,
    ).toBe(asset.id);
  },
);

it("同代次开始预设放置会取消旧项目选择，迟到回执不抢占", async () => {
  captured.embeddedAssets = true;
  const asset = projectAsset();
  const old = pendingPreview();
  const { client, scene } = mount();
  fireEvent.click(await findProjectAsset());
  const signal = previewSignal();
  fireEvent.click(screen.getByRole("button", { name: /男性 · 标准/ }));
  const staged = captured.viewport!.placement;
  expect(staged).toBeTruthy();
  expect(signal?.aborted).toBe(true);
  await act(async () => old.resolve(projectAssetPreview(asset)));
  expect(captured.viewport!.placement).toBe(staged);
  act(() => captured.viewport!.onPlace!([1, 0, 2]));
  expect(client.director.change).toHaveBeenCalledTimes(1);
  expect(scene().objects[0].name).toBe("男性 · 标准");
  expect(scene().objects[0].asset_id).toBeUndefined();
});

it("同代次切换导演模式时结束旧核验并允许立即重新选择", async () => {
  captured.embeddedAssets = true;
  const asset = projectAsset();
  const { changeScope } = mount();
  const pending = pendingPreview();
  const row = await findProjectAsset();
  fireEvent.click(row);
  const signal = previewSignal();
  changeScope("mode");
  expect(signal?.aborted).toBe(true);
  const active = pendingPreview();
  fireEvent.click(row);
  expect(captured.preview).toHaveBeenCalledTimes(2);
  await act(async () => pending.reject(new Error("旧模式请求失败")));
  expect(screen.queryByText("旧模式请求失败")).toBeNull();
  await act(async () => active.resolve(projectAssetPreview(asset)));
  expect(captured.viewport!.placement).toBeTruthy();
});

it.each(["epoch", "client"] as const)(
  "独立选择器确认在 %s 退休时退出，新选择不接收旧结果",
  async (retirement) => {
    captured.realPicker = true;
    const asset = projectAsset();
    const { changeScope, replaceClient, client } = mount();
    const choose = () =>
      fireEvent.click(
        screen.getByText("从项目选择角色", { selector: "button" }),
      );
    const confirm = async () => {
      const picker = within(screen.getByRole("dialog", { name: "参考素材" }));
      fireEvent.click(
        await picker.findByLabelText("选择素材 项目验证素材", {
          selector: "button",
        }),
      );
      fireEvent.click(picker.getByRole("button", { name: "选择并放置" }));
    };

    const pending = pendingPreview();
    choose();
    await confirm();
    await screen.findByText("正在核验…", { selector: "button" });
    const signal = previewSignal();
    if (retirement === "epoch") {
      changeScope("epoch", () => expect(signal?.aborted).toBe(true));
    } else {
      replaceClient();
      expect(signal?.aborted).toBe(true);
    }
    expect(screen.queryByRole("dialog")).toBeNull();
    const current = pendingPreview();
    choose();
    await confirm();
    await act(async () => pending.resolve(projectAssetPreview(asset)));
    expect(captured.viewport!.placement).toBeUndefined();
    await act(async () => current.resolve(projectAssetPreview(asset)));
    await act(async () => {
      captured.viewport!.onPlace!([0, 0, 0]);
    });
    expect(client.director.change).toHaveBeenCalledTimes(1);
    expect(client.director.change.mock.calls[0][3]).toBe(
      retirement === "epoch" ? "new-epoch" : "opening-epoch",
    );
  },
);

it("取消已有放置时终止后续在途的项目核验", async () => {
  captured.embeddedAssets = true;
  const asset = projectAsset();
  const { client } = mount();
  fireEvent.click(screen.getByRole("button", { name: /男性 · 标准/ }));
  const pending = pendingPreview();
  fireEvent.click(await findProjectAsset());
  const signal = previewSignal();
  fireEvent.click(screen.getByRole("button", { name: "取消" }));
  expect(signal?.aborted).toBe(true);
  await act(async () => pending.resolve(projectAssetPreview(asset)));
  expect(captured.viewport!.placement).toBeUndefined();
  expect(client.director.change).not.toHaveBeenCalled();
});

async function selectedModelWithMotion() {
  const workspace = mount();
  await importModel();
  act(() => captured.viewport!.onPlace!([1, 0, 2]));
  const object = workspace.scene().objects[0];
  const pelvis = directorTransform();
  act(() => {
    captured.viewport!.onModelInfo?.({
      objectID: object.id,
      assetID: object.asset_id!,
      animations: [{ name: "Walk_Loop", duration: 1 }],
      bones: ["pelvis"],
      rest: { pelvis },
    });
    captured.viewport!.onPosesReady?.(() => ({ [object.id]: { pelvis } }));
  });
  return { ...workspace, object };
}

it("换代后即使正式对象完全相同，旧动作帧也不能重新写入预演", async () => {
  const { changeScope } = await selectedModelWithMotion();
  const raf = jest
    .spyOn(globalThis, "requestAnimationFrame")
    .mockReturnValue(801);
  const cancel = jest
    .spyOn(globalThis, "cancelAnimationFrame")
    .mockImplementation(() => {});
  try {
    fireEvent.click(screen.getByRole("button", { name: "预览行走" }));
    fireEvent.click(screen.getByRole("button", { name: "播放预览" }));
    const tick = raf.mock.lastCall?.[0];
    expect(tick).toBeDefined();
    expect(captured.viewport!.previewObjectID).toBeTruthy();
    changeScope("epoch");
    expect(cancel).toHaveBeenCalledWith(801);
    act(() => tick!(20));
    expect(captured.viewport!.previewObjectID).toBeNull();
  } finally {
    raf.mockRestore();
    cancel.mockRestore();
  }
});

it("保存姿势在动态读取期间换代时，不能把旧姿势交给新场景", async () => {
  const { changeScope, client, scene } = await selectedModelWithMotion();
  client.director.change.mockClear();
  const save = screen.getByRole("button", { name: "保存姿势为片段" });
  expect((save as HTMLButtonElement).disabled).toBe(false);
  fireEvent.click(save);
  changeScope("epoch");
  await act(async () => {
    await import("@/components/canvas-editor/director/director-motion-library-runtime.ts");
  });
  expect(client.director.change).not.toHaveBeenCalled();
  expect(scene().objects[0].motion_library ?? []).toEqual([]);
});

it("confirms the director node independently and keeps full transform precision on focus and blur", async () => {
  const { client, scene } = mount();
  await importModel();
  const x = -1.749999999999992;
  await act(async () => {
    captured.viewport!.onPlace!([x, 0.5, 7]);
  });
  expect(client.waitForSavedSnapshot).toHaveBeenCalledTimes(1);
  const matches = client.waitForSavedSnapshot.mock.calls[0][2] as (
    d: API.DocumentDTO,
  ) => boolean;
  expect(matches({ nodes: [] })).toBe(false);
  expect(
    matches({
      nodes: [
        { id: "director", config: { director: createDirectorDocument() } },
      ],
    }),
  ).toBe(false);
  const input = screen.getByRole("spinbutton", {
    name: "位置（米） X",
  }) as HTMLInputElement;
  expect(input.value).toBe("-1.75");
  fireEvent.focus(input);
  fireEvent.blur(input);
  expect(client.director.change).toHaveBeenCalledTimes(1);
  expect(scene().objects[0].transform.position[0]).toBe(x);
  await act(async () => {
    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: "1.25" } });
    fireEvent.blur(input);
  });
  expect(scene().objects[0].transform.position[0]).toBe(1.25);
});

it("场景工具单选，分屏和预览设置独立切换且不写入场景", () => {
  const { client } = mount();
  const button = (name: string) => screen.getByRole("button", { name });
  for (const [name, tool] of [
    ["旋转", "rotate"],
    ["缩放", "scale"],
  ]) {
    const action = screen.getByRole("radio", { name });
    fireEvent.click(action);
    expect(action.getAttribute("aria-checked")).toBe("true");
    expect(captured.viewport!.tool).toBe(tool);
  }
  fireEvent.click(button("分屏"));
  expect(captured.viewport!.views?.split).toBe(true);
  fireEvent.click(button("预览设置"));
  const paths = button("路径");
  const visible = captured.viewport!.views?.paths;
  fireEvent.click(paths);
  expect(captured.viewport!.views?.paths).toBe(!visible);
  expect(captured.viewport!.tool).toBe("scale");
  expect(client.director.change).not.toHaveBeenCalled();
});

it("切换导演、机位和调度视角保留分屏及镜头，折叠时间轴不改场景", () => {
  const { client, scene, changeScope } = mount();
  changeScope("mode");
  const modes = within(screen.getByLabelText("视角模式"));
  const framing = within(screen.getByLabelText("取景"));
  fireEvent.click(framing.getByRole("button", { name: "分屏" }));
  fireEvent.click(modes.getByRole("radio", { name: "机位视角" }));
  expect(captured.viewport!.views).toMatchObject({
    main: scene().shots[0].camera_id,
    split: false,
    visible: false,
  });
  expect(screen.getByLabelText("查看机位")).toBeTruthy();
  fireEvent.click(modes.getByRole("radio", { name: "2D 调度" }));
  expect(captured.viewport!.views).toMatchObject({ main: "plan", split: true });
  fireEvent.click(modes.getByRole("radio", { name: "导演视角" }));
  expect(captured.viewport!.views).toMatchObject({
    main: "director",
    split: true,
  });
  const playback = within(screen.getByLabelText("镜头预演"));
  fireEvent.click(playback.getByRole("button", { name: "收起时间轴" }));
  expect(screen.queryByRole("slider", { name: "预演时间" })).toBeNull();
  expect(playback.getByRole("button", { name: "播放预演" })).toBeTruthy();
  fireEvent.click(playback.getByRole("button", { name: "展开时间轴" }));
  expect(screen.getByRole("slider", { name: "预演时间" })).toBeTruthy();
  expect(client.director.change).not.toHaveBeenCalled();
});
