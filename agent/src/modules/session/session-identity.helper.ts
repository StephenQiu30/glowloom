import {createHash} from 'node:crypto';
import type {Identity} from '@/modules/session/session.types.js';

export function sessionScope(identity: Identity) {
  return {
    actorId: identity.actorId,
    orgId: identity.orgId ?? identity.actorId,
    scopeId: identity.scopeId ?? identity.projectId,
    projectId: identity.projectId,
  };
}

export function asRecord(value: unknown): Record<string, unknown> {
  if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return {};
}

export function hashContent(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}
