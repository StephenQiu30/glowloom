import { StrictMode } from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  waitFor,
} from "@testing-library/react";
import { TimelineThumbnail } from "@/components/canvas-editor/timeline/timeline-thumbnail.tsx";
import { acquireTimelineVideoFrame } from "@/components/canvas-editor/timeline/timeline-video-frame.ts";

import { afterEach, beforeEach, expect, it, jest } from "@jest/globals";

import { mockFn, restoreGlobals, stubGlobal } from "../../../../test-mocks";

let videos: HTMLVideoElement[];
let draw: ReturnType<typeof mockFn>;
let revoke: ReturnType<typeof mockFn>;
beforeEach(() => {
  videos = [];
  draw = mockFn();
  revoke = mockFn();
  stubGlobal(
    "URL",
    Object.assign(URL, {
      createObjectURL: mockFn(() => "blob:frame"),
      revokeObjectURL: revoke,
    }),
  );
  jest.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(function (
    this: HTMLVideoElement,
  ) {
    if (this.hasAttribute("src") && !videos.includes(this)) videos.push(this);
  });
  jest.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
  jest.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
    drawImage: draw,
  } as unknown as CanvasRenderingContext2D);
  jest
    .spyOn(HTMLCanvasElement.prototype, "toBlob")
    .mockImplementation((callback) =>
      callback(new Blob(["frame"], { type: "image/webp" })),
    );
});
afterEach(() => {
  cleanup();
  jest.restoreAllMocks();
  restoreGlobals();
});
function ready(video: HTMLVideoElement) {
  Object.defineProperties(video, {
    readyState: { value: 2, configurable: true },
    duration: { value: 7 },
    videoWidth: { value: 1920 },
    videoHeight: { value: 1080 },
  });
  fireEvent.loadedMetadata(video);
  fireEvent.loadedData(video);
  fireEvent.seeked(video);
}
const media = {
  asset: { id: "video", kind: "video", duration_ms: 7000 },
  url: "https://media.example/video.mp4",
};
it("shares one decoded frame and revokes only the final lease", async () => {
  const a = acquireTimelineVideoFrame(media.url, 1000),
    b = acquireTimelineVideoFrame(media.url, 1000);
  await Promise.resolve();
  expect(videos).toHaveLength(1);
  ready(videos[0]);
  expect(videos[0].currentTime).toBe(1);
  await expect(a.promise).resolves.toBe("blob:frame");
  await expect(b.promise).resolves.toBe("blob:frame");
  expect(draw).toHaveBeenCalledTimes(1);
  expect(draw.mock.calls[0].slice(1)).toEqual([0, 0, 256, 144]);
  a.release();
  expect(revoke).not.toHaveBeenCalled();
  b.release();
  expect(revoke).toHaveBeenCalledWith("blob:frame");
  expect(videos[0].hasAttribute("src")).toBe(false);
});
it("repeats a bounded frame in StrictMode and captures a changed source inpoint", async () => {
  const view = render(
    <StrictMode>
      <TimelineThumbnail media={media} kind="video" strip />
    </StrictMode>,
  );
  await waitFor(() => expect(videos).toHaveLength(1));
  await act(async () => ready(videos[0]));
  expect(view.container.querySelector("video")).toBeNull();
  expect(
    view.container.querySelector<HTMLElement>("[data-thumbnail-strip]")?.style
      .backgroundRepeat,
  ).toBe("repeat-x");
  view.rerender(
    <StrictMode>
      <TimelineThumbnail media={media} kind="video" strip startMS={2000} />
    </StrictMode>,
  );
  await waitFor(() => expect(videos).toHaveLength(2));
  await act(async () => ready(videos[1]));
  expect(videos[1].currentTime).toBe(2);
  expect(draw).toHaveBeenCalledTimes(2);
  expect(revoke).toHaveBeenCalledTimes(1);
});
it("falls back to normal video when canvas extraction is forbidden", async () => {
  draw.mockImplementation(() => {
    throw new DOMException("tainted", "SecurityError");
  });
  const view = render(
    <TimelineThumbnail media={media} kind="video" strip startMS={1000} />,
  );
  await waitFor(() => expect(videos).toHaveLength(1));
  await act(async () => ready(videos[0]));
  const fallback = view.container.querySelector("video")!;
  expect(fallback.getAttribute("src")).toBe(media.url);
  expect(fallback.hasAttribute("crossorigin")).toBe(false);
  ready(fallback);
  expect(fallback.currentTime).toBe(1);
  expect(revoke).not.toHaveBeenCalled();
});
it("bounds concurrent decoding and cancels source work on final release", async () => {
  const leases = [0, 1, 2].map((n) =>
    acquireTimelineVideoFrame(`${media.url}?${n}`, 0),
  );
  const outcomes = Promise.allSettled(leases.map((lease) => lease.promise));
  await Promise.resolve();
  expect(videos).toHaveLength(2);
  leases[0].release();
  await waitFor(() => expect(videos).toHaveLength(3));
  expect(videos[0].hasAttribute("src")).toBe(false);
  leases[1].release();
  leases[2].release();
  expect(
    (await outcomes).every((outcome) => outcome.status === "rejected"),
  ).toBe(true);
});
it("caps active frame entries at 64 and retries a failed source with a fresh decoder", async () => {
  const leases = Array.from({ length: 65 }, (_, n) =>
    acquireTimelineVideoFrame(`${media.url}?capacity=${n}`, 0),
  );
  const outcomes = Promise.allSettled(leases.map((lease) => lease.promise));
  await expect(leases[64].promise).rejects.toThrow("Thumbnail capacity");
  leases.forEach((lease) => lease.release());
  expect(
    (await outcomes).every((outcome) => outcome.status === "rejected"),
  ).toBe(true);
  const failed = acquireTimelineVideoFrame(media.url, 0);
  const rejection = expect(failed.promise).rejects.toThrow("unavailable");
  await Promise.resolve();
  fireEvent.error(videos.at(-1)!);
  await rejection;
  failed.release();
  const retry = acquireTimelineVideoFrame(media.url, 0);
  await Promise.resolve();
  ready(videos.at(-1)!);
  await expect(retry.promise).resolves.toBe("blob:frame");
  retry.release();
});

