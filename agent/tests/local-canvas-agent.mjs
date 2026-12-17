// Invoked by TestLocalCanvasAgent with an isolated Go admission and real local inference.
import assert from 'node:assert/strict';
import {createOpenAICompatible} from '@ai-sdk/openai-compatible';
import {z} from 'zod';
import {createAgentLogger} from '../dist/src/infrastructure/observability/agent-logger.factory.js';
import {PromptRegistry} from '../dist/src/infrastructure/observability/prompt-registry.service.js';
import {HttpClientService} from '../dist/src/infrastructure/http/http-client.service.js';
import {createCanvasMcpClient} from '../dist/src/infrastructure/go-business/business-mcp.client.js';
import {createScopedPiProducer} from '../dist/src/modules/pi/pi-producer.service.js';
import {FsSkillProvider} from '../dist/src/modules/skill/providers/fs-skill.provider.js';
import {SkillParserService} from '../dist/src/modules/skill/skill-parser.service.js';
import {dynamicSkillToDomainSnapshot} from '../dist/src/modules/skill/skill-contract.adapter.js';
import {ToolOrchestratorService} from '../dist/src/modules/tool-calling/tool-orchestrator.service.js';
import {ToolPolicyService} from '../dist/src/modules/tool-calling/tool-policy.service.js';
import {McpSessionManagerService} from '../dist/src/modules/mcp/mcp-session.service.js';
import {McpServiceRegistry} from '../dist/src/modules/mcp/mcp-registry.loader.js';
import {
  openRunTools,
  pinRunTools,
} from '../dist/src/modules/mcp/run-tools.service.js';
import {
  prepareDelivery,
  deliverReply,
} from '../dist/src/modules/delivery/run-delivery.service.js';
import {DeliveryRegistryService} from '../dist/src/modules/delivery/delivery-registry.service.js';

const env = process.env;
const origin = z.string().regex(/^http:\/\/127\.0\.0\.1:\d+$/);
const config = {
  businessOrigin: origin.parse(env.GLOWLOOM_TEST_INDEPENDENT_CANVAS_BUSINESS),
  canvasMcpOrigin: origin.parse(env.GLOWLOOM_TEST_INDEPENDENT_CANVAS_ORIGIN),
  businessToken: z
    .string()
    .min(32)
    .parse(env.GLOWLOOM_TEST_INDEPENDENT_CANVAS_TOKEN),
};
const identity = {
  runId: z.uuid().parse(env.GLOWLOOM_TEST_INDEPENDENT_CANVAS_RUN),
  actorId: z.uuid().parse(env.GLOWLOOM_TEST_ACTOR),
  scopeId: z.uuid().parse(env.GLOWLOOM_TEST_SCOPE),
  orgId: z.uuid().parse(env.GLOWLOOM_TEST_ORG),
  projectId: z.uuid().parse(env.GLOWLOOM_TEST_PROJECT),
};
const canvasId = z.uuid().parse(env.GLOWLOOM_TEST_INDEPENDENT_CANVAS_ID);
const {runId} = identity;
const logger = createAgentLogger('error');
const signal = AbortSignal.timeout(150000);
const manager = new McpSessionManagerService();
const registry = new McpServiceRegistry();
const provider = new FsSkillProvider(
  ['resources/skills'],
  'builtin',
  new SkillParserService(),
);
const skill = (await provider.list()).find(
  item => item.name === 'canvas-scene-builder',
);
assert.ok(skill);
const domain = dynamicSkillToDomainSnapshot(skill);
await pinRunTools(domain, identity, config, manager, registry);
const delivery = await prepareDelivery(
  {},
  [skill],
  domain,
  async () => undefined,
);
const operations = [];
const calls = [];
const events = [];
let used = 0;
const tools = await openRunTools({
  identity,
  config,
  manager,
  registry,
  signal,
  logger,
  domain,
  packages: [skill],
  policy: new ToolPolicyService(),
  supervisor: new ToolOrchestratorService(),
  explicitlySelected: true,
  hasCanvasReferences: false,
  reauthorize: async pin => pin.contract,
  reserve: async () => ({
    allowed: ++used <= 12,
    used,
    max: 12,
  }),
  journal: async (op, receiptId) => operations.push({op, receiptId}),
  publish: (name, data) => events.push({name, data}),
  emit: async (name, data) => events.push({name, data}),
});
let modelCalls = 0;
try {
  const modelFetch = new HttpClientService().createControlledFetch({
    allowPrivateNetwork: true,
    timeoutMs: 120000,
  });
  const local = createOpenAICompatible({
    name: 'local',
    apiKey: 'local-only',
    baseURL: origin.parse(env.GLOWLOOM_TEST_LOCAL_MODEL_ORIGIN) + '/v1',
    fetch: async (...args) => {
      modelCalls++;
      return modelFetch(...args);
    },
  });
  const producer = createScopedPiProducer({
    model: local.chatModel(
      z.string().min(1).parse(env.GLOWLOOM_TEST_LOCAL_MODEL),
    ),
    prompts: await new PromptRegistry(undefined, logger).snapshot(),
    experts: [],
    stageOnly: false,
    currentCanvasId: canvasId,
    extraInstructions: skill.instructions,
  });
  const exposed = tools.forTurn(undefined).forProducer('producer');
  const result = await producer.generate(env.GLOWLOOM_TEST_CANVAS_GOAL, {
    maxSteps: 8,
    maxToolSteps: 8,
    abortSignal: signal,
    toolsets: {glowloom: exposed},
    onEvent: event => {
      if (event.type === 'tool.start') calls.push(event.toolName);
    },
  });
  const reply = await deliverReply(result.text, delivery, {
    tools,
    runId,
    logger,
    signal,
    registry: new DeliveryRegistryService(),
    loadCanvasId: async () => canvasId,
  });
  assert.ok(reply.assistantText);
  assert.equal(tools.scene?.created_count, 2);
  assert.equal(tools.scene.canvas_id, canvasId);
  assert.equal(operations.length, 2);
  const [{op}, confirmed] = operations;
  assert.equal(op.owner, 'canvas');
  assert.equal(op.name, 'create_scene');
  assert.deepEqual(op, confirmed.op);
  assert.ok(confirmed.receiptId);
  await tools.close();
  // Reopen with no model and only the checkpoint recorded before dispatch.
  const fresh = createCanvasMcpClient(config, identity);
  try {
    const receipt = await fresh.readCanvasReceipt(op, signal);
    assert.equal(receipt.receipt_id, confirmed.receiptId);
    assert.deepEqual(
      receipt.result.created_nodes.map(n => n.node_id),
      tools.scene.created_node_ids,
    );
    await assert.rejects(
      fresh.readCanvasReceipt({...op, inputHash: '0'.repeat(64)}, signal),
    );
    console.log(
      JSON.stringify({
        runId,
        skill: skill.digest,
        modelCalls,
        calls,
        operation: op.callId,
        receipt: receipt.receipt_id,
        scene: tools.scene,
      }),
    );
  } finally {
    await fresh.disconnect();
  }
} catch (error) {
  console.error(
    JSON.stringify({
      runId,
      modelCalls,
      calls,
      events: events.map(e => e.name),
      operations: operations.map(e => e.op.name),
    }),
  );
  throw error;
} finally {
  await tools.close();
}
