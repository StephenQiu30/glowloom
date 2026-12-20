import {randomUUID} from 'node:crypto';
import {expect, it} from '@jest/globals';
import {resolveAdmissionSkills} from '../src/modules/skill/skill-admission.service.js';
import {mediaPlanningContext} from '../src/modules/session/media-planning.helper.js';

const target = {
  entry_id: randomUUID(),
  version_id: randomUUID(),
  look_id: randomUUID(),
  expected_revision: 1,
};
const admission = (manifest: Record<string, unknown>) =>
  resolveAdmissionSkills({
    registry: {
      discover: async () => {
        throw Error('unexpected skill lookup');
      },
    },
    projectId: randomUUID(),
    goal: '为阿禾做角色三视图',
    manifest,
    loadPrivate: async () => {
      throw Error('unexpected private lookup');
    },
  });
it('pins a single role before skill matching and rejects mixed production', async () => {
  await expect(
    admission({character_turnaround: target, studio_context: {}}),
  ).resolves.toEqual({skills: []});
  for (const invalid of [
    {character_turnaround: {...target, asset_id: randomUUID()}},
    {character_turnaround: {...target, expected_revision: 0}},
    {shot_production: {}},
    {skill_names: ['abc']},
    {creation_flow: {}},
    {canvas_selection: {}},
    {workflow: {}},
    {requires_approval: true},
  ]) {
    await expect(
      admission({character_turnaround: target, ...invalid}),
    ).rejects.toThrow();
  }
});
it('asks for one sheet and honors read-only turns without creating a quote', () => {
  const tools = [
    'catalog_models',
    'operation_quote',
    'operation_propose',
    'operation_batch_quote',
    'operation_batch_propose',
    'operation_task',
  ];
  const plan = (read?: 'estimate' | 'draft' | 'status' | 'pause') =>
    mediaPlanningContext(undefined, tools, read, false, true);
  expect(plan()).toContain('output_count=1');
  expect(plan()).not.toContain('batch');
  for (const read of ['estimate', 'draft', 'status', 'pause'] as const)
    expect(plan(read)).not.toContain('operation_quote');
  expect(
    mediaPlanningContext(undefined, ['catalog_models'], undefined, false, true),
  ).toContain('缺少');
});

it('prepares a single group quote for only the distinct confirmed characters', async () => {
  const group = Array.from({length: 4}, () => ({
    ...target,
    entry_id: randomUUID(),
    version_id: randomUUID(),
  }));
  await expect(admission({character_turnaround: group})).resolves.toEqual({
    skills: [],
  });
  for (const invalid of [
    [target],
    [],
    [target, target],
    [...group, {...target, expected_revision: 0}],
    Array.from({length: 21}, () => ({...target, entry_id: randomUUID()})),
  ]) {
    await expect(admission({character_turnaround: invalid})).rejects.toThrow();
  }
  const tools = [
    'catalog_models',
    'operation_batch_quote',
    'operation_batch_propose',
  ];
  const prompt = mediaPlanningContext(undefined, tools, undefined, false, 4);
  expect(prompt).toContain('items 数量必须为 4');
  expect(prompt).not.toContain('operation_quote');
  expect(
    mediaPlanningContext(undefined, tools, 'draft', false, 4),
  ).not.toContain('operation_batch_quote');
});