const decoder = {
  dispose: mockFn(),
  track: mockFn(),
  frames: mockFn(),
};

jest.doMock("mediabunny", () => ({
  ALL_FORMATS: [],
  UrlSource: class {},
  Input: class {
    getPrimaryVideoTrack = decoder.track;
    dispose = decoder.dispose;
  },
  CanvasSink: class {
    canvasesAtTimestamps = decoder.frames;
  },
}));

function webcodecs() {
  stubGlobal("VideoDecoder", class {});
  decoder.dispose.mockClear();
  decoder.track.mockReset().mockResolvedValue({
    canDecode: async () => true,
    getFirstTimestamp: async () => 0,
  });
  decoder.frames.mockReset().mockImplementation(async function* (
    times: number[],
  ) {
    for (const timestamp of times) yield { canvas: { timestamp } };
  });
}

it("samples the visible source interval only, shares a strip and retires it on final release", async () => {
  webcodecs();
  const params = { durationMS: 1500, samples: 3 };
  const a = acquireTimelineVideoFrame(media.url, 2000, params);
  const b = acquireTimelineVideoFrame(media.url, 2000, params);
  await expect(a.promise).resolves.toBe("blob:frame");
  expect(a.frameCount()).toBe(3);
  expect(decoder.frames).toHaveBeenCalledTimes(1);
  expect(decoder.frames).toHaveBeenCalledWith([2, 2.5, 3]);
  expect(draw.mock.calls.map((call) => call.slice(0, 2))).toEqual([
    [{ timestamp: 2 }, 0],
    [{ timestamp: 2.5 }, 144],
    [{ timestamp: 3 }, 288],
  ]);
  expect(videos).toHaveLength(0);
  expect(decoder.dispose).toHaveBeenCalledTimes(1);
  a.release();
  expect(revoke).not.toHaveBeenCalled();
  b.release();
  expect(revoke).toHaveBeenCalledTimes(1);
});

it("limits a wide strip to twelve frames and clears every cell as soon as access expires", async () => {
  webcodecs();
  const abort = new AbortController();
  const view = render(
    <TimelineThumbnail
      media={{ ...media, signal: abort.signal }}
      kind="video"
      strip
      startMS={500}
      durationMS={6000}
      width={6000}
    />,
  );
  const sheets = () =>
    Array.from(
      view.container.querySelectorAll<HTMLElement>(
        '[data-thumbnail-strip="sampled-frames"] > span > span',
      ),
    );
  await waitFor(() => expect(sheets()).toHaveLength(12));
  expect(
    sheets().every((el) => el.style.backgroundImage.includes("blob:frame")),
  ).toBe(true);
  expect(decoder.frames).toHaveBeenCalledWith(
    Array.from({ length: 12 }, (_, i) => (i + 1) / 2),
  );
  abort.abort();
  expect(sheets().every((el) => !el.style.backgroundImage)).toBe(true);
  expect(revoke).toHaveBeenCalledTimes(1);
});

it("falls back to an authorized video element if the video decoder rejects the codec", async () => {
  webcodecs();
  decoder.track.mockResolvedValueOnce(null);
  const lease = acquireTimelineVideoFrame(media.url, 2500, {
    durationMS: 1500,
    samples: 3,
  });
  try {
    await waitFor(() => expect(videos).toHaveLength(1));
    ready(videos[0]);
    await expect(lease.promise).resolves.toBe("blob:frame");
    expect(videos[0].currentTime).toBe(2.5);
    expect(lease.frameCount()).toBe(1);
    expect(decoder.dispose).toHaveBeenCalledTimes(1);
  } finally {
    lease.release();
  }
});

it("cancels a stalled sampled strip without starting the fallback decoder", async () => {
  webcodecs();
  decoder.track.mockImplementationOnce(() => new Promise(() => {}));
  const lease = acquireTimelineVideoFrame(media.url, 0, {
    durationMS: 2000,
    samples: 3,
  });
  const cancelled = expect(lease.promise).rejects.toBeDefined();
  await waitFor(() => expect(decoder.track).toHaveBeenCalledTimes(1));
  lease.release();
  await cancelled;
  expect(decoder.dispose).toHaveBeenCalledTimes(1);
  expect(videos).toHaveLength(0);
});
