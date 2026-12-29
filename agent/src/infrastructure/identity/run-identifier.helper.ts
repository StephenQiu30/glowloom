import {createHash} from 'node:crypto';
import {z} from 'zod';

export const canvasImageStageId = (runId: string) =>
  runIdentifier(runId, 'canvas:image:stage:v1');

/** Use one namespace for both dispatch and read-only receipt matching. */
export function piStepIdentity(
  runId: string,
  step: number,
  binding: {resumeId?: string; delegationId?: string},
) {
  const scope = binding.resumeId
    ? 'resume:' + binding.resumeId + ':'
    : binding.delegationId
      ? 'delegate:' +
        createHash('sha256')
          .update(binding.delegationId)
          .digest('hex')
          .slice(0, 32) +
        ':'
      : '';
  return {
    requestLabel: `pi:${scope}step:${step}`,
    idempotencyKey: `pi-run/${runId}/${scope}step/${step}`,
  };
}

/** Derives a stable child identity for persisted runs, submissions and approval receipts. */
export function runIdentifier(namespace: string, label: string): string {
  const uuid = z.uuid().parse(namespace);
  const bytes = createHash('sha1')
    .update(Buffer.from(uuid.replaceAll('-', ''), 'hex'))
    .update(label)
    .digest()
    .subarray(0, 16);
  bytes.writeUInt8((bytes.readUInt8(6) & 0x0f) | 0x50, 6);
  bytes.writeUInt8((bytes.readUInt8(8) & 0x3f) | 0x80, 8);
  const hex = bytes.toString('hex');
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    hex.slice(12, 16),
    hex.slice(16, 20),
    hex.slice(20),
  ].join('-');
}
