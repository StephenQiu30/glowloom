// A durable handoff ends this worker's turn without failing the active step.
export class PauseRequested extends Error {}
export class WaitingForCreator extends Error {}

export type AgentErrorCode =
  | 'invalid_request'
  | 'session_not_found'
  | 'run_not_found'
  | 'submission_not_found'
  | 'message_not_found'
  | 'revision_conflict'
  | 'idempotency_conflict'
  | 'run_already_active'
  | 'preference_limit_exceeded'
  | 'invalid_cursor'
  | 'shutting_down'
  | 'no_healthy_channel'
  | 'insufficient_funds'
  | 'rate_limited'
  | 'provider_pre_send_failed'
  | 'not_found'
  | 'conflict'
  | 'unauthorized'
  | 'forbidden'
  | 'unavailable'
  | 'interrupt_expired'
  | 'internal_error';

export class AgentError extends Error {
  readonly statusCode: number;

  constructor(
    readonly code: AgentErrorCode,
    message: string,
    statusCode?: number,
    options?: {cause?: unknown},
  ) {
    super(message, options);
    this.name = 'AgentError';
    this.statusCode = statusCode ?? defaultStatusForCode(code);
  }
}

function defaultStatusForCode(code: AgentErrorCode): number {
  switch (code) {
    case 'insufficient_funds':
      return 402;
    case 'rate_limited':
      return 429;
    case 'invalid_request':
    case 'invalid_cursor':
      return 422;
    case 'session_not_found':
    case 'run_not_found':
    case 'submission_not_found':
    case 'message_not_found':
    case 'not_found':
      return 404;
    case 'unauthorized':
      return 401;
    case 'revision_conflict':
    case 'idempotency_conflict':
    case 'run_already_active':
    case 'preference_limit_exceeded':
    case 'conflict':
    case 'interrupt_expired':
      return 409;
    case 'shutting_down':
    case 'no_healthy_channel':
    case 'provider_pre_send_failed':
      return 503;
    default:
      return 500;
  }
}
