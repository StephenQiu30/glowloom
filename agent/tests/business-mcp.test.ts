import {randomUUID} from 'node:crypto';
import {createServer} from 'node:http';
import type {AddressInfo} from 'node:net';
import {operationCheckpoint} from '../src/infrastructure/go-business/operation-receipt.client.js';
import {runIdentifier} from '../src/infrastructure/identity/run-identifier.helper.js';
import {expect, it} from '@jest/globals';
import {
  OfficialMcpClient,
  type McpClientOptions,
} from '../src/infrastructure/go-business/business-mcp.client.js';
import {observeStepToolExecution} from '../src/modules/tool-calling/step-execution.service.js';

const capability = {
  capability_id: 'script_save',
  contract_version: 'v1',
  effect: 'write',
  replay: 'safe',
};
function fixture(contract?: unknown, business?: McpClientOptions['business']) {
  const calls: Record<string, unknown>[] = [];
  const client = new OfficialMcpClient({
    id: 'contract-test',
    ...(business ? {business} : {}),
    servers: {
      glowloom: {
        url: new URL('http://localhost/mcp'),
        fetch: async (_, init) => {
          if (init?.method !== 'POST') return new Response(null, {status: 405});
          const {method, id, params} = JSON.parse(String(init.body));
          if (id === undefined) return new Response(null, {status: 202});
          if (method === 'tools/call') calls.push(params);
          if (business && method === 'tools/call')
            return new Response(null, {status: 503});
          const result =
            method === 'initialize'
              ? {
                  protocolVersion: params.protocolVersion,
                  serverInfo: {name: 'owner', version: '1'},
                  capabilities: {tools: {}},
                }
              : method === 'tools/list'
                ? {
                    tools: [
                      {
                        name: 'script_save',
                        inputSchema: {type: 'object'},
                        _meta: {
                          effect: 'write',
                          ...(contract !== undefined
                            ? {'glowloom.dev/capability': contract}
                            : {}),
                        },
                      },
                    ],
                  }
                : {
                    content: [
                      {
                        type: 'text',
                        text: '{"status":"completed","result":{"id":"saved"}}',
                      },
                    ],
                  };
          return Response.json({id, jsonrpc: '2.0', result});
        },
      },
    },
  });
  return {client, calls};
}

it('pins the owner contract and reuses a frozen write slot across client restarts', async () => {
  const execute = async (version: number) => {
    const {client, calls} = fixture(capability);
    try {
      const step = observeStepToolExecution(await client.listTools(), {
        planId: 'plan',
        stepId: 'publish',
        version,
      });
      const tool = step.tools.glowloom_script_save as {
        execute(input: unknown): Promise<unknown>;
      };
      await tool.execute({title: 'A'});
      await tool.execute({title: 'A'});
      step.requireConfirmedWrites();
      expect(calls[0]).toEqual({
        name: 'script_save',
        arguments: {title: 'A'},
        _meta: {
          'glowloom.dev/capability': capability,
          'glowloom.dev/operation-key': expect.stringMatching(/^[a-f0-9]{64}$/),
        },
      });
      expect(calls[0]).not.toEqual(calls[1]);
      return calls;
    } finally {
      await client.disconnect();
    }
  };
  const original = await execute(1);
  expect(await execute(1)).toEqual(original);
  expect(await execute(2)).not.toEqual(original);
});

it('retains legacy MCP tools and rejects malformed advertised contracts before execution', async () => {
  const {client, calls} = fixture();
  try {
    await (await client.listTools()).glowloom_script_save!.execute({});
    expect(calls).toEqual([{name: 'script_save', arguments: {}}]);
  } finally {
    await client.disconnect();
  }
  for (const invalid of [
    null,
    {...capability, extra: true},
    {...capability, contract_version: 'v2'},
    {...capability, effect: 'read'},
    {...capability, capability_id: 'other'},
  ]) {
    const owner = fixture(invalid);
    try {
      await expect(owner.client.listTools()).rejects.toThrow();
      expect(owner.calls).toHaveLength(0);
    } finally {
      await owner.client.disconnect();
    }
  }
});

it('queries the original receipt once on lost write response and rejects unrelated results', async () => {
  const runId = randomUUID(),
    receiptId = randomUUID(),
    key = 'a'.repeat(64);
  const args = {title: 'A & <B>'},
    op = operationCheckpoint(runId, 'script_save', key, args);
  const segment = runIdentifier(runId, 'submission:initial');
  const gets: string[] = [];
  const server = createServer((req, res) => {
    gets.push(req.method + ' ' + req.url);
    res.setHeader('Content-Type', 'application/json');
    res.end(
      JSON.stringify({
        kind: 'tool',
        name: op.name,
        root_run_id: runId,
        submission_id: segment,
        receipt_id: receiptId,
        status: 'completed',
        result: {id: 'saved'},
        call: {
          call_id: op.callId,
          input_hash: gets.length === 1 ? op.inputHash : 'invalid',
          contract_version: 'v1',
          attempt: 1,
          task_id: runId,
          checkpoint_id: segment,
        },
      }),
    );
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const businessOrigin =
      'http://127.0.0.1:' + (server.address() as AddressInfo).port;
    for (const valid of [true, false]) {
      const {client, calls} = fixture(capability, {
        runId,
        config: {businessOrigin, businessToken: 'fixture'},
      });
      try {
        const journal: unknown[] = [];
        const execution = (
          await client.listTools()
        ).glowloom_script_save!.execute(args, {
          operationKey: key,
          journal: async (operation, id) => {
            journal.push([operation, id]);
          },
        });
        if (valid)
          await expect(execution).resolves.toMatchObject({
            content: [{text: expect.stringContaining('saved')}],
          });
        else
          await expect(execution).rejects.toThrow(
            'plan_step_write_receipt_unconfirmed',
          );
        expect(journal).toEqual(
          valid
            ? [
                [op, undefined],
                [op, receiptId],
              ]
            : [[op, undefined]],
        );
        expect(calls).toHaveLength(1);
      } finally {
        await client.disconnect();
      }
    }
    expect(gets).toHaveLength(2);
    for (const request of gets) {
      expect(request).toContain(
        'GET /internal/agent-business/runs/' +
          runId +
          '/calls/' +
          op.callId +
          '?',
      );
      expect(request).toContain('input_hash=' + op.inputHash);
    }
  } finally {
    server.close();
  }
});
