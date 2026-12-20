import {describe, expect, it, jest} from '@jest/globals';
import {bindSegmentReview} from '../src/modules/mcp/video-segment.helper.js';
import {studioContext} from '../src/modules/skill/skill-domains.loader.js';
const id = '294c5149-5261-4c6a-932b-322461bddb4c';
const segment = {
  asset_id: id,
  revision: 2,
  episode: 2,
  start_ms: 1000,
  end_ms: 2000,
};
const pin = {sourceId: id, sourceVersion: '2', mediaKind: 'video'};
const signal = new AbortController().signal;
const result = (times: number[]) => ({
  content: [
    {
      type: 'text',
      text: JSON.stringify({
        status: 'completed',
        result: {
          asset_id: id,
          revision: 2,
          media_kind: 'video',
          sha256: 'a'.repeat(64),
          frame_times_ms: times,
          content: [1, 2, 3].map(() => ({
            type: 'image',
            mimeType: 'image/jpeg',
            data: '/9j/',
          })),
        },
      }),
    },
  ],
});
describe('selected source segment', () => {
  it('attaches only the three validated samples and grants the model no tools', async () => {
    const execute = jest.fn<
      (request: unknown, context: unknown) => Promise<unknown>
    >(async () => result([1100, 1500, 1900]));
    const bound = bindSegmentReview(segment, [pin], {execute}, id, signal);
    expect(bound.tools).toEqual({});
    expect(await bound.review?.()).toHaveLength(3);
    expect(execute.mock.calls[0]?.[0]).toEqual({
      asset_id: id,
      revision: 2,
      media_kind: 'video',
    });
  });
  it('fails closed on version, position and pin-count mismatches', async () => {
    const execute = jest.fn(async () => result([0, 1500, 3000]));
    for (const pins of [[], [pin, pin], [{...pin, sourceVersion: '3'}]])
      expect(
        bindSegmentReview(segment, pins, {execute}, id, signal).clarification,
      ).toBeTruthy();
    expect(execute).not.toHaveBeenCalled();
    expect(
      await bindSegmentReview(segment, [pin], {execute}, id, signal).review?.(),
    ).toBeUndefined();
  });
  it('rejects an inverted, fractional, extended or mixed interval', () => {
    expect(studioContext.safeParse({source_segment: segment}).success).toBe(
      true,
    );
    for (const extra of [
      {start_ms: 1999},
      {end_ms: 300001},
      {start_ms: 1.5},
      {episode: 0},
      {inspect_audio: true},
    ])
      expect(
        studioContext.safeParse({source_segment: {...segment, ...extra}})
          .success,
      ).toBe(false);
    expect(
      studioContext.safeParse({source_segment: segment, episode_id: id})
        .success,
    ).toBe(false);
  });
});
