import {mkdtemp, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {PipelineRegistry} from '../src/modules/orchestration/pipelines/pipeline-engine.service.js';

import {expect, it} from '@jest/globals';

function definition(version: string) {
  const stage = {role: 'production', skill: 'restart-fixture'};
  return {
    id: 'resource-restart-example',
    version,
    stages: [
      {...stage, id: `prepare-${version}`, name: 'Prepare'},
      {
        ...stage,
        id: `publish-${version}`,
        name: 'Publish',
        approvalGate: {
          stageKey: `gate-${version}`,
          summary: `Approval for ${version}`,
        },
      },
    ],
  };
}

it('rejects missing roots, duplicate workflow IDs, and unknown Skill references', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'agent-invalid-resources-'));
  try {
    const file = path.join(root, 'a.json');
    await writeFile(file, JSON.stringify(definition('v1')));
    await expect(
      new PipelineRegistry([path.join(root, 'missing')]).reload(),
    ).rejects.toThrow('missing');
    const {SkillRegistry} =
      await import('../src/modules/skill/skill-definition.loader.js');
    await expect(
      new PipelineRegistry([root]).reload(new SkillRegistry()),
    ).rejects.toThrow('Unknown Skill restart-fixture');
    await writeFile(
      path.join(root, 'b.json'),
      JSON.stringify(definition('v2')),
    );
    await expect(new PipelineRegistry([root]).reload()).rejects.toThrow(
      'Duplicate pipeline ID',
    );
  } finally {
    await rm(root, {force: true, recursive: true});
  }
});
