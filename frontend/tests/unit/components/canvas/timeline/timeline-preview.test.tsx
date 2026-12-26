import { StrictMode } from "react";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { TimelinePreview } from "@/components/canvas-editor/timeline/timeline-preview.tsx";
import {
  emptyTimelineConfig,
  editTimeline,
} from "@/components/canvas-editor/timeline/timeline-model.ts";

import { afterEach, expect, it, jest } from "@jest/globals";

import { mockFn } from "../../../../test-mocks";

afterEach(() => {
  cleanup();
  jest.restoreAllMocks();
});
function fixture() {
  const asset: API.AssetSummary = {
    id: crypto.randomUUID(),
    kind: "video",
    duration_ms: 10000,
    width: 640,
    height: 480,
  };
  let timeline = editTimeline(emptyTimelineConfig(), {
    type: "add",
    assets: [{ asset }],
  });
  timeline = editTimeline(timeline, {
    type: "trim-left",
    id: timeline.clips[0].id,
    at: 2000,
  });
  timeline = editTimeline(timeline, {
    type: "clip",
    id: timeline.clips[0].id,
    patch: { volume: 0.5 },
  });
  timeline.aspect_ratio = "9:16";
  return {
    timeline,
    media: { [asset.id!]: { asset, url: "https://media.example/video.mp4" } },
    playhead: 2500,
    playing: true,
    muted: false,
    volume: 0.8,
    onError: mockFn(),
  };
}
it("seeks to the trimmed source offset, applies clip gain and track mute, and excludes hidden tracks", () => {
  const play = jest
    .spyOn(HTMLMediaElement.prototype, "play")
    .mockResolvedValue();
  jest.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
  const props = fixture();
  const { container, rerender } = render(<TimelinePreview {...props} />);
  const video = container.querySelector("video")!;
  expect(video.currentTime).toBe(4.5);
  expect(video.volume).toBeCloseTo(0.4);
  expect(play).toHaveBeenCalled();
  const muted = editTimeline(props.timeline, {
    type: "track",
    id: props.timeline.tracks[0].id,
    patch: { muted: true, locked: true },
  });
  rerender(<TimelinePreview {...props} timeline={muted} playing={false} />);
  expect(video.muted).toBe(true);
  expect(container.querySelector("video")).not.toBeNull();
  const hidden = editTimeline(muted, {
    type: "track",
    id: muted.tracks[0].id,
    patch: { visible: false },
  });
  rerender(<TimelinePreview {...props} timeline={hidden} />);
  expect(container.querySelector("video")).toBeNull();
});
it("shows an explicit portrait frame and only uses the observed 16:9 auto fallback while empty", () => {
  jest.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue();
  jest.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
  const props = fixture();
  const { getByLabelText, rerender } = render(<TimelinePreview {...props} />);
  expect(parseFloat(getByLabelText("时间线预览画面").style.aspectRatio)).toBe(
    1080 / 1920,
  );
  rerender(
    <TimelinePreview
      {...props}
      timeline={{ ...props.timeline, aspect_ratio: "auto" }}
    />,
  );
  expect(parseFloat(getByLabelText("时间线预览画面").style.aspectRatio)).toBe(
    640 / 480,
  );
  rerender(<TimelinePreview {...props} timeline={emptyTimelineConfig()} />);
  expect(parseFloat(getByLabelText("时间线预览画面").style.aspectRatio)).toBe(
    16 / 9,
  );
});

it("seeks every paused frame even when the movement is smaller than playback drift tolerance", () => {
  jest.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
  const props = { ...fixture(), playing: false };
  const { container, rerender } = render(<TimelinePreview {...props} />);
  const video = container.querySelector("video")!;
  const start = video.currentTime;
  rerender(<TimelinePreview {...props} playhead={props.playhead + 33} />);
  expect(video.currentTime).toBeCloseTo(start + 0.033);
});

