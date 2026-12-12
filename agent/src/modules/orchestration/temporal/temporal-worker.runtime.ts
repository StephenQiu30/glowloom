import {readFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {Context} from '@temporalio/activity';
import {Client, WorkflowExecutionAlreadyStartedError} from '@temporalio/client';
import {NativeConnection, Worker, type TLSConfig} from '@temporalio/worker';
import {
  approvalWorkflowType,
  decisionSignalName,
  temporalWorkflowId,
  type TemporalRunActivities,
  type TemporalRunGateway,
} from './session-workflow.contracts.js';
import {
  createStageDagClient,
  createSessionPlanClient,
  sessionPlanActivities,
  readStageActivities,
  type ReadStageExecutor,
} from './stage-dag.adapter.js';
import type {KnowledgeIngestActivities} from './temporal.contracts.js';
import {
  projectEvidenceIndexWorkflowType,
  type ProjectEvidenceIndexActivities,
  type RunProjectEvidenceIndexPage,
} from './project-evidence-index.contracts.js';
import type {projectEvidenceIndexWorkflow} from './workflows/project-evidence-index.workflow.js';
import type {creativeApprovalWorkflow} from './workflows/session-run.workflow.js';

export interface TemporalRunConfig {
  address: string;
  namespace: string;
  taskQueue: string;
  tls?: {
    caFile?: string;
    clientCertFile?: string;
    clientKeyFile?: string;
    serverNameOverride?: string;
  };
}

async function loadTemporalTls(
  tls?: TemporalRunConfig['tls'],
): Promise<TLSConfig | undefined> {
  if (!tls) return undefined;
  if (Boolean(tls.clientCertFile) !== Boolean(tls.clientKeyFile))
    throw new Error(
      'Temporal TLS client certificate and key must be configured together',
    );

  const [serverRootCACertificate, clientCertificate, clientKey] =
    await Promise.all([
      tls.caFile ? readFile(tls.caFile) : undefined,
      tls.clientCertFile ? readFile(tls.clientCertFile) : undefined,
      tls.clientKeyFile ? readFile(tls.clientKeyFile) : undefined,
    ]);
  return {
    ...(serverRootCACertificate ? {serverRootCACertificate} : {}),
    ...(clientCertificate && clientKey
      ? {clientCertPair: {crt: clientCertificate, key: clientKey}}
      : {}),
    ...(tls.serverNameOverride
      ? {serverNameOverride: tls.serverNameOverride}
      : {}),
  };
}

// Activity failures become durable Temporal history. Keep private DB and Go
// response details in the business service rather than serializing them here.
async function projection<T>(operation: () => Promise<T>): Promise<T> {
  try {
    return await operation();
  } catch {
    Context.current().cancellationSignal.throwIfAborted();
    throw new Error('Approval projection unavailable');
  }
}

export async function connectTemporalRuns(
  config: TemporalRunConfig,
  workflowBundle: {codePath: string} | {code: string} = {
    codePath: fileURLToPath(new URL('./workflows.cjs', import.meta.url)),
  },
) {
  const tls = await loadTemporalTls(config.tls);
  const connection = await NativeConnection.connect({
    address: config.address,
    ...(tls ? {tls} : {}),
  });
  const client = new Client({connection, namespace: config.namespace});
  function options(runId: string) {
    return {
      workflowId: temporalWorkflowId(runId),
      taskQueue: config.taskQueue,
      workflowIdConflictPolicy: 'USE_EXISTING' as const,
      workflowIdReusePolicy: 'REJECT_DUPLICATE' as const,
      args: [runId] satisfies [string],
    };
  }
  const gateway: TemporalRunGateway = {
    async start(runId) {
      try {
        await client.workflow.start<typeof creativeApprovalWorkflow>(
          approvalWorkflowType,
          options(runId),
        );
      } catch (error) {
        // A redelivery after completion acknowledges the original admission.
        if (!(error instanceof WorkflowExecutionAlreadyStartedError))
          throw error;
      }
    },
    async signalDecision(runId, decisionId) {
      try {
        await client.workflow.signalWithStart<
          typeof creativeApprovalWorkflow,
          [string]
        >(approvalWorkflowType, {
          ...options(runId),
          signal: decisionSignalName,
          signalArgs: [decisionId],
        });
      } catch (error) {
        // The signal may have been applied before its original RPC reply was lost.
        // Reuse is forbidden for closed workflow IDs. The business inbox retains
        // the actual decision outcome, including superseded decisions.
        if (!(error instanceof WorkflowExecutionAlreadyStartedError))
          throw error;
      }
    },
  };

  const runProjectEvidenceIndexPage: RunProjectEvidenceIndexPage =
    async lease => {
      const workflowId = `project-evidence-index/${lease.generation}/${lease.epoch}/${lease.owner}`;
      try {
        const handle = await client.workflow.start<
          typeof projectEvidenceIndexWorkflow
        >(projectEvidenceIndexWorkflowType, {
          workflowId,
          taskQueue: config.taskQueue,
          workflowIdConflictPolicy: 'USE_EXISTING',
          workflowIdReusePolicy: 'REJECT_DUPLICATE',
          workflowExecutionTimeout: '75 seconds',
          args: [lease],
        });
        return await handle.result();
      } catch (error) {
        if (!(error instanceof WorkflowExecutionAlreadyStartedError))
          throw error;
        return client.workflow
          .getHandle<typeof projectEvidenceIndexWorkflow>(workflowId)
          .result();
      }
    };

  let worker: Worker | undefined;
  let done: Promise<void> | undefined;
  let closing: Promise<void> | undefined;
  return {
    gateway,
    runProjectEvidenceIndexPage,
    startSessionPlan: createSessionPlanClient(client, config.taskQueue),
    startReadPlan: createStageDagClient(client, config.taskQueue),
    async startWorker(
      service: TemporalRunActivities,
      extraActivities?: Partial<
        KnowledgeIngestActivities & ProjectEvidenceIndexActivities
      >,
      readStage?: ReadStageExecutor,
    ) {
      if (worker || closing)
        throw new Error('Temporal worker already started or closing');
      const runActivities: TemporalRunActivities = {
        markWaiting: runId => projection(() => service.markWaiting(runId)),
        resolveDecision: (runId, decisionId) =>
          projection(() => service.resolveDecision(runId, decisionId)),
        finishDeclinedRun: (runId, decisionId, action) =>
          projection(() =>
            service.finishDeclinedRun(runId, decisionId, action),
          ),
        markExecutionUncertain: (runId, decisionId, finalAttempt) =>
          projection(() =>
            service.markExecutionUncertain(runId, decisionId, finalAttempt),
          ),
        async executeApprovedRun(runId, decisionId) {
          const context = Context.current();
          context.heartbeat();
          const timer = setInterval(() => context.heartbeat(), 5_000);
          try {
            const outcome = await service.executeApprovedRun(
              runId,
              decisionId,
              context.cancellationSignal,
            );
            context.cancellationSignal.throwIfAborted();
            return outcome;
          } catch {
            // Upstream errors can contain private prompts or provider payloads.
            context.cancellationSignal.throwIfAborted();
            throw new Error(
              'Approved execution did not record a known outcome',
            );
          } finally {
            clearInterval(timer);
          }
        },
      };
      const activities = {
        ...(extraActivities ?? {}),
        ...runActivities,
        ...(service.pollSessionStep
          ? sessionPlanActivities(input => service.pollSessionStep!(input))
          : {}),
        ...(readStage ? readStageActivities(readStage) : {}),
      };
      worker = await Worker.create({
        connection,
        namespace: config.namespace,
        taskQueue: config.taskQueue,
        workflowBundle,
        activities,
        shutdownGraceTime: '10 seconds',
      });
      done = worker.run();
      return {done};
    },
    close(): Promise<void> {
      closing ??= (async () => {
        if (worker?.getState() === 'RUNNING') worker.shutdown();
        try {
          await done;
        } finally {
          await connection.close();
        }
      })();
      return closing;
    },
  };
}
