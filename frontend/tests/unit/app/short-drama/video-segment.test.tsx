import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, jest } from "@jest/globals";
import {
  VideoSegmentFields,
  type SegmentIntent,
} from "@/app/short-drama/video-segment";
import { segmentMatchesDraft } from "@/components/conversations/conversation-state";

const source = {
  id: "294c5149-5261-4c6a-932b-322461bddb4c",
  kind: "video",
  revision: 7,
  duration_ms: 8821,
};
afterEach(cleanup);
it("keeps the original video version and exact half-open interval in an unsent draft", () => {
  const onPrepare = jest.fn<(intent: SegmentIntent) => void>();
  render(
    <VideoSegmentFields
      source={source}
      market="日本"
      style="胶片"
      onPrepare={onPrepare}
      disabled={false}
      hasDraft={false}
    />,
  );
  fireEvent.click(screen.getByText("核对原片段"));
  const set = (name: string, value: string) =>
    fireEvent.change(screen.getByLabelText(name), { target: { value } });
  const prepare = screen.getByText("带入助手");
  set("原片集序", "2");
  set("起点（秒）", "1.121");
  for (const value of ["", "0", "1.122", "8.822", "1.12345"]) {
    set("终点（秒）", value);
    fireEvent.click(prepare);
  }
  expect(onPrepare).not.toHaveBeenCalled();
  set("终点（秒）", "3.999");
  fireEvent.click(prepare);
  expect(onPrepare).toHaveBeenCalledTimes(1);
  const { segment, draft } = onPrepare.mock.calls[0]![0];
  expect(segment).toEqual({
    asset_id: source.id,
    revision: 7,
    start_ms: 1121,
    end_ms: 3999,
    episode: 2,
  });
  expect(JSON.stringify(draft.document)).toContain("日本");
  expect(JSON.stringify(draft.document)).toContain("胶片");
  expect(segmentMatchesDraft(segment, draft)).toBe(true);
  expect(segmentMatchesDraft({ ...segment, revision: 8 }, draft)).toBe(false);
  expect(segmentMatchesDraft(segment, { ...draft, references: [] })).toBe(
    false,
  );
  expect(
    segmentMatchesDraft(segment, {
      ...draft,
      references: draft.references.concat(draft.references),
    }),
  ).toBe(false);
});
it("preserves an existing unsent assistant draft", () => {
  const onPrepare = jest.fn<() => void>();
  render(
    <VideoSegmentFields
      source={source}
      market="原片语言"
      style=""
      onPrepare={onPrepare}
      disabled={false}
      hasDraft
    />,
  );
  fireEvent.click(screen.getByText("核对原片段"));
  fireEvent.click(screen.getByText("带入助手"));
  expect(onPrepare).not.toHaveBeenCalled();
});