it("restores the trimmed seek position after a media authorization URL refresh", () => {
  jest.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
  const props = { ...fixture(), playing: false };
  const { container, rerender } = render(<TimelinePreview {...props} />);
  const video = container.querySelector("video")!;
  video.currentTime = 0;
  const [id, source] = Object.entries(props.media)[0];
  rerender(
    <TimelinePreview
      {...props}
      media={{
        [id]: { ...source, url: "https://media.example/refreshed.mp4" },
      }}
    />,
  );
  expect(video.currentTime).toBe(4.5);
});

it("shows black after the visual track ends while independent audio continues", () => {
  jest.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
  const image: API.AssetSummary = {
    id: crypto.randomUUID(),
    kind: "image",
    width: 640,
    height: 480,
  };
  const audio: API.AssetSummary = {
    id: crypto.randomUUID(),
    kind: "audio",
    duration_ms: 7000,
  };
  const timeline = editTimeline(emptyTimelineConfig(), {
    type: "add",
    assets: [{ asset: image }, { asset: audio }],
  });
  const { container, queryByText, getByLabelText } = render(
    <TimelinePreview
      timeline={timeline}
      media={{
        [image.id!]: { asset: image, url: "https://media.example/image.png" },
        [audio.id!]: { asset: audio, url: "https://media.example/audio.mp3" },
      }}
      playhead={6000}
      playing={false}
      muted={false}
      volume={1}
      onError={mockFn()}
    />,
  );
  expect(container.querySelector("audio")).not.toBeNull();
  expect(queryByText("没有媒体可供预览")).toBeNull();
  expect(getByLabelText("时间线预览画面").className).toContain("bg-black");
});

it.each(["pause", "unmount"])(
  "ignores a stale play rejection after %s and pauses the media",
  async (action) => {
    let reject!: (reason: Error) => void;
    jest.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(
      () =>
        new Promise<void>((_, fail) => {
          reject = fail;
        }),
    );
    const pause = jest
      .spyOn(HTMLMediaElement.prototype, "pause")
      .mockImplementation(() => {});
    const props = fixture();
    const view = render(<TimelinePreview {...props} />);
    if (action === "pause")
      view.rerender(<TimelinePreview {...props} playing={false} />);
    else view.unmount();
    await act(async () => {
      reject(new Error("interrupted"));
    });
    expect(props.onError).not.toHaveBeenCalled();
    expect(pause).toHaveBeenCalled();
  },
);

it("does not issue duplicate play requests while the first start is pending", () => {
  const play = jest
    .spyOn(HTMLMediaElement.prototype, "play")
    .mockReturnValue(new Promise(() => {}));
  jest.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
  const props = fixture();
  const view = render(<TimelinePreview {...props} />);
  view.rerender(<TimelinePreview {...props} playhead={props.playhead + 33} />);
  view.rerender(<TimelinePreview {...props} playhead={props.playhead + 66} />);
  expect(play).toHaveBeenCalledTimes(1);
});

