import {randomUUID} from 'node:crypto';
import {expect, it, jest} from '@jest/globals';
import {jsonSchema} from 'ai';
import {createAgentLogger} from '../src/infrastructure/observability/agent-logger.factory.js';
import {
  openRunTools,
  pinRunTools,
} from '../src/modules/mcp/run-tools.service.js';
import type {DomainSnapshot} from '../src/modules/skill/skill-domains.loader.js';
import {ToolOrchestratorService} from '../src/modules/tool-calling/tool-orchestrator.service.js';
import {ToolPolicyService} from '../src/modules/tool-calling/tool-policy.service.js';

const schema = {type: 'object' as const, properties: {}};
const domain: DomainSnapshot = {
  digest: 'a'.repeat(64),
  allowPartial: false,
  contract: {
    id: 'read',
    version: '1.0.0',
    title: 'read',
    source: 'test',
    appliesTo: 'test',
    excludes: 'none',
    input: {type: 'text', description: 'test'},
    output: {type: 'text', description: 'test'},
    scope: 'current-project',
    skills: ['read'],
    experts: [],
    tools: [
      {name: 'lookup', effect: 'read', optional: false, inputSchema: schema},
    ],
  },
};
function setup() {
  const execute = jest.fn(async () => ({status: 'ok'}));
  const close = jest.fn(async () => {});
  const reserve = jest.fn(async () => ({allowed: true, used: 1, max: 3}));
  const handOff = jest
    .fn<NonNullable<Parameters<typeof openRunTools>[0]['handOff']>>()
    .mockResolvedValue(undefined);
  const tool = {
    inputSchema: jsonSchema(schema),
    mcp: {_meta: {effect: 'read', roles: ['producer']}},
    execute,
  };
  const controller = new AbortController();
  const options: Parameters<typeof openRunTools>[0] = {
    identity: {
      actorId: randomUUID(),
      orgId: randomUUID(),
      scopeId: randomUUID(),
      projectId: randomUUID(),
      runId: randomUUID(),
    },
    signal: controller.signal,
    config: {businessOrigin: 'http://localhost', businessToken: 'test'},
    manager: {
      openGoSession: async () => ({
        close,
        tools: {
          lookup: tool,
          operation_propose: tool,
          glowloom_operation_confirm: tool,
          shot_delivery_create: tool,
        },
      }),
    },
    registry: {authorize: async () => [], discover: async () => ({})},
    logger: createAgentLogger('error'),
    policy: new ToolPolicyService(),
    supervisor: new ToolOrchestratorService(),
    domain: undefined,
    packages: [],
    explicitlySelected: false,
    hasCanvasReferences: false,
    reauthorize: async pin => pin.contract,
    reserve,
    handOff,
    journal: async () => {},
    publish: () => {},
    emit: async () => {},
  };
  return {options, close, execute, reserve, handOff, controller};
}
async function invoke(tool: unknown, params: Record<string, unknown> = {}) {
  if (
    !tool ||
    typeof tool !== 'object' ||
    !('execute' in tool) ||
    typeof tool.execute !== 'function'
  )
    throw new Error('missing fixture tool');
  return tool.execute(params);
}
it('closes admission discovery before pinning external tool schemas', async () => {
  const {options, close} = setup();
  const pin = structuredClone(domain);
  const bindings = {external: 'a'.repeat(64)};
  let pinned = false;
  const result = await pinRunTools(
    pin,
    options.identity,
    options.config,
    options.manager,
    {
      pin: async () => bindings,
      pinExternalSchemas: async (snapshot, projectId, timeout) => {
        expect(close).toHaveBeenCalledTimes(1);
        expect(snapshot.mcpBindings).toEqual(bindings);
        expect(projectId).toBe(options.identity.projectId);
        expect(timeout).toBe(15000);
        pinned = true;
      },
    },
  );
  expect(pinned).toBe(true);
  expect(result).toEqual(bindings);
});

