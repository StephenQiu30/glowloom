import { randomUUID } from 'node:crypto';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Mastra } from '@mastra/core';
import { InMemoryStore } from '@mastra/core/storage';
import { resourceDirectory } from '../src/config.js';
import {
  canvasStageStepId,
  canvasWorkflowSchema,
  createCanvasWorkflow,
} from '../src/mastra/canvas-workflow.js';
import { PipelineRegistry } from '../src/mastra/pipeline-engine.js';
import {
  pinnedSkillSchema,
  pinSkill,
  SkillRegistry,
  skillWorkspace,
} from '../src/skills/loader.js';

import { describe, expect, it } from '@jest/globals';

describe('canvas Skill execution', () => {
  it('opens attachments from exactly the pinned stage packages, including inert script text and binary bytes', async () => {
    const root = resourceDirectory('tests/fixtures/skills');
    const registry = new SkillRegistry([root]);
    await registry.reload();
    const definitions = await new PipelineRegistry([
      resourceDirectory('tests/fixtures/pipelines'),
    ]).reload(registry);
    const names = new Set(
      definitions.flatMap((item) => item.stages.map((stage) => stage.skill)),
    );
    const selected = (await registry.discover()).filter((pkg) =>
      names.has(pkg.name),
    );
    expect(selected.map((s) => s.name)).toEqual(['fixture-review']);
    const files = new Map([
      [
        'SKILL.md',
        Buffer.from(
          '---\nname: attachment-sample\ndescription: Isolated attachment fixture\n---\n\nRead the attached files.',
        ),
      ],
      ['scripts/example.mjs', Buffer.from('export const marker = "fixture";')],
      ['assets/sample.bin', Buffer.from([0, 255, 3])],
    ]);
    const workspace = await skillWorkspace([
      ...selected,
      pinSkill('attachment-sample', files),
    ]);
    expect(await workspace.skills?.list()).toHaveLength(2);
    expect(
      await workspace.skills?.getAsset('fixture-review', 'references/check.md'),
    ).toEqual(
      await readFile(path.join(root, 'fixture-review', 'references/check.md')),
    );
    for (const file of ['scripts/example.mjs', 'assets/sample.bin'])
      expect(
        await workspace.skills?.getAsset('attachment-sample', file),
      ).toEqual(files.get(file));
  });

  it('discovers a replacement at runtime while a serialized run keeps its original bytes', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'glowloom-skills-'));
    try {
      const dir = path.join(root, 'test-skill');
      await mkdir(path.join(dir, 'references'), { recursive: true });
      await writeFile(
        path.join(dir, 'SKILL.md'),
        '---\nname: test-skill\ndescription: A test Skill package\n---\n\nUse references/input.md.\n',
      );
      const attachment = path.join(dir, 'references/input.md');
      await writeFile(attachment, 'original');
      const registry = new SkillRegistry([root]);
      const [before] = await registry.discover();
      await writeFile(attachment, 'replacement');
      const [after] = await registry.discover();
      expect(after?.digest).not.toEqual(before?.digest);
      await rm(dir, { recursive: true });
      expect(await registry.discover()).toEqual([]);
      const first = await skillWorkspace([
        pinnedSkillSchema.parse(JSON.parse(JSON.stringify(before))),
      ]);
      const second = await skillWorkspace([
        pinnedSkillSchema.parse(JSON.parse(JSON.stringify(after))),
      ]);
      expect(
        (
          await first.skills?.getAsset('test-skill', 'references/input.md')
        )?.toString(),
      ).toBe('original');
      expect(
        (
          await second.skills?.getAsset('test-skill', 'references/input.md')
        )?.toString(),
      ).toBe('replacement');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('persists one native step per pinned node and supplies only its declared inputs', async () => {
    const graph = {
      id: 'group',
      nodes: [
        {
          id: 'init',
          skill: 'novel-script',
          title: 'Unrelated',
          task: 'Private notes',
          after: [],
        },
        {
          id: '__proto__',
          skill: 'novel-script',
          title: 'Script',
          task: 'Generate a script',
          after: [],
        },
        {
          id: 'collect-results',
          skill: 'short-drama-review',
          title: 'Review',
          task: 'Use the edited input',
          after: ['设定/一.镜', '__proto__'],
        },
        {
          id: '设定/一.镜',
          skill: 'character-refs',
          title: 'Reference',
          task: 'Generate character direction',
          after: [],
        },
      ],
    };
    const storage = new InMemoryStore();
    const workflow = createCanvasWorkflow(graph, async (node, inputs) => ({
      nodeId: node.id,
      title: node.title,
      text: [node.task, ...inputs.map((input) => input.text)].join(' / '),
      skillDigest: 'a'.repeat(64),
    }));
    for (const node of graph.nodes) node.task = 'Edited after admission';
    workflow.__registerMastra(new Mastra({ storage }));
    const runId = randomUUID();
    const run = await workflow.createRun({ runId });
    const result = await run.start({ inputData: { runId } });
    expect(result.status).toBe('success');
    if (result.status !== 'success') throw new Error('Canvas workflow failed');
    expect(result.result.results.map((node) => node.nodeId)).toEqual([
      'init',
      '__proto__',
      '设定/一.镜',
      'collect-results',
    ]);
    expect(result.result.results[0]?.text).toBe('Private notes');
    expect(result.result.results[3]?.text).toBe(
      'Use the edited input / Generate character direction / Generate a script',
    );
    const snapshot = await workflow.getWorkflowRunById(runId);
    for (const artifact of result.result.results) {
      expect(
        snapshot?.steps?.[canvasStageStepId(artifact.nodeId)],
      ).toMatchObject({
        status: 'success',
        output: artifact,
      });
    }

    graph.nodes[1]?.after.push('collect-results');
    expect(
      canvasWorkflowSchema.safeParse(graph).error?.issues[0]?.message,
    ).toContain('cycle');
  });

  it.each([
    { text: '   ' },
    { nodeId: 'another-source' },
    { title: 'An unrelated title' },
    { skillDigest: 'unversioned' },
  ])(
    'marks an invalid node artifact failed and never executes its dependent',
    async (invalid) => {
      const stage = {
        id: 'source',
        title: 'Source',
        skill: 'novel-script',
        task: 'Extract facts',
        after: [],
      };
      const graph = {
        id: 'group',
        nodes: [stage, { ...stage, id: 'review', after: ['source'] }],
      };
      const calls: string[] = [];
      const workflow = createCanvasWorkflow(graph, async (node) => {
        calls.push(node.id);
        return {
          nodeId: node.id,
          title: node.title,
          text: 'Draft',
          skillDigest: 'a'.repeat(64),
          ...invalid,
        };
      });
      workflow.__registerMastra(new Mastra({ storage: new InMemoryStore() }));
      const runId = randomUUID();
      const run = await workflow.createRun({ runId });
      const result = await run.start({ inputData: { runId } });
      expect(result.status).toBe('failed');
      expect(result.steps[canvasStageStepId('source')]).toMatchObject({
        status: 'failed',
      });
      expect(calls).toEqual(['source']);
      const snapshot = await workflow.getWorkflowRunById(runId);
      expect(
        Object.values(snapshot?.steps ?? {})
          .flat()
          .filter((step) => step.status === 'failed'),
      ).toHaveLength(1);
    },
  );
});
