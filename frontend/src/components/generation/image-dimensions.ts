export const compositionRatios = [
  "9:16",
  "16:9",
  "21:9",
  "3:4",
  "4:3",
  "1:1",
] as const;
export function tieredImageSize(options?: readonly (string | number)[]) {
  return !!options?.includes("1K") && options.some((v) => !!imageDimensions(v));
}
export function imageDimensions(value: string | number) {
  return typeof value === "string"
    ? value.match(/^([1-9]\d*)\s*[x×]\s*([1-9]\d*)$/i)
    : null;
}

export function generationImageSizeRatio(value: string | number) {
  const dimensions = imageDimensions(value);
  if (!dimensions) return "";
  const width = Number(dimensions[1]);
  const height = Number(dimensions[2]);
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height)) return "";
  let divisor = width;
  let remainder = height;
  while (remainder !== 0) {
    [divisor, remainder] = [remainder, divisor % remainder];
  }
  return `${width / divisor}:${height / divisor}`;
}
