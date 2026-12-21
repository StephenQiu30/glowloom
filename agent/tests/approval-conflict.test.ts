import {expect, it} from '@jest/globals';
import {randomUUID} from 'node:crypto';
import {Response} from 'undici';
import {
  ApprovalConfirmationDeclined,
  ApprovalProposalError,
  ApprovalReceiptError,
  BusinessApproval,
} from '../src/infrastructure/go-business/approval.client.js';
import {HttpClientService} from '../src/infrastructure/http/http-client.service.js';
import {runIdentifier} from '../src/infrastructure/identity/run-identifier.helper.js';

it.each(['missing', 'exchanged', 'admitted', 'refused'])(
  'reconciles a confirmation conflict from its own receipt only: %s',
  async outcome => {
    const run = randomUUID(),
      proposal = randomUUID(),
      decision = randomUUID();
    const initial = runIdentifier(run, 'submission:initial');
    const segment = runIdentifier(run, 'continuation:' + decision);
    const target = {operation_id: randomUUID()};
    const success = {...target, reservation_id: target.operation_id};
    const hash = '1'.repeat(64);
    let submitted = 0;
    const lookups: string[] = [];
    const http = new HttpClientService(async (input, init) => {
      const url = new URL(String(input));
      const {pathname, searchParams} = url;
      const identity = {root_run_id: run, authorization_revision: 3};
      if (pathname.endsWith('/decisions'))
        return Response.json({
          ...identity,
          submission_id: initial,
          owner_epoch: 1,
          barrier: true,
          terminal: false,
          current: {
            ...identity,
            decision_id: decision,
            action: 'approve',
            proposal_id: proposal,
            candidate_hash: hash,
          },
        });
      if (pathname.endsWith('/quiesced'))
        return Response.json({
          ...identity,
          submission_id: segment,
          grant_id: randomUUID(),
        });
      if (pathname.endsWith('/tools/operation_confirm/execute')) {
        expect(init?.method).toBe('POST');
        expect(JSON.parse(String(init?.body))).toMatchObject({
          max_micros: outcome === 'admitted' ? 110 : 100,
        });
        submitted++;
        return Response.json({code: 'agent_revision_conflict'}, {status: 409});
      }
      expect(pathname).toContain('/calls/');
      expect(init?.method).toBe('GET');
      const submission_id = searchParams.get('submission_id');
      const meta = {
        kind: 'tool',
        root_run_id: run,
        submission_id,
        call: {
          call_id: pathname.split('/').at(-1),
          input_hash: searchParams.get('input_hash'),
        },
      };
      if (submission_id === initial)
        return Response.json({
          ...meta,
          name: 'operation_propose',
          status: 'completed',
          result: {
            proposal_id: proposal,
            root_run_id: run,
            candidate_hash: hash,
            canvas_revision: 2,
            authorization_revision: 2,
            quote_micros: 100,
            ...(outcome === 'admitted'
              ? {
                  budget_micros: 110,
                  candidate: {...target, authorized_micros: 110},
                }
              : {candidate: target}),
          },
        });
      expect(submission_id).toBe(segment);
      lookups.push(url.href);
      if (!submitted || outcome === 'missing')
        return new Response(null, {status: 404});
      if (outcome === 'exchanged') meta.call.call_id = randomUUID();
      const accepted = outcome === 'admitted';
      return Response.json({
        ...meta,
        name: 'operation_confirm',
        status: accepted ? 'completed' : 'failed',
        result: accepted
          ? success
          : {code: 'operation_not_admitted', reason: 'agent_revision_conflict'},
      });
    });
    const client = new BusinessApproval(
      {businessOrigin: 'http://127.0.0.1:1', businessToken: 'test'.repeat(8)},
      http,
    );
    const result = client.confirm(run, target, decision, 2);
    if (outcome === 'admitted') await expect(result).resolves.toEqual(success);
    else if (outcome === 'refused')
      await expect(result).rejects.toMatchObject({
        code: 'operation_not_admitted',
      });
    else {
      const error: unknown = await result.catch((e: unknown) => e);
      expect(error).toBeInstanceOf(
        outcome === 'missing' ? ApprovalProposalError : ApprovalReceiptError,
      );
      expect(error).not.toBeInstanceOf(ApprovalConfirmationDeclined);
    }
    expect(submitted).toBe(1);
    expect(lookups).toHaveLength(2);
    expect(lookups[1]).toBe(lookups[0]);
  },
);
