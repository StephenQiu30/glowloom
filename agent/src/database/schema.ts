export type RunStatus =
  | 'queued'
  | 'running'
  | 'waiting_approval'
  | 'completed'
  | 'failed'
  | 'cancelled';

export type GatewayDispatchStatus =
  'admitted' | 'dispatching' | 'succeeded' | 'failed' | 'unknown' | 'cancelled';

export type GatewaySettlementStatus =
  'pending' | 'settled' | 'reconciliation_required';

export type GatewayAttemptStatus =
  'prepared' | 'dispatched' | 'succeeded' | 'failed' | 'unknown' | 'cancelled';
