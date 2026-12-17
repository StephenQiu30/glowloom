const fail = (code: string): Error => Object.assign(new Error(code), {code});

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

const compareCodePoints = (a: string, b: string): number => {
  const left = Array.from(a, c => c.codePointAt(0)!);
  const right = Array.from(b, c => c.codePointAt(0)!);
  for (const [index, codePoint] of left.entries()) {
    const other = right[index];
    if (other === undefined) break;
    if (codePoint !== other) return codePoint - other;
  }
  return left.length - right.length;
};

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
