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
} from '../src/modules/delegation/review-agent.client.js';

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
