// Invoked by TestLocalCanvasAgent with an isolated Go admission and real local inference.
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {fileURLToPath} from 'node:url';
import {skillWorkspace} from '../dist/src/modules/skill/skill-definition.loader.js';
import {
  buildPiModelForCandidate,
  streamPiProvider,
} from '../dist/src/modules/gateway/pi-ai-model.adapter.js';
import {z} from 'zod';
import {createAgentLogger} from '../dist/src/infrastructure/observability/agent-logger.factory.js';
import {PromptRegistry} from '../dist/src/infrastructure/observability/prompt-registry.service.js';
import {HttpClientService} from '../dist/src/infrastructure/http/http-client.service.js';
import {createCanvasMcpClient} from '../dist/src/infrastructure/go-business/business-mcp.client.js';
import {IntentRouterService} from '../dist/src/modules/orchestration/intent-router.service.js';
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
if (process.argv[2] === 'recover') {
  const client = createCanvasMcpClient(config, identity);
  const op = JSON.parse(process.argv[3]);
  try {
    const receipt = await client.readCanvasReceipt(op);
    await assert.rejects(
      client.readCanvasReceipt({...op, inputHash: '0'.repeat(64)}),
    );
    console.log(
      JSON.stringify({
        receipt: receipt.receipt_id,
        ids: receipt.result.created_nodes.map(node => node.node_id),
      }),
    );
  } finally {
    await client.disconnect();
  }
} else await run();

async function run() {
  const automatic = env.GLOWLOOM_TEST_CANVAS_AUTO_SKILL === '1';
  const logger = createAgentLogger('error');
  const signal = AbortSignal.timeout(150000);
  const manager = new McpSessionManagerService();
  const registry = new McpServiceRegistry();
  const provider = new FsSkillProvider(
    ['resources/skills'],
    'builtin',
    new SkillParserService(),
  );
  const skills = await provider.list();
  const skill = skills.find(item => item.name === 'canvas-scene-builder');
  assert.ok(skill);
  const packages = automatic
    ? skills.filter(item => item.name.startsWith('canvas-'))
    : [skill];
  const domain = automatic ? undefined : dynamicSkillToDomainSnapshot(skill);
  if (domain) await pinRunTools(domain, identity, config, manager, registry);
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
    packages,
    policy: new ToolPolicyService(),
    supervisor: new ToolOrchestratorService(),
    explicitlySelected: !automatic,
    hasCanvasReferences: false,
    reauthorize: async pin => pin.contract,
    reserve: async () => ({
      allowed: ++used <= 12,
      used,
      max: 12,
    }),
    journal: async (op, receiptId) => operations.push({op, receiptId}),
    emit: async (name, data) => events.push({name, data}),
  });
  let modelCalls = 0;
  try {
    const modelFetch = new HttpClientService().createControlledFetch({
      allowPrivateNetwork: true,
      timeoutMs: 120000,
    });
    const descriptor = buildPiModelForCandidate({
      channelId: 'local',
      providerId: 'local',
      protocol: 'openai-compatible',
      baseUrl: origin.parse(env.GLOWLOOM_TEST_LOCAL_MODEL_ORIGIN) + '/v1',
      upstreamModelId: z.string().min(1).parse(env.GLOWLOOM_TEST_LOCAL_MODEL),
      apiKey: 'local-only',
      credentialVersion: 'local',
      purchaseRevision: '0',
      priority: 1,
      quotaGroupId: 'local',
      maxConcurrency: 1,
      rpmLimit: 0,
      allowPrivateNetwork: true,
    });
    const producer = createScopedPiProducer({
      streamFactory: () => ({
        descriptor,
        streamFn: (m, transcript, opts) =>
          streamPiProvider(m, transcript, {
            ...opts,
            apiKey: 'local-only',
            maxRetries: 0,
            fetch: async (...args) => {
              modelCalls++;
              return modelFetch(...args);
            },
          }),
      }),
      prompts: await new PromptRegistry(undefined, logger).snapshot(),
      experts: [],
      stageOnly: false,
      sharedInstructions: automatic ? undefined : skill.instructions,
      workspace: automatic ? await skillWorkspace(packages) : undefined,
    });
    const goal = env.GLOWLOOM_TEST_CANVAS_GOAL;
    const intent = automatic
      ? await new IntentRouterService().classify({
          goal,
          identity,
          availableSkills: packages.map(pkg => ({
            skillId: pkg.name,
            name: pkg.name,
            title: pkg.runtime.title,
            description: pkg.description,
            version: pkg.runtime.version,
            deliveryKind: pkg.runtime.deliveryKind,
          })),
        })
      : undefined;
    const exposed = tools.forTurn(intent).forProducer('producer');
    const activated = [];
    const result = await producer.generate(goal, {
      currentCanvasId: canvasId,
      onSkillActivated: async name => activated.push(name),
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
    if (automatic) assert.deepEqual(activated, [skill.name]);
    assert.deepEqual(
      events.filter(e => e.name === 'canvas.scene.applied').map(e => e.data),
      [tools.scene],
    );
    assert.equal(tools.scene?.created_count, 2);
    assert.equal(tools.scene.change.kind, 'create');
    assert.equal(tools.scene.change.version, 1);
    assert.equal(tools.scene.change.revision, tools.scene.revision);
    assert.ok(tools.scene.change.commit_seq > 0);
    assert.equal(tools.scene.canvas_id, canvasId);
    assert.equal(operations.length, 2);
    const [{op}, confirmed] = operations;
    assert.equal(op.owner, 'canvas');
    assert.equal(op.name, 'create_scene');
    assert.deepEqual(op, confirmed.op);
    assert.ok(confirmed.receiptId);
    await tools.close();
    // A new process knows the pre-dispatch operation and admission, never the outcome.
    const {stdout} = await promisify(execFile)(
      process.execPath,
      [fileURLToPath(import.meta.url), 'recover', JSON.stringify(op)],
      {
        timeout: 20000,
        env: Object.fromEntries(
          Object.entries(env).filter(
            ([key]) =>
              key.startsWith('GLOWLOOM_TEST_') &&
              !key.includes('MODEL') &&
              !key.endsWith('_GOAL'),
          ),
        ),
      },
    );
    const recovered = JSON.parse(stdout);
    assert.deepEqual(recovered, {
      receipt: confirmed.receiptId,
      ids: tools.scene.created_node_ids,
    });
    console.log(
      JSON.stringify({
        runId,
        skill: skill.digest,
        activated,
        domain: intent?.primaryDomain,
        modelCalls,
        calls,
        operation: op.callId,
        recovered,
        scene: tools.scene,
      }),
    );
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
}
