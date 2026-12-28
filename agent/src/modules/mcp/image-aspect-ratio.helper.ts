import type {SingleImageLimit} from '@/modules/tool-calling/media-turn.policy.js';

// Pixel-only models expose a finite catalog of sizes. Only use a size from
// that catalog, and never send a second, synthetic ratio to the provider.
export function pixelRatio(size: unknown) {
  const match =
    typeof size === 'string' && /^([1-9]\d{1,4})x([1-9]\d{1,4})$/.exec(size);
  if (!match) return;
  const width = Number(match[1]),
    height = Number(match[2]);
  let a = width,
    b = height;
  while (b) [a, b] = [b, a % b];
  return `${width / a}:${height / a}`;
}

export function imageFrame(params: Record<string, unknown>) {
  const pixels = pixelRatio(params.size);
  const ratio = params.aspect_ratio ?? params.ratio;
  if (
    ('aspect_ratio' in params && 'ratio' in params) ||
    (pixels && ratio !== undefined && pixels !== ratio)
  )
    throw new Error('画幅与本轮要求不符，请按已确认的画幅报价。');
  return ratio ?? pixels;
}

export function frameField(params: Record<string, unknown>) {
  return Object.hasOwn(params, 'aspect_ratio')
    ? 'aspect_ratio'
    : Object.hasOwn(params, 'ratio')
      ? 'ratio'
      : 'size';
}
export function matchesFrame(frame: SingleImageLimit, value: unknown) {
  if (frame.conflict) return false;
  if (frame.ratio) return value === frame.ratio;
  if (!frame.orientation) return true;
  if (typeof value !== 'string' || !/^([1-9]\d*):([1-9]\d*)$/.test(value))
    return false;
  const [w, h] = value.split(':').map(Number);
  return frame.orientation === 'portrait' ? w! < h! : w! > h!;
}
