import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import type { ComponentProps, ReactNode } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { CanvasDirectorWorkspace } from "@/components/canvas-editor/director/canvas-director-workspace.tsx";
import { emptyDirectorConfig } from "@/components/canvas-editor/director/director-model.ts";
import type { DirectorViewport } from "@/components/canvas-editor/director/director-viewport.tsx";

const captured = vi.hoisted(() => ({
  viewport: null as ComponentProps<typeof DirectorViewport> | null,
}));
vi.mock("@/hooks/use-mobile", () => ({ useIsMobile: () => true }));
// This regression exercises the workspace playback clock, not Radix focus layout.
vi.mock("@/components/ui/dialog", () => ({
  Dialog: ({ open, children }: { open: boolean; children: ReactNode }) =>
    open ? children : null,
  DialogContent: ({ children }: { children: ReactNode }) => (
    <div>{children}</div>
  ),
  DialogTitle: ({ children }: { children: ReactNode }) => <h2>{children}</h2>,
  DialogDescription: ({ children }: { children: ReactNode }) => (
    <p>{children}</p>
  ),
}));
vi.mock("@/api/canvases", () => ({
  readDirectorRecovery: vi.fn().mockResolvedValue({ draft: null }),
}));
vi.mock(
  "@/components/canvas-editor/director/director-project-assets.tsx",
  () => ({
    DirectorProjectAssets: () => null,
  }),
);
vi.mock("@/components/canvas-editor/director/director-viewport.tsx", () => ({
  DirectorViewport: (props: ComponentProps<typeof DirectorViewport>) => {
    captured.viewport = props;
    return null;
  },
}));
vi.mock("@/components/canvas-editor/director/director-capture.tsx", () => ({
  DirectorCapture: () => null,
  DirectorGallery: () => null,
}));
vi.mock(
  "@/components/canvas-editor/director/director-view-preferences.ts",
  () => ({
    directorHelpSeen: () => true,
    markDirectorHelpSeen: () => {},
  }),
);
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

it.each([
  { loop: true, restore: false },
  { loop: false, restore: false },
  { loop: true, restore: true },
])(
  "播放完整路径预演，取消或换代后还原正式场景（%j）",
  async ({ loop, restore }) => {
    let frame: FrameRequestCallback | undefined;
    vi.spyOn(performance, "now").mockReturnValue(0);
    vi.spyOn(globalThis, "requestAnimationFrame").mockImplementation(
      (callback: FrameRequestCallback) => {
        frame = callback;
        return 1;
      },
    );
    vi.spyOn(globalThis, "cancelAnimationFrame").mockImplementation(() => {});
    const scene = { ...emptyDirectorConfig(), mode: "dynamic" as const };
    scene.shots[0].duration = 1;
    let snapshot = {
      writable: true,
      migration: false,
      document: {
        nodes: [
          { id: "director", serviceData: { config: { director: scene } } },
        ],
      },
    };
    const listeners = new Set<() => void>();
    let epoch = "epoch";
    const client = {
      subscribe: (listener: () => void) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      getSnapshot: () => snapshot,
      getDocumentEpoch: () => epoch,
      retainedDirector: () => null,
      changeDirector: vi.fn(),
    };
    render(
      <CanvasDirectorWorkspace
        client={
          client as unknown as ComponentProps<
            typeof CanvasDirectorWorkspace
          >["client"]
        }
        nodeID="director"
        canvasID="canvas"
        projectID="project"
      />,
    );
    await act(async () => {});
    if (!loop)
      fireEvent.click(screen.getByText("循环", { selector: "button" }));
    act(() =>
      captured.viewport!.onSelect({ kind: "camera", id: scene.cameras[0].id }),
    );
    fireEvent.click(screen.getByText("添加运镜", { selector: "button" }));
    fireEvent.click(screen.getByText("预览", { selector: "button" }));
    expect(captured.viewport!.scene.shots[0].duration).toBe(4);
    act(() => frame!(1500));
    expect(captured.viewport!.time).toBeCloseTo(1.5);
    act(() => frame!(3500));
    expect(captured.viewport!.time).toBeCloseTo(3.5);
    expect(client.changeDirector).not.toHaveBeenCalled();
    if (restore) {
      act(() => {
        epoch = "restored";
        snapshot = { ...snapshot };
        listeners.forEach((listener) => listener());
      });
      expect(captured.viewport!.documentEpoch).toBe("restored");
    } else {
      fireEvent.click(screen.getByText("取消", { selector: "button" }));
    }
    expect(captured.viewport!.scene.shots[0].duration).toBe(1);
    expect(captured.viewport!.scene.cameras[0].keyframes).toEqual([]);
    expect(captured.viewport!.time).toBeLessThanOrEqual(1);
    expect(client.changeDirector).not.toHaveBeenCalled();
  },
);
