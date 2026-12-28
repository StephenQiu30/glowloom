export function positiveNumber(value: string) {
  if (/^\d+$/u.test(value)) return Number(value);
  if (value === '两') return 2;
  const digits = ' 一二三四五六七八九';
  const tens = /^([一二三四五六七八九]?)十([一二三四五六七八九]?)$/u.exec(
    value,
  );
  if (tens)
    return (
      10 * (tens[1] ? digits.indexOf(tens[1]) : 1) +
      (tens[2] ? digits.indexOf(tens[2]) : 0)
    );
  return value.length === 1 ? digits.indexOf(value) : -1;
}
