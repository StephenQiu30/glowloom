import {randomUUID} from 'node:crypto';
import {describe, expect, it, jest} from '@jest/globals';
import {GatewayDispatchRepository} from '@/modules/gateway/gateway-dispatch.repository.js';
import {createGatewayBusinessBridge} from '@/modules/gateway/gateway-business-bridge.factory.js';
import {
  unroutedReport,
  GatewaySettlementRecovery,
} from '@/modules/gateway/gateway-settlement.service.js';
import {UsageNormalizerService} from '@/modules/gateway/usage-normalizer.service.js';
import type {GatewayBusinessBridge} from '@/modules/gateway/gateway.types.js';

const id = randomUUID();
const row = {
  id,
  freezeId: id,
  scopeId: randomUUID(),
  orgId: randomUUID(),
  actorId: randomUUID(),
  projectId: randomUUID(),
  runId: randomUUID(),
};
const before = new Date();
function fixture() {
  const findMany = jest
    .fn<(query: unknown) => Promise<(typeof row)[]>>()
    .mockResolvedValueOnce([])
    .mockResolvedValueOnce([row, {...row, freezeId: randomUUID()}]);
  const updateMany = jest.fn().mockReturnValue({count: 1});
  const db = {gatewayDispatch: {findMany, updateMany}};
  const repo = new GatewayDispatchRepository(
    db as unknown as ConstructorParameters<typeof GatewayDispatchRepository>[0],
  );
  const bridge = {
    settleDispatch: jest.fn<GatewayBusinessBridge['settleDispatch']>(),
    resolveDispatchPlan:
      jest.fn<GatewayBusinessBridge['resolveDispatchPlan']>(),
    authorizeAttempt:
      jest.fn<NonNullable<GatewayBusinessBridge['authorizeAttempt']>>(),
  };
  const recovery = new GatewaySettlementRecovery(
    repo,
    bridge,
    new UsageNormalizerService(),
  );
  return {recovery, bridge, findMany, updateMany};
}

describe('unclaimed text grant recovery', () => {
  it('matches the original release without issuing a plan, approving an attempt or closing a newer claim', async () => {
    const {recovery, bridge, findMany, updateMany} = fixture();
    bridge.settleDispatch.mockResolvedValue({
      settlementStatus: 'settled',
      receiptId: id,
    });
    await recovery.drain(before);
    expect(bridge.settleDispatch).toHaveBeenCalledTimes(1);
    expect(bridge.settleDispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        identity: {
          actorId: row.actorId,
          orgId: row.orgId,
          projectId: row.projectId,
          scopeId: row.scopeId,
          runId: row.runId,
        },
        dispatchId: id,
        freezeId: id,
        attemptId: '',
        channelId: '',
        status: 'failed_pre_send',
        errorCode: 'verify_grant_release',
      }),
    );
    expect(bridge.resolveDispatchPlan).not.toHaveBeenCalled();
    expect(bridge.authorizeAttempt).not.toHaveBeenCalled();
    const unchanged = {
      status: 'dispatching',
      settlementStatus: 'pending',
      completedAt: null,
      pendingReport: null,
      finalAttemptId: null,
      attempts: {none: {}},
      updatedAt: {lt: before},
      snapshotHash: {not: null},
      protocol: {in: ['text', 'stream_text']},
    };
    expect(findMany).toHaveBeenLastCalledWith(
      expect.objectContaining({
        where: expect.objectContaining(unchanged),
        take: 16,
      }),
    );
    expect(updateMany).toHaveBeenCalledTimes(1);
    expect(updateMany).toHaveBeenCalledWith({
      where: expect.objectContaining({...unchanged, ...row}),
      data: expect.objectContaining({
        status: 'failed',
        settlementStatus: 'settled',
        errorCode: 'unclaimed_grant_released',
        completedAt: expect.any(Date),
      }),
    });
  });
  it('leaves ambiguous, mismatched and unavailable release proofs untouched', async () => {
    for (const proof of ['wrong', 'missing', 'pending', 'unavailable']) {
      const {recovery, bridge, updateMany} = fixture();
      if (proof === 'unavailable')
        bridge.settleDispatch.mockRejectedValue(new Error('interrupted'));
      else
        bridge.settleDispatch.mockResolvedValue({
          settlementStatus: proof === 'pending' ? 'pending' : 'settled',
          ...(proof === 'missing'
            ? {}
            : {receiptId: proof === 'wrong' ? randomUUID() : id}),
        });
      await recovery.drain(before);
      expect(bridge.settleDispatch).toHaveBeenCalledTimes(1);
      expect(updateMany).not.toHaveBeenCalled();
    }
  });
});

it('requires a released receipt for the identical grant, not just a settled response', async () => {
  type Business = Parameters<typeof createGatewayBusinessBridge>[0];
  const business = {
    resolveDispatchPlan: jest.fn<Business['resolveDispatchPlan']>(),
    settleDispatch: jest.fn<Business['settleDispatch']>(),
  };
  const bridge = createGatewayBusinessBridge(business);
  const report = {
    ...unroutedReport(row, id, id, new UsageNormalizerService()),
    errorCode: 'verify_grant_release',
  };
  for (const [status, receipt] of [
    ['pending', id],
    ['settled', id],
    ['released', randomUUID()],
    ['released', id],
  ] as const) {
    business.settleDispatch.mockResolvedValueOnce({
      settlement_status: status,
      receipt_id: receipt,
    });
    expect(await bridge.settleDispatch(report)).toEqual(
      status === 'released' && receipt === id
        ? {receiptId: id, settlementStatus: 'settled'}
        : {settlementStatus: 'pending'},
    );
  }
  expect(business.resolveDispatchPlan).not.toHaveBeenCalled();
});
