import { expect, it } from '@jest/globals';
import {
  asRunStatus,
  assertRunTransition,
  isTerminalStatus,
} from '../src/modules/session/run-transition.policy.js';
import type { RunStatus } from '../src/modules/session/run-status.types.js';

it('rejects invalid persisted states and prevents reopening terminal runs', () => {
  expect(() => asRunStatus('__proto__')).toThrow();
  for (const state of ['completed', 'cancelled', 'failed'] as const) {
    expect(isTerminalStatus(state)).toBe(true);
    for (const target of [
      'queued',
      'waiting_approval',
      'running',
      'completed',
      'failed',
      'cancelled',
    ] as RunStatus[]) {
      expect(() => assertRunTransition([state], target, {})).toThrow();
    }
  }
  expect(() =>
    assertRunTransition(['running', 'cancelled'], 'completed', {}),
  ).toThrow();
  expect(() => assertRunTransition(['queued'], 'completed', {})).toThrow();
});

it('permits late approval reconciliation only with a Temporal decision and the original unknown outcome', () => {
  const options = {
    temporal: true,
    appliedDecisionId: 'decision',
    expectedErrorCode: 'execution_outcome_unknown',
  };
  for (const target of ['failed', 'completed'] as const) {
    expect(() =>
      assertRunTransition(['failed'], target, options),
    ).not.toThrow();
    for (const invalid of [
      { ...options, temporal: false },
      { ...options, appliedDecisionId: '' },
      { ...options, expectedErrorCode: 'cancelled' },
    ]) {
      expect(() => assertRunTransition(['failed'], target, invalid)).toThrow();
    }
    expect(() => assertRunTransition(['cancelled'], target, options)).toThrow();
  }
});
