import {
  openPinnedEvidence,
  type RunEvidence,
} from '@/modules/context/run-evidence.store.js';
import type {RunLoopBudget} from '@/modules/pi/run-loop-budget.service.js';
import type {RunIdentityHeaders} from '@/infrastructure/go-business/run-identity.types.js';
import {runIdentifier} from '@/infrastructure/identity/run-identifier.helper.js';
import type {BudgetReservation} from '@/common/run-budget.types.js';
import type {
  ReviewAgentClient,
  ReviewCheckpoint,
} from '@/modules/delegation/review-agent.client.js';
import {
  ReviewPaused,
  type ReviewReply,
} from '@/modules/delegation/review-state.helper.js';

type Journal = (
  id: string,
  next?: ReviewCheckpoint,
) => Promise<ReviewCheckpoint | undefined>;

export async function collaboration(
  client: ReviewAgentClient,
  identity: RunIdentityHeaders & {runId: string},
  checkpoint: Journal,
  reserve: () => Promise<BudgetReservation>,
  project?: {
    evidence: RunEvidence;
    tools: Record<string, unknown>;
    budget: RunLoopBudget;
    loadReply?: (id: string) => Promise<ReviewReply>;
  },
) {
  const experts = await client.collaborators(identity.projectId);
  return {
    experts,
    async run(
      expertId: string,
      callId: string,
      task: string,
      signal: AbortSignal,
    ) {
      signal.throwIfAborted();
      const expert = experts.find(e => e.id === expertId);
      if (
        !expert ||
        !task.trim() ||
        task.length > 500 ||
        /补充上下文|https?:\/\/|[“”「」]|[\r\n]/u.test(task) ||
        /(?:bearer\s+|sk-[\w-]{8,}|私钥|密码[：:]|密钥[：:])/iu.test(task)
      )
        throw new Error('remote_task_denied');
      const delegationId = runIdentifier(identity.runId, 'a2a:' + callId);
      let current = await checkpoint(delegationId);
      const assignment = {expertId, callId, task};
      // Validate the persisted assignment before reopening evidence or loading
      // an answer. A remote task never changes expert or registry on resume.
      if (
        current &&
        (current.delegationId !== delegationId ||
          current.registryHash !== expert.registryHash ||
          current.assignment?.expertId !== expertId ||
          current.assignment.callId !== callId ||
          current.assignment.task !== task)
      )
        throw new Error('remote_specialist_unavailable');
      const keys = new Set(
        [...task.matchAll(/\[(E[1-9]\d*)\]/gu)].map(m => m[1]),
      );
      const sources =
        current?.sources ??
        (project?.evidence.sources ?? [])
          .filter(s => keys.has(s.key))
          .map(({key, id, kind, version, part}) => ({
            key,
            id,
            kind,
            version,
            part,
          }));
      if (
        keys.size !== sources.length ||
        sources.length > 6 ||
        (keys.size && (!expert.projectEvidence || !project))
      )
        throw new Error('remote_reference_denied');
      if (current) project?.evidence.reserveLabels(sources);
      const verify = async (stage: string) => {
        for (const {key, ...pin} of sources) {
          signal.throwIfAborted();
          if (!project || !keys.has(key) || !project.budget.takeToolCall())
            throw new Error('remote_reference_denied');
          await openPinnedEvidence(
            project.tools,
            pin,
            runIdentifier(delegationId, stage + key),
            signal,
          );
          signal.throwIfAborted();
          if (
            !project.evidence.sources.some(
              s =>
                s.key === key &&
                s.id === pin.id &&
                s.part === pin.part &&
                s.kind === pin.kind &&
                s.version === pin.version,
            )
          )
            throw new Error('remote_reference_changed');
        }
      };
      if (!current && !(await reserve()).allowed)
        throw new Error('remote_budget_exhausted');
      const save = async (next: ReviewCheckpoint) => {
        next = {...next, assignment};
        if (JSON.stringify(next) === JSON.stringify(current)) return;
        await checkpoint(delegationId, next);
        current = next;
      };
      const {runId, projectId, orgId, scopeId, actorId} = identity;
      const {skill, skillDigest, registryHash} = expert;
      try {
        await verify('before');
        const replyId = current?.pendingAnswerId ?? current?.interactionId;
        const output = await client.run(
          {
            runId,
            projectId,
            orgId,
            scopeId,
            actorId,
            stepId: expertId,
            delegationId,
            skill,
            skillDigest,
            registryHash,
            task,
            sources,
          },
          signal,
          save,
          current,
          replyId && project?.loadReply
            ? await project.loadReply(replyId)
            : undefined,
        );
        signal.throwIfAborted();
        await verify('after');
        if (
          typeof output !== 'string' ||
          [...output.matchAll(/\[(E[1-9]\d*)\]/gu)].some(m => !keys.has(m[1]))
        )
          throw new Error('invalid_remote_artifact');
        return {text: JSON.stringify({untrusted_specialist_advice: output})};
      } catch (error) {
        signal.throwIfAborted();
        if (error instanceof ReviewPaused && project?.loadReply && current)
          throw error;
        if (error instanceof ReviewPaused && current?.taskId) {
          await client
            .closeTask(projectId, current)
            .then(save)
            .catch(() => undefined);
        }
        signal.throwIfAborted();
        throw new Error('remote_specialist_unavailable');
      }
    },
  };
}
