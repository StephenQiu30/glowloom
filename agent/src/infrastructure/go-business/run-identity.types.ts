export interface RunIdentityHeaders {
  actorId: string;
  orgId: string;
  scopeId: string;
  projectId: string;
  sessionId?: string;
  runId?: string;
  traceparent?: string;
}
