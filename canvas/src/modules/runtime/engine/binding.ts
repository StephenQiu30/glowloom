import type {ServiceDocument} from '../../../../types/service-document.js';
import {RuntimeError} from '../../../common/errors/runtime.errors.js';
import {digest} from './admission.js';

const UUID_PATTERN = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
const DECIMAL_PATTERN = /^(0|[1-9][0-9]{0,18})$/;

export const runtimeFail = (code: string): RuntimeError =>
  new RuntimeError(code, true);

export type JsonRecord = Record<string, unknown>;

export interface DocumentEntry extends JsonRecord {
  id: string;
}

export interface RuntimeDocument extends ServiceDocument {
  nodes: DocumentEntry[];
  edges: DocumentEntry[];
}

export interface RuntimeRequest extends JsonRecord {
  documentId: string;
  epoch: string;
  writerTerm: string;
  commitSeq: string;
  document: RuntimeDocument;
}

// The transport carries the binary as base64 together with its public projection.
// Reserve 1 MiB for bindings and control envelopes.
export function requireSnapshotCapacity(
  state: Uint8Array,
  projection: unknown,
  extraBase64Bytes = 0,
): void {
  if (
    state.byteLength > 8 * 1024 * 1024 ||
    Math.ceil(state.byteLength / 3) * 4 +
      Buffer.byteLength(JSON.stringify(projection)) +
      extraBase64Bytes >
      15 * 1024 * 1024
  ) {
    throw runtimeFail('STATE_TOO_LARGE');
  }
}

export function allocateServerClientId(
  seed: string,
  knownClients: ReadonlyMap<number, number>,
): number {
  const limit = 2n ** 53n - 1n;
  let id = (BigInt('0x' + digest(seed).slice(0, 14)) % limit) + 1n;
  for (let attempt = 0; knownClients.has(Number(id)); attempt++) {
    if (attempt >= 64) throw runtimeFail('CLIENT_IDENTITY_BUDGET');
    id = (id % limit) + 1n;
  }
  return Number(id);
}

export function decodeBinary(value: unknown, limit: number): Buffer {
  if (
    typeof value !== 'string' ||
    value.length > Math.ceil(limit / 3) * 4 ||
    /[^A-Za-z0-9+/=]/.test(value)
  ) {
    throw runtimeFail('INVALID_UPDATE');
  }
  const bytes = Buffer.from(value, 'base64');
  if (bytes.length > limit || bytes.toString('base64') !== value) {
    throw runtimeFail('INVALID_UPDATE');
  }
  return bytes;
}

export function isRecord(value: unknown): value is JsonRecord {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function isDocumentEntry(value: unknown): value is DocumentEntry {
  return isRecord(value) && typeof value.id === 'string';
}

export function isDocumentList(value: unknown): value is DocumentEntry[] {
  return Array.isArray(value) && value.every(isDocumentEntry);
}

export function isRuntimeDocument(value: unknown): value is RuntimeDocument {
  return (
    isDocumentEntry(value) &&
    typeof value.name === 'string' &&
    typeof value.project_id === 'string' &&
    value.schema_version === 1 &&
    value.operation_version === 1 &&
    isDocumentList(value.nodes) &&
    isDocumentList(value.edges)
  );
}

export function isUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID_PATTERN.test(value);
}

export function isDecimal(value: unknown): value is string {
  return typeof value === 'string' && DECIMAL_PATTERN.test(value);
}

export function validateBinding(
  request: unknown,
): asserts request is RuntimeRequest {
  if (
    !isRecord(request) ||
    !isUuid(request.documentId) ||
    !isUuid(request.epoch) ||
    !isDecimal(request.writerTerm) ||
    !isDecimal(request.commitSeq) ||
    !isDocumentEntry(request.document) ||
    request.document.id !== request.documentId
  ) {
    throw runtimeFail('INVALID_BINDING');
  }
  if (!isRuntimeDocument(request.document)) {
    throw runtimeFail('UNSUPPORTED_SERVICE_DOCUMENT');
  }
}
