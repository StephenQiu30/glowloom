const CHINESE_DIGITS: Readonly<Record<string, number>> = {
  零: 0,
  〇: 0,
  一: 1,
  二: 2,
  两: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
  七: 7,
  八: 8,
  九: 9,
};

const ENGLISH_NUMBERS: Readonly<Record<string, number>> = {
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  eleven: 11,
  twelve: 12,
  thirteen: 13,
  fourteen: 14,
  fifteen: 15,
  sixteen: 16,
  seventeen: 17,
  eighteen: 18,
  nineteen: 19,
  twenty: 20,
};

/**
 * Parses a positive integer from Arabic digits, common English number words
 * (one..twenty), or Chinese numerals (1..999, including 百/十/零/两).
 * Returns -1 when the input is not a recognized positive integer token.
 */
export function positiveNumber(raw: string): number {
  const value = raw.trim();
  if (!value) return -1;
  if (/^\d+$/u.test(value)) {
    const parsed = Number(value);
    return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : -1;
  }
  const lower = value.toLowerCase();
  if (Object.hasOwn(ENGLISH_NUMBERS, lower)) {
    return ENGLISH_NUMBERS[lower]!;
  }
  if (value.length === 1 && Object.hasOwn(CHINESE_DIGITS, value)) {
    const single = CHINESE_DIGITS[value]!;
    return single > 0 ? single : -1;
  }
  const zh =
    /^(?:([一二两三四五六七八九])?百)?(?:([零〇])?([一二两三四五六七八九])?十)?(?:([零〇])?([一二两三四五六七八九]))?$/u.exec(
      value,
    );
  if (!zh) return -1;
  const hasHundred = value.includes('百');
  const hasTen = value.includes('十');
  const hundreds = hasHundred ? (zh[1] ? CHINESE_DIGITS[zh[1]]! : 1) : 0;
  const tens = hasTen ? (zh[3] ? CHINESE_DIGITS[zh[3]]! : 1) : 0;
  const ones = zh[5] ? CHINESE_DIGITS[zh[5]]! : 0;
  if (!hasHundred && !hasTen) return -1;
  const total = hundreds * 100 + tens * 10 + ones;
  return total > 0 ? total : -1;
}
