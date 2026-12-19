const fail = (code: string): Error => Object.assign(new Error(code), {code});

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

const compareCodePoints = (a: string, b: string): number => {
  // Equal code points occupy the same number of UTF-16 units. Stop at the
  // first difference without allocating two arrays for every key comparison.
  for (let i = 0; i < a.length && i < b.length;) {
    const left = a.codePointAt(i)!;
    const right = b.codePointAt(i)!;
    if (left !== right) return left - right;
    i += left > 0xffff ? 2 : 1;
  }
  return a.length - b.length;
};

/** Fast path for unchanged JSON subtrees. Non-JSON or omitted DTO values
 * fall through to the caller's normal validation and comparison. */
export function sameJson(a: unknown, b: unknown): boolean {
  if (a === null || typeof a === 'string' || typeof a === 'boolean') {
    return a === b;
  }
  if (typeof a === 'number') return Number.isFinite(a) && a === b;
  if (Array.isArray(a)) {
    if (!Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
      if (!sameJson(a[i], b[i])) return false;
    }
    return true;
  }
  if (!isRecord(a) || !isRecord(b)) return false;
  const keys = Object.keys(a);
  if (keys.length !== Object.keys(b).length) return false;
  for (const key of keys) {
    if (!Object.hasOwn(b, key) || !sameJson(a[key], b[key])) return false;
  }
  return true;
}

/** Canonical JSON representation with code-point sorted keys and expanded decimals. */
export function canonicalJson(value: unknown): string {
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw fail('INVALID_JSON_NUMBER');
    if (value === 0) return '0';
    const text = String(value);
    if (!/[eE]/.test(text)) return text;
    const negative = value < 0;
    const [mantissa = '', exponent] = text.replace(/^-/, '').split(/[eE]/);
    const [integer = '', fraction = ''] = mantissa.split('.');
    const digits = integer + fraction;
    const point = integer.length + Number(exponent);
    const expanded =
      point <= 0
        ? '0.' + '0'.repeat(-point) + digits
        : point >= digits.length
          ? digits + '0'.repeat(point - digits.length)
          : digits.slice(0, point) + '.' + digits.slice(point);
    return (negative ? '-' : '') + expanded;
  }
  if (Array.isArray(value)) {
    return '[' + value.map(canonicalJson).join(',') + ']';
  }
  if (isRecord(value)) {
    return (
      '{' +
      Object.keys(value)
        .sort(compareCodePoints)
        .map(key => JSON.stringify(key) + ':' + canonicalJson(value[key]))
        .join(',') +
      '}'
    );
  }
  if (
    value === null ||
    typeof value === 'string' ||
    typeof value === 'boolean'
  ) {
    return JSON.stringify(value);
  }
  throw fail('INVALID_JSON_VALUE');
}

export function modelIdentity(value: unknown): string {
  if (
    typeof value === 'string' &&
    /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(value) &&
    value !== '00000000-0000-0000-0000-000000000000'
  ) {
    return value;
  }
  throw fail('INVALID_MODEL_IDENTITY');
}

export function canonicalGraphJson(graph: unknown): string {
  const copy = structuredClone(graph);
  if (isRecord(copy) && Array.isArray(copy.nodes)) {
    for (const node of copy.nodes) {
      if (!isRecord(node) || !isRecord(node.parameters)) continue;
      const selection = node.parameters.modelSelection;
      if (isRecord(selection)) {
        selection.connectionId = modelIdentity(selection.connectionId);
      }
    }
  }
  return canonicalJson(copy);
}
