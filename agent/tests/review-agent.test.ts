import {RunEvidence} from '@/modules/context/run-evidence.store.js';
import {RunLoopBudget} from '@/modules/pi/run-loop-budget.service.js';
import {collaboration} from '@/modules/delegation/collaboration.service.js';
import {fork} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {mkdtemp, writeFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {it, expect} from '@jest/globals';
import {
  ReviewAgentClient,
  type ReviewCheckpoint,
} from '@/modules/delegation/review-agent.client.js';

it('recovers one external review after reply loss, verifies binding, rejects drift and cancels by original Task', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'gl-review-'));
  const file = join(dir, 'registry.json');
  const projectId = randomUUID(),
    token = randomUUID();
  const child = fork(
    new URL('./fixtures/review-agent.mjs', import.meta.url),
    [token, projectId],
    {execArgv: [], env: {}, stdio: ['ignore', 'ignore', 'inherit', 'ipc']},
  );
  const bearerEnv =
    'GLOWLOOM_A2A_TEST_' + randomUUID().replaceAll('-', '').toUpperCase();
  process.env[bearerEnv] = token;
  try {
    const [url] = await once(child, 'message');
    const skillDigest = 'a'.repeat(64);
    const entry = {
      url,
      name: 'reviewer',
      version: '1.0',
      projects: [projectId],
      skill: 'continuity',
      skillDigest,
      bearerEnv,
      idempotentSend: true,
    };
    await writeFile(file, JSON.stringify(entry));
    const input = {
      actorId: randomUUID(),
      scopeId: randomUUID(),
      orgId: randomUUID(),
      projectId,
      runId: randomUUID(),
      stepId: 'drop',
      delegationId: randomUUID(),
      skill: entry.skill,
      skillDigest,
      sources: [
        {
          key: 'E1',
          kind: 'episode_passage',
          id: randomUUID(),
          version: 'b'.repeat(64),
          part: 1,
        },
      ],
    };
    const run = new ReviewAgentClient(file);
    expect(await run.collaborators(projectId)).toEqual([]);
    const dispatched = {
      ...entry,
      dispatch: {role: 'production', description: '检查镜头节奏'},
    };
    await writeFile(file, JSON.stringify([dispatched, dispatched]));
    expect(await run.collaborators(projectId)).toEqual([]);
    await writeFile(file, JSON.stringify(dispatched));
    expect(await run.collaborators(randomUUID())).toEqual([]);
    let charges = 0;
    const storedTasks = new Map<string, ReviewCheckpoint>();
    const stopRemote = new AbortController();
    const create = () =>
      collaboration(
        new ReviewAgentClient(file),
        input,
        async (id, next) => {
          if (next) storedTasks.set(id, next);
          if (next?.state === 'TASK_STATE_WORKING' && storedTasks.size > 1)
            stopRemote.abort();
          return storedTasks.get(id);
        },
        async () => {
          charges++;
          return {allowed: true, used: charges, max: 10};
        },
      );
    const directory = await create();
    const expert = directory.experts[0]!.id;
    const ask = async () =>
      (await create()).run(
        expert,
        'same',
        '核对节奏',
        new AbortController().signal,
      );
    expect((await ask()).text).toContain('复核建议');
    expect((await ask()).text).toContain('复核建议');
    expect(charges).toBe(1);
    const [key, saved] = [...storedTasks.entries()][0]!;
    storedTasks.set(key, {
      ...saved,
      assignment: {...saved.assignment!, expertId: 'a2a-different'},
    });
    await expect(ask()).rejects.toThrow('remote_specialist_unavailable');
    expect(charges).toBe(1);
    storedTasks.set(key, saved);
    await expect(
      directory.run(expert, 'same', '变更任务', new AbortController().signal),
    ).rejects.toThrow('remote_specialist_unavailable');
    await expect(
      directory.run(expert, 'cancel', 'wait', stopRemote.signal),
    ).rejects.toThrow();
    expect([...storedTasks.values()].at(-1)?.state).toBe('TASK_STATE_CANCELED');
    await writeFile(file, JSON.stringify(entry));
    await expect(
      directory.run(
        expert,
        'revoked',
        '核对节奏',
        new AbortController().signal,
      ),
    ).rejects.toThrow();
    const scoped = {
      ...dispatched,
      dispatch: {...dispatched.dispatch, projectEvidence: true},
    };
    await writeFile(file, JSON.stringify(scoped));
    const evidence = new RunEvidence();
    const pin = {...input.sources[0]!, title: 'private', excerpt: 'private'};
    evidence.sources.push(pin);
    let reads = 0;
    const bound = await collaboration(
      new ReviewAgentClient(file),
      input,
      async () => undefined,
      async () => ({allowed: true, used: 1, max: 6}),
      {
        evidence,
        budget: new RunLoopBudget(3, 6),
        tools: {
          read_project_evidence: {
            execute: async () => ({
              status: 'ok',
              citation: 'E1',
              items: [++reads === 1 ? pin : {...pin, version: 'c'.repeat(64)}],
            }),
          },
        },
      },
    );
    await expect(
      bound.run(expert, 'unknown', '复核 [E2]', new AbortController().signal),
    ).rejects.toThrow('remote_reference_denied');
    await expect(
      bound.run(expert, 'stale', '复核 [E1]', new AbortController().signal),
    ).rejects.toThrow('remote_specialist_unavailable');
    expect(reads).toBe(2);
    await writeFile(file, JSON.stringify(entry));
    const checkpoints: ReviewCheckpoint[] = [];
    const save = async (c: ReviewCheckpoint) => {
      checkpoints.push(c);
    };
    const signal = new AbortController().signal;
    const result = await run.run(input, signal, save);
    expect(result).toMatchObject({findings: [{citations: ['E1']}]});
    const stored = checkpoints.at(-1)!;
    expect(stored.state).toBe('TASK_STATE_COMPLETED');
    expect(stored.artifactId).toBeDefined();
    await writeFile(
      file,
      JSON.stringify([entry, {...entry, name: 'ambiguous'}]),
    );
    await expect(run.run(input, signal, save, stored)).rejects.toThrow(
      'delegation_denied',
    );
    await writeFile(
      file,
      JSON.stringify([
        {...entry, projects: [randomUUID()]},
        {...entry, skillDigest: 'b'.repeat(64)},
        entry,
      ]),
    );
    expect(
      await new ReviewAgentClient(file).run(input, signal, save, stored),
    ).toEqual(result);
    expect(checkpoints.at(-1)).toEqual(stored);
    await expect(
      run.run({...input, runId: randomUUID()}, signal, save, stored),
    ).rejects.toThrow('delegation_conflict');
    const stop = new AbortController();
    await expect(
      run.run(
        {...input, stepId: 'wait', delegationId: randomUUID()},
        stop.signal,
        async c => {
          await save(c);
          if (c.state === 'TASK_STATE_WORKING') stop.abort();
        },
      ),
    ).rejects.toThrow();
    expect(checkpoints.at(-1)?.state).toBe('TASK_STATE_CANCELED');
    await writeFile(file, JSON.stringify({...entry, version: '2.0'}));
    await expect(run.run(input, signal, save)).rejects.toThrow(
      'agent_card_mismatch',
    );
    await writeFile(file, JSON.stringify({...entry, projects: [randomUUID()]}));
    await expect(run.run(input, signal, save)).rejects.toThrow(
      'delegation_denied',
    );
  } finally {
    delete process.env[bearerEnv];
    child.kill();
    await rm(dir, {recursive: true, force: true});
  }
}, 15000);
