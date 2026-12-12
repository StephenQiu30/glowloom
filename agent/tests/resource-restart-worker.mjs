import {randomUUID} from 'node:crypto';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {Client, Connection} from '@temporalio/client';
import {NativeConnection, Worker} from '@temporalio/worker';
import {createPrismaDatabaseBundle} from '../dist/src/infrastructure/prisma/prisma.service.js';
import {PipelineRegistry} from '../dist/src/modules/orchestration/pipelines/pipeline-engine.service.js';
import {
  stageApprovalSignalName,
  stageDagWorkflowType,
} from '../dist/src/modules/orchestration/temporal/temporal.contracts.js';
import {SessionStore} from '../dist/src/modules/session/session.repository.js';
import {PromptRegistry} from '../dist/src/infrastructure/observability/prompt-registry.service.js';
import {createAgentLogger} from '../dist/src/infrastructure/observability/agent-logger.factory.js';
import {
  SkillRegistry,
  skillWorkspace,
} from '../dist/src/modules/skill/skill-definition.loader.js';

const [phase, originalId, freshId, directory, codePath] = process.argv.slice(2);
const address = process.env.GLOWLOOM_TEST_TEMPORAL_ADDRESS;
const namespace = process.env.GLOWLOOM_TEST_TEMPORAL_NAMESPACE ?? 'default';
const taskQueue = 'restart-' + originalId;
const db = createPrismaDatabaseBundle(
  process.env.GLOWLOOM_TEST_SKILL_RUNTIME_DB_DSN,
  4,
);
const store = new SessionStore(db.db);
const prompts = new PromptRegistry(
  undefined,
  createAgentLogger('error'),
  path.join(directory, 'prompts'),
);
const connection = await Connection.connect({address});
const workerConnection = await NativeConnection.connect({address});
const client = new Client({connection, namespace});
try {
  await prompts.validateLocal();
  const skills = new SkillRegistry([path.join(directory, 'skills')]);
  await skills.reload();
  const pipelines = new PipelineRegistry([path.join(directory, 'pipelines')]);
  await pipelines.reload(skills);
  const pipeline = pipelines.get('resource-restart-example');
  const executions = [];
  const probes = [];

  const worker = await Worker.create({
    connection: workerConnection,
    namespace,
    taskQueue,
    workflowBundle: {codePath},
    activities: {
      async executeDagNode({runId, node, decisionId}) {
        if (node.skill === 'dispatch-probe') {
          probes.push(node.id);
          if (node.id === 'unknown-write')
            throw new Error('unknown write receipt');
          if (
            node.id === 'retry-read' &&
            probes.filter(id => id === node.id).length === 1
          )
            throw new Error('transient read');
          return {
            nodeId: node.id === 'wrong-output' ? 'other' : node.id,
            title: node.title,
            text: 'ok',
          };
        }
        const [packages, pinnedPrompts] = await Promise.all([
          store.skillsForRun(runId),
          store.promptsForRun(runId),
        ]);
        const workspace = await skillWorkspace(packages);
        const attachment = await workspace.skills.getAsset(
          node.skill,
          'references/input.txt',
        );
        const execution = {
          stage: node.id,
          rolePrompt: pinnedPrompts.production.text,
          instructions: await workspace.skills.getInstructions(node.skill),
          attachment: attachment.toString('utf8'),
          decisionId,
        };
        executions.push(execution);
        return {
          nodeId: node.id,
          title: node.title,
          text: JSON.stringify(execution),
        };
      },
    },
  });

  async function startAtGate(workflowId) {
    const identity = {actorId: randomUUID(), projectId: randomUUID()};
    const session = await store.createSession({
      identity,
      requestId: randomUUID(),
      title: 'Restart fixture',
    });
    const admission = await store.admitRun(
      {
        identity,
        sessionId: session.id,
        requestId: randomUUID(),
        goal: 'Review',
        expectedExecutionRevision: 0,
        manifest: {},
      },
      workflowId,
      30_000,
      async () => ({
        skills: await skills.discover(),
        prompts: await prompts.snapshot(),
      }),
    );
    const nodes = pipeline.stages.map((stage, i) => ({
      id: stage.id,
      title: stage.name,
      skill: stage.skill,
      after: i > 0 ? [pipeline.stages[i - 1].id] : [],
      requiresApproval: stage.approvalGate?.required ?? false,
    }));
    const handle = await client.workflow.start(stageDagWorkflowType, {
      workflowId,
      taskQueue,
      args: [{runId: admission.runId, projectId: identity.projectId, nodes}],
    });
    // Wait for the first activity result to be durable before replacing its worker.
    const deadline = Date.now() + 15_000;
    while (Date.now() < deadline) {
      const history = await handle.fetchHistory();
      if (
        history.events?.some(
          event => event.activityTaskCompletedEventAttributes,
        )
      ) {
        return (await handle.describe()).status.name;
      }
      await delay(50);
    }
    throw new Error('Preparation did not complete before the approval gate');
  }

  async function verifyDispatch() {
    const root = {
      id: 'root',
      title: 'Probe',
      skill: 'dispatch-probe',
      after: [],
    };
    const capability = {
      capabilityId: 'script_save',
      contractVersion: 'v1',
      effect: 'write',
      replay: 'safe',
    };
    const scenarios = [
      [root, {...root, id: 'cycle', after: ['cycle']}],
      [root, root],
      [root, {...root, id: 'missing', after: ['unknown']}],
      [{...root, capability: {...capability, contractVersion: 'v2'}}],
      [{...root, id: 'wrong-output'}],
      [
        {...root, id: 'unknown-write', capability},
        {...root, id: 'never', capability},
      ],
      [
        {
          ...root,
          id: 'retry-read',
          capability: {
            ...capability,
            capabilityId: 'script_read',
            effect: 'read',
          },
        },
      ],
    ];
    const outcomes = await Promise.all(
      scenarios.map(async nodes => {
        const handle = await client.workflow.start(stageDagWorkflowType, {
          taskQueue,
          workflowId: randomUUID(),
          workflowExecutionTimeout: '15 seconds',
          args: [{runId: randomUUID(), projectId: randomUUID(), nodes}],
        });
        try {
          return (await handle.result()).status;
        } catch (error) {
          return error.cause?.type ?? error.cause?.name;
        }
      }),
    );
    return {outcomes, probes: probes.sort()};
  }

  const output = await worker.runUntil(async () => {
    if (phase === 'start') return {status: await startAtGate(originalId)};
    if (phase !== 'restore') throw new Error('Unknown restart phase');
    const original = client.workflow.getHandle(originalId);
    await original.signal(stageApprovalSignalName, {
      nodeId: 'publish-v1',
      approved: true,
      decisionId: 'approve-v1',
    });
    const old = await original.result();
    const fresh = await startAtGate(freshId);
    await client.workflow
      .getHandle(freshId)
      .terminate('Fixture finished at the approval gate');
    return {old, fresh, dispatch: await verifyDispatch()};
  });
  process.stdout.write(
    JSON.stringify({
      pid: process.pid,
      deployedVersion: pipeline.version,
      output,
      executions,
    }) + '\n',
  );
} finally {
  await Promise.all([
    workerConnection.close(),
    connection.close(),
    prompts.shutdown(),
    db.close(),
  ]);
}
