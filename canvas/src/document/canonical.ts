declare global {
  interface JSON {
    rawJSON(text: string): {readonly rawJSON: string};
    isRawJSON(value: unknown): value is {readonly rawJSON: string};
  }
}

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

/** Same canonical JSON contract as Java CanvasGraphCanonicalizer. */
export function canonicalJson(value: unknown): string {
  if (JSON.isRawJSON(value)) return value.rawJSON;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new Error('INVALID_JSON_NUMBER');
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
  throw new Error('INVALID_JSON_VALUE');
}

export function modelIdentity(value: unknown): string {
  if (
    typeof value === 'string' &&
    /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(value) &&
    value !== '00000000-0000-0000-0000-000000000000'
  ) {
    return value;
  }
  if (
    typeof value !== 'string' ||
    !/^[1-9][0-9]{0,18}$/.test(value) ||
    BigInt(value) > 9223372036854775807n
  ) {
    throw new Error('INVALID_MODEL_IDENTITY');
  }
  return value;
}

/** Typed Java Long identity is a string in the shared model, a numeric token in persisted v2 JSON. */
export function canonicalGraphJson(graph: unknown): string {
  const copy = structuredClone(graph);
  if (isRecord(copy) && Array.isArray(copy.nodes)) {
    for (const node of copy.nodes) {
      if (!isRecord(node) || !isRecord(node.parameters)) continue;
      const selection = node.parameters.modelSelection;
      if (isRecord(selection)) {
        const id = modelIdentity(selection.connectionId);
        selection.connectionId = /^\d+$/.test(id) ? JSON.rawJSON(id) : id;
      }
    }
  }
  return canonicalJson(copy);
}

function decimalLiteral(text: string): string {
  const match = /^(-?)(\d+)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/.exec(text);
  const [, sign, integer, fraction = '', exponent = '0'] = match ?? [];
  if (integer === undefined) throw new Error('UNREPRESENTABLE_NUMBER');
  const digits = integer + fraction;
  const point = integer.length + Number(exponent);
  if (Math.abs(point) > 1024 * 1024) throw new Error('UNREPRESENTABLE_NUMBER');
  let expanded =
    point <= 0
      ? '0.' + '0'.repeat(-point) + digits
      : point >= digits.length
        ? digits + '0'.repeat(point - digits.length)
        : digits.slice(0, point) + '.' + digits.slice(point);
  expanded = expanded.replace(/^0+(?=\d)/, '');
  if (expanded.includes('.')) {
    expanded = expanded.replace(/0+$/, '').replace(/\.$/, '');
  }
  return (sign && expanded !== '0' ? '-' : '') + expanded;
}

/** Parse authoritative stored JSON before IEEE-754 conversion; unknown precision loss blocks conversion. */
export function parseStoredGraph(input: string): unknown {
  const token = Symbol('number');
  type TokenBox = {[token]: string};
  const reviver = (
    _key: string,
    value: unknown,
    context?: {source?: string},
  ): unknown =>
    typeof value === 'number' && context?.source !== undefined
      ? {[token]: context.source}
      : value;
  const parsed: unknown = JSON.parse(
    input,
    reviver as (this: unknown, key: string, value: unknown) => unknown,
  );
  const isTokenBox = (value: unknown): value is TokenBox =>
    isRecord(value) && typeof (value as TokenBox)[token] === 'string';

  if (isRecord(parsed) && Array.isArray(parsed.nodes)) {
    for (const node of parsed.nodes) {
      if (!isRecord(node) || !isRecord(node.parameters)) continue;
      const selection = node.parameters.modelSelection;
      if (isRecord(selection)) {
        const raw = selection.connectionId;
        selection.connectionId = modelIdentity(
          isTokenBox(raw) ? raw[token] : raw,
        );
      }
    }
  }

  const convert = (value: unknown): unknown => {
    if (isTokenBox(value)) {
      const sourceText = value[token];
      const num = Number(sourceText);
      if (
        !Number.isFinite(num) ||
        decimalLiteral(sourceText) !== canonicalJson(num)
      ) {
        throw new Error('UNREPRESENTABLE_NUMBER');
      }
      return num;
    }
    if (Array.isArray(value)) return value.map(convert);
    if (isRecord(value)) {
      return Object.fromEntries(
        Object.entries(value).map(([key, item]) => [key, convert(item)]),
      );
    }
    return value;
  };
  return convert(parsed);
}