it('keeps confirmation tools hidden and hands proposals to the session exactly once', async () => {
  const {options, execute, handOff, close, reserve} = setup();
  const run = await openRunTools(options);
  try {
    expect(run.availableNames.sort()).toEqual(['lookup', 'operation_propose']);
    const target = {operation_id: randomUUID()};
    await invoke(run.modelTools.operation_propose, {
      ...target,
      expected_canvas_revision: 5,
    });
    expect(reserve).toHaveBeenCalledTimes(1);
    expect(handOff).toHaveBeenCalledTimes(1);
    expect(handOff).toHaveBeenCalledWith(target, 5);
    expect(execute).not.toHaveBeenCalled();
  } finally {
    await run.close();
  }
  expect(close).toHaveBeenCalledTimes(1);
});
it('rechecks the domain grant at execution even after tool selection', async () => {
  const {options, reserve, execute} = setup();
  const reauthorize = jest
    .fn(async () => domain.contract)
    .mockResolvedValueOnce(domain.contract)
    .mockResolvedValueOnce({...domain.contract, tools: []});
  const run = await openRunTools({...options, domain, reauthorize});
  try {
    expect(run.availableNames).toEqual(['lookup']);
    await expect(invoke(run.modelTools.lookup)).rejects.toMatchObject({
      code: 'domain_access_revoked',
    });
    expect(reserve).not.toHaveBeenCalled();
    expect(execute).not.toHaveBeenCalled();
  } finally {
    await run.close();
  }
});
it('revalidates reads before a retry and reports domain failure only after exhaustion', async () => {
  const {options, reserve, execute} = setup();
  const reauthorize = jest.fn(async () => domain.contract);
  execute.mockRejectedValueOnce(new Error('timeout'));
  const run = await openRunTools({...options, domain, reauthorize});
  try {
    const tools = run.forTurn(undefined).forProducer('p');
    await expect(invoke(tools.lookup)).resolves.toMatchObject({status: 'ok'});
    expect(run.failure).toBeUndefined();
    expect(reserve).toHaveBeenCalledTimes(2);
    expect(reauthorize).toHaveBeenCalledTimes(3);
    execute.mockRejectedValueOnce(new Error('forbidden'));
    await expect(invoke(tools.lookup)).rejects.toMatchObject({
      code: 'domain_dependency_unavailable',
    });
    expect(run.failure?.code).toBe('domain_dependency_unavailable');
  } finally {
    await run.close();
  }
});
it('does not retry after revocation during backoff', async () => {
  const {options, execute, reserve} = setup();
  const reauthorize = jest
    .fn(async () => ({...domain.contract, tools: []}) as typeof domain.contract)
    .mockResolvedValueOnce(domain.contract)
    .mockResolvedValueOnce(domain.contract);
  execute.mockRejectedValueOnce(new Error('timeout'));
  const run = await openRunTools({...options, domain, reauthorize});
  try {
    await expect(
      invoke(run.forTurn(undefined).forPlan().lookup),
    ).rejects.toMatchObject({code: 'domain_access_revoked'});
    expect(execute).toHaveBeenCalledTimes(1);
    expect(reserve).toHaveBeenCalledTimes(1);
  } finally {
    await run.close();
  }
});
it('closes an acquired Go session when external discovery fails', async () => {
  const {options, close} = setup();
  options.registry.discover = async () => {
    throw new Error('unavailable');
  };
  await expect(
    openRunTools({
      ...options,
      domain: {...domain, mcpBindings: {test: 'b'.repeat(64)}},
    }),
  ).rejects.toThrow('unavailable');
  expect(close).toHaveBeenCalledTimes(1);
});
it('aborts before calling a tool when the run is cancelled during reservation', async () => {
  const {options, controller, execute} = setup();
  const run = await openRunTools({
    ...options,
    reserve: async () => {
      controller.abort();
      return {allowed: true, max: 1, used: 1};
    },
  });
  try {
    await expect(invoke(run.modelTools.lookup)).rejects.toMatchObject({
      name: 'AbortError',
    });
    expect(execute).not.toHaveBeenCalled();
  } finally {
    await run.close();
  }
});
