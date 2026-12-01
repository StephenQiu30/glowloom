import { cleanup, fireEvent, render, screen } from "@testing-library/react";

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

const { ResultFrame, ResultMediaPreview } =
  require("@/components/generation/result-media-preview") as typeof import("@/components/generation/result-media-preview");

afterEach(cleanup);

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