it("isolates a failed playing audio source without restarting it on every clock tick", () => {
  const play = jest
    .spyOn(HTMLMediaElement.prototype, "play")
    .mockResolvedValue();
  const pause = jest
    .spyOn(HTMLMediaElement.prototype, "pause")
    .mockImplementation(() => {});
  const audio = (): API.AssetSummary => ({
    id: crypto.randomUUID(),
    kind: "audio",
    duration_ms: 7000,
  });
  const first = audio(),
    second = audio();
  let timeline = editTimeline(emptyTimelineConfig(), {
    type: "add",
    assets: [{ asset: first }],
  });
  timeline = editTimeline(timeline, { type: "add-track", kind: "audio" });
  timeline = editTimeline(timeline, {
    type: "add",
    assets: [{ asset: second }],
    trackID: timeline.tracks.at(-1)!.id,
  });
  const props = {
    timeline,
    media: {
      [first.id!]: { asset: first, url: "https://media.example/one.mp3" },
      [second.id!]: { asset: second, url: "https://media.example/two.mp3" },
    },
    playhead: 1000,
    playing: true,
    muted: false,
    volume: 1,
    onError: mockFn(),
  };
  const view = render(<TimelinePreview {...props} />);
  const [bad, good] = Array.from(view.container.querySelectorAll("audio"));
  fireEvent.error(bad);
  const calls = play.mock.calls.length;
  view.rerender(<TimelinePreview {...props} playhead={1033} />);
  expect(play).toHaveBeenCalledTimes(calls);
  expect(view.container.contains(good)).toBe(true);
  expect(pause.mock.instances).not.toContain(good);
  expect(props.onError).toHaveBeenCalledTimes(1);
  expect(props.onError).toHaveBeenCalledWith(
    `无法播放：${timeline.clips[0].title}`,
    props.media[first.id!],
  );
});

it("retries a failed media element when the user reloads the same authorized URL", () => {
  const play = jest
    .spyOn(HTMLMediaElement.prototype, "play")
    .mockResolvedValue();
  jest.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
  const props = fixture();
  const view = render(<TimelinePreview {...props} />);
  fireEvent.error(view.container.querySelector("video")!);
  const count = play.mock.calls.length;
  const [id, source] = Object.entries(props.media)[0];
  view.rerender(
    <TimelinePreview
      {...props}
      media={{ [id]: { ...source, retryGeneration: 1 } }}
    />,
  );
  expect(play).toHaveBeenCalledTimes(count + 1);
});

it("combines preview volume, clip gain and fades while muting only the selected track", () => {
  jest.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue();
  jest.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
  const props = fixture();
  const audio: API.AssetSummary = {
    id: crypto.randomUUID(),
    kind: "audio",
    duration_ms: 7000,
  };
  let timeline = editTimeline(props.timeline, {
    type: "add",
    assets: [{ asset: audio }],
  });
  timeline = editTimeline(timeline, {
    type: "clip",
    id: timeline.clips[1].id,
    patch: { volume: 0.5, fade_in_ms: 2000 },
  });
  timeline = editTimeline(timeline, {
    type: "track",
    id: timeline.clips[0].track_id,
    patch: { muted: true },
  });
  const { container } = render(
    <TimelinePreview
      {...props}
      timeline={timeline}
      media={{
        ...props.media,
        [audio.id!]: { asset: audio, url: "https://media.example/audio.mp3" },
      }}
      playhead={1000}
      volume={0.8}
    />,
  );
  expect(container.querySelector("video")!.muted).toBe(true);
  expect(container.querySelector("audio")!.muted).toBe(false);
  expect(container.querySelector("audio")!.volume).toBeCloseTo(0.2);
});

it("retains media sources after StrictMode effect replay and pauses on real unmount", () => {
  jest.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue();
  const pause = jest
    .spyOn(HTMLMediaElement.prototype, "pause")
    .mockImplementation(() => {});
  const props = { ...fixture(), playing: false };
  const audio: API.AssetSummary = {
    id: crypto.randomUUID(),
    kind: "audio",
    duration_ms: 7000,
  };
  const timeline = editTimeline(props.timeline, {
    type: "add",
    assets: [{ asset: audio }],
  });
  const view = render(
    <StrictMode>
      <TimelinePreview
        {...props}
        timeline={timeline}
        media={{
          ...props.media,
          [audio.id!]: { asset: audio, url: "https://media.example/sound.mp3" },
        }}
      />
    </StrictMode>,
  );
  const video = view.container.querySelector("video")!,
    sound = view.container.querySelector("audio")!;
  expect(video.getAttribute("src")).toBe("https://media.example/video.mp4");
  expect(sound.getAttribute("src")).toBe("https://media.example/sound.mp3");
  pause.mockClear();
  view.unmount();
  expect(pause.mock.instances).toContain(video);
  expect(pause.mock.instances).toContain(sound);
});

