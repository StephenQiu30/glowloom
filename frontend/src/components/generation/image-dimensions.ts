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
