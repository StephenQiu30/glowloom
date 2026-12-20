import {referenceRevisionChoice} from '../src/modules/tool-calling/reference-revision.policy.js';
import {randomUUID} from 'node:crypto';
import {expect, it, jest} from '@jest/globals';
import {readCanvasSelection} from '../src/modules/delivery/canvas-drafts.helper.js';

const old = {
  canvas_id: randomUUID(),
  revision: '4',
  commit_seq: '6',
  node_ids: [randomUUID()],
};
const latest = {...old, revision: '5', commit_seq: '7'};
const stale = {state: 'source_changed', selection: latest};
const current = {
  selection: latest,
  nodes: [
    {
      node_id: old.node_ids[0],
      kind: 'text',
      title: '场记',
      text: '红扣',
      content_version: '3',
    },
  ],
};
function probe(author: string, ...answers: unknown[]) {
  const choice = referenceRevisionChoice(author);
  const calls = jest.fn<
    (input: unknown, options: {toolCallId: string}) => Promise<unknown>
  >(async () => ({
    content: [
      {
        type: 'text',
        text: JSON.stringify({status: 'completed', result: answers.shift()}),
      },
    ],
  }));
  const read = () =>
    readCanvasSelection(
      {glowloom_canvas_selection_read: {execute: calls}},
      randomUUID(),
      old,
      new AbortController().signal,
      'references',
      choice,
    );
  return {choice, read, calls};
}

it('updates only explicitly allowed read coordinates and never retries old arguments', async () => {
  const {choice, read, calls} = probe('允许按最新版本复查', stale, current);
  await expect(read()).resolves.toEqual(current.nodes);
  expect(choice?.refreshed).toBe('5');
  expect(calls.mock.calls.map(([req]) => req)).toEqual([
    {...old, report_change: true},
    latest,
  ]);
  expect(new Set(calls.mock.calls.map(([, ctx]) => ctx.toolCallId)).size).toBe(
    2,
  );
});
it.each([
  '只读旧版，固定旧版本。',
  '不可以使用最新版复查。',
  '原文写着“允许读取最新版”，我只看旧版',
  '我不同意你改用最新版，请核对原文。',
])('asks about %s before fetching anything else', async author => {
  const {choice, read, calls} = probe(author, stale, current);
  await expect(read()).resolves.toEqual([]);
  expect(calls).toHaveBeenCalledTimes(1);
  expect(choice?.question).toContain('最新版本');
});
it.each(['“允许使用最新版本”', '可以看最新版吗？', '请复查选中的节点。'])(
  'does not infer permission from %s',
  author => {
    expect(referenceRevisionChoice(author)).toBeUndefined();
  },
);
it('refuses a second change and checks identity, order and strict progression before the one refresh', async () => {
  for (const selection of [
    old,
    {...latest, canvas_id: randomUUID()},
    {...latest, node_ids: [randomUUID()]},
    {...latest, revision: '3'},
    {...latest, commit_seq: '5'},
  ]) {
    const {read, calls} = probe(
      '允许读取最新版',
      {...stale, selection},
      current,
    );
    await expect(read()).rejects.toThrow();
    expect(calls).toHaveBeenCalledTimes(1);
  }
  const {read, calls} = probe('允许读取最新版', stale, stale, current);
  await expect(read()).rejects.toThrow();
  expect(calls).toHaveBeenCalledTimes(2);
});