it("授权退休时立即解除浏览器播放器的旧媒体源", () => {
  jest.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue();
  jest.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
  const load = jest
    .spyOn(HTMLMediaElement.prototype, "load")
    .mockImplementation(() => {});
  const { media, ...props } = fixture();
  const [id, source] = Object.entries(media)[0];
  const controller = new AbortController();
  const { container } = render(
    <StrictMode>
      <TimelinePreview
        {...props}
        media={{ [id]: { ...source, signal: controller.signal } }}
      />
    </StrictMode>,
  );
  const video = container.querySelector("video")!;
  expect(video.getAttribute("src")).toBe(source.url);
  load.mockClear();
  controller.abort();
  expect(video.getAttribute("src")).toBeNull();
  expect(load).toHaveBeenCalledTimes(1);
});

it("只在整条时间线终点保留末帧，内部切点显示下一段，真实间隙仍留空", () => {
  jest.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
  const props = { ...fixture(), playing: false };
  const a = props.timeline.clips[0];
  const b = {
    ...a,
    id: crypto.randomUUID(),
    start_ms: a.start_ms + a.duration_ms,
    source_start_ms: 0,
    duration_ms: 1000,
  };
  const timeline = { ...props.timeline, clips: [a, b] };
  const { container, rerender } = render(
    <TimelinePreview {...props} timeline={timeline} playhead={b.start_ms} />,
  );
  const current = () => container.querySelector("video");
  expect(current()?.currentTime).toBe(0);
  rerender(
    <TimelinePreview
      {...props}
      timeline={timeline}
      playhead={b.start_ms + 1000}
    />,
  );
  expect(current()?.currentTime).toBeCloseTo(0.999, 3);
  rerender(
    <TimelinePreview
      {...props}
      timeline={{
        ...timeline,
        clips: [a, { ...b, start_ms: b.start_ms + 400 }],
      }}
      playhead={b.start_ms}
    />,
  );
  expect(current()).toBeNull();
  rerender(
    <TimelinePreview {...props} playhead={a.start_ms + a.duration_ms} />,
  );
  expect(current()?.currentTime).toBeCloseTo(
    (a.source_start_ms + a.duration_ms - 1) / 1000,
    3,
  );
});

it("预览合并不同文字轨、保留换行，并按所选输出短边缩放", () => {
  jest.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
  const props = fixture();
  const timeline = editTimeline(props.timeline, {
    type: "captions",
    entries: [{ from: 2000, to: 3200, text: "先投递\n再下班" }],
  });
  const cue = timeline.clips.find((c) => c.kind === "subtitle")!;
  const track = {
    ...timeline.tracks[1],
    id: crypto.randomUUID(),
    kind: "text",
    label: "地点",
  };
  timeline.tracks.push(track);
  timeline.clips.unshift({
    ...cue,
    id: crypto.randomUUID(),
    track_id: track.id,
    kind: "text",
    text: "雨夜邮局",
  });
  timeline.subtitle_style = {
    position: "center",
    font_size: 36,
    color: timeline.subtitle_style.color,
  };
  const display = (resolution: number) => (
    <TimelinePreview
      {...props}
      timeline={timeline}
      resolution={resolution}
      playing={false}
    />
  );
  const { getByLabelText, rerender } = render(display(720));
  const preview = getByLabelText("时间线预览画面");
  const caption = () => preview.firstElementChild as HTMLElement;
  expect(preview.textContent).toBe("先投递\n再下班\n雨夜邮局");
  expect(caption().style.transform).toBe("translateY(-50%)");
  expect(caption().style.fontSize).toBe("5cqmin");
  track.visible = false;
  rerender(display(1440));
  expect(preview.textContent).toBe("先投递\n再下班");
  expect(caption().style.fontSize).toBe("2.5cqmin");
});
