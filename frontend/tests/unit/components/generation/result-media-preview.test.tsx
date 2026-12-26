import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";

import Image from "next/image";
import { afterEach, expect, it, jest } from "@jest/globals";

jest.doMock("@/components/media/project-media", () => ({
  ProjectMediaPreview: ({
    id,
    playOnOpen,
  }: {
    id: string;
    playOnOpen?: boolean;
  }) => <video aria-label={id} autoPlay={playOnOpen} />,
}));

const { ConversationPlayer, ResultFrame, ResultMediaPreview } =
  require("@/components/generation/result-media-preview") as typeof import("@/components/generation/result-media-preview");

afterEach(cleanup);

it.each([
  [undefined, "1 / 1", "1.5 / 1"],
  ["auto", "1 / 1", "1.5 / 1"],
  ["3:4", "0.75 / 1", "0.75 / 1"],
] as const)(
  "对话单图 %s 缺少明确比例时只用已载入的图片尺寸排版",
  (ratio, before, after) => {
    const { container } = render(
      <ResultFrame kind="image" ratio={ratio} fitImage>
        <Image
          alt="作品"
          src="/fixture.png"
          width={600}
          height={400}
          unoptimized
        />
      </ResultFrame>,
    );
    const frame = container.firstElementChild as HTMLElement;
    const img = screen.getByAltText("作品");
    expect(frame.style.aspectRatio).toBe(before);
    fireEvent.load(img);
    expect(frame.style.aspectRatio).toBe(before);
    Object.defineProperties(img, {
      naturalWidth: { value: 600 },
      naturalHeight: { value: 400 },
    });
    fireEvent.load(img);
    expect(frame.style.aspectRatio).toBe(after);
  },
);

it("reserves the requested portrait frame and mounts the player only after activation", () => {
  const { container } = render(
    <ResultFrame kind="video" ratio="9:16">
      <ResultMediaPreview projectID="project" assetID="clip" kind="video" />
    </ResultFrame>,
  );
  expect((container.firstChild as HTMLElement).style.aspectRatio).toBe(
    "0.5625 / 1",
  );
  expect(screen.queryByLabelText("clip")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "播放生成视频" }));
  expect(screen.getByLabelText<HTMLVideoElement>("clip").autoplay).toBe(true);
});

it("对话播放器离开可视范围后卸载，回到结果时重新读取", () => {
  const original = globalThis.IntersectionObserver;
  let notify: ((visible: boolean) => void) | undefined;
  globalThis.IntersectionObserver = class {
    constructor(private callback: IntersectionObserverCallback) {}
    observe(target: Element) {
      notify = (visible) =>
        this.callback(
          [{ target, isIntersecting: visible } as IntersectionObserverEntry],
          this as unknown as IntersectionObserver,
        );
    }
    unobserve() {}
    disconnect() {}
  } as unknown as typeof IntersectionObserver;
  try {
    const { container } = render(
      <ConversationPlayer
        projectID="project"
        assetID="clip"
        kind="video"
        ratio="9:16"
      />,
    );
    expect(container.querySelector("video")).toBeNull();
    act(() => notify?.(true));
    expect(container.querySelectorAll("video")).toHaveLength(1);
    expect(screen.queryByRole("button", { name: "播放生成视频" })).toBeNull();
    act(() => notify?.(false));
    expect(container.querySelector("video")).toBeNull();
    expect(
      container.querySelector<HTMLElement>('[data-slot="skeleton"]')?.style
        .aspectRatio,
    ).toBe("0.5625 / 1");
    act(() => notify?.(true));
    expect(container.querySelectorAll("video")).toHaveLength(1);
  } finally {
    globalThis.IntersectionObserver = original;
  }
});
