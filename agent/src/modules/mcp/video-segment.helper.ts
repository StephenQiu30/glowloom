import {runIdentifier} from '@/infrastructure/identity/run-identifier.helper.js';
import {referenceResult} from '@/modules/tool-calling/reference-content.helper.js';
import {type DomainSnapshot} from '@/modules/skill/skill-domains.loader.js';
import {
  executable,
  matchesPinnedSource,
  type BoundImage,
} from '@/modules/mcp/media-result-reference.helper.js';

type VideoSegment = NonNullable<
  NonNullable<DomainSnapshot['studioContext']>['source_segment']
>;

// A segment is a read-only host action. Go supplies the sampling times and
// verifies the original. The model cannot substitute another file or interval.
export function bindSegmentReview(
  segment: VideoSegment,
  pins: unknown,
  read: unknown,
  runId: string,
  signal: AbortSignal,
): BoundImage {
  const request = {
    asset_id: segment.asset_id,
    revision: segment.revision,
    media_kind: 'video',
  };
  const fail = '原片段已变化或无法核对，请重新选择。';
  if (
    !Array.isArray(pins) ||
    pins.length !== 1 ||
    !matchesPinnedSource(pins, request) ||
    !executable(read)
  )
    return {tools: {}, clarification: fail};
  const {start_ms: start, end_ms: end, episode} = segment;
  const targets = [1, 5, 9].map(
    n => start + Math.floor(((end - start) * n) / 10),
  );
  return {
    tools: {},
    context: `原片第${episode}集，选段 [${start}, ${end}) 毫秒。以下三帧依次为 ${targets.join('、')} 毫秒的请求取样。仅据此审阅，标注取样时间与待核实项。`,
    unavailable: fail,
    async review() {
      signal.throwIfAborted();
      const payload = await read.execute(request, {
        toolCallId: runIdentifier(runId, 'video-segment:review'),
        abortSignal: signal,
      });
      signal.throwIfAborted();
      const result = referenceResult(
        'media_reference_inspect',
        request,
        payload,
        targets,
      );
      if (!result || result.isError) return;
      return result.content.flatMap(p => (p.type === 'image' ? [p] : []));
    },
  };
}
