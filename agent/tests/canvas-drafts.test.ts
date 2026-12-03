import { randomUUID } from 'node:crypto';
import {
  parseDraftResult,
  writeCanvasDrafts,
} from '../src/modules/session/canvas-drafts.helper.js';

import { expect, it } from '@jest/globals';

import { mockFn } from './test-mocks.js';

const card = {
  kind: 'script' as const,
  title: '第一场',
  text: '阿渡把铜铃留在书房。',
};

it('accepts the selected card type and keeps requests for further input in the conversation', () => {
  const allowed = new Set(['script'] as const);
  expect(
    parseDraftResult(
      JSON.stringify({ reply: '已拆解', cards: [card] }),
      allowed,
    )?.cards,
  ).toEqual([card]);
  expect(
    parseDraftResult(
      JSON.stringify({ reply: '请补充剧本', cards: [] }),
      allowed,
    )?.cards,
  ).toEqual([]);
  expect(
    parseDraftResult(
      JSON.stringify({ reply: '未经选择', cards: [{ ...card, kind: 'shot' }] }),
      allowed,
    ),
  ).toBeUndefined();
});

it('keeps the original operation and payload through a canvas contention retry', async () => {
  const run = randomUUID();
  const original = randomUUID();
  const canvas = randomUUID();
  const execute = mockFn()
    .mockResolvedValueOnce({
      isError: true,
      content: [{ type: 'text', text: 'collaboration baseline changed' }],
    })
    .mockResolvedValueOnce({
      content: [
        {
          type: 'text',
          text: JSON.stringify({
            status: 'completed',
            result: { status: 'reused', canvas_id: canvas },
          }),
        },
      ],
    });
  await expect(
    writeCanvasDrafts(
      { glowloom_canvas_append_drafts: { execute } },
      run,
      original,
      [card],
      new AbortController().signal,
    ),
  ).resolves.toEqual({ status: 'reused', canvas_id: canvas });
  expect(execute).toHaveBeenCalledTimes(2);
  expect(execute.mock.calls[0]).toEqual(execute.mock.calls[1]);
  expect(execute.mock.calls[0]?.[0]).toMatchObject({
    source_run_id: original,
    cards: [card],
  });
});
