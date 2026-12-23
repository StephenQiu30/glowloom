import {randomUUID} from 'node:crypto';
import {expect, it} from '@jest/globals';
import type {ToolResultMessage} from '@earendil-works/pi-ai';
import {
  referenceResult,
  projectReferenceFrames,
} from '../src/modules/tool-calling/reference-content.helper.js';
import {ContextCompactorService} from '../src/modules/context/context-compactor.service.js';
import {TokenBudgetService} from '../src/modules/context/token-budget.service.js';

const name = 'glowloom_media_reference_inspect';
const image = {type: 'image', mimeType: 'image/jpeg', data: '/9j/2Q=='};
const pin = {asset_id: randomUUID(), revision: 3, media_kind: 'video'};
const text = {type: 'text', text: '1350 ms'};
function reply(result: unknown) {
  return {
    content: [
      {type: 'text', text: JSON.stringify({status: 'completed', result})},
    ],
  };
}
const value = {
  ...pin,
  sha256: '7'.repeat(64),
  content: [text, image, text, image, text, image],
};
function tool(
  id: string,
  request = pin,
  raw: unknown = reply(value),
): ToolResultMessage {
  const parsed = referenceResult(name, request, raw);
  if (!parsed) throw Error('fixture');
  return {
    role: 'toolResult',
    toolCallId: id,
    toolName: name,
    timestamp: 0,
    ...parsed,
  };
}

it('groups frames after parallel replies and drops earlier reads without changing the session transcript', () => {
  const a = tool('a'),
    b = tool('b');
  const other = {...pin, asset_id: randomUUID(), media_kind: 'image'};
  const c = tool('c', other, reply({...value, ...other, content: [image]}));
  const projected = projectReferenceFrames([a, b, c]);
  expect(projected.map(p => p.role)).toEqual([
    'toolResult',
    'toolResult',
    'toolResult',
    'user',
  ]);
  expect(JSON.stringify(projected.slice(0, 3))).not.toContain('/9j/');
  expect(JSON.stringify(projected[0])).not.toContain('1350');
  expect(JSON.stringify(projected.at(-1)).match(/image\/jpeg/g)).toHaveLength(
    4,
  );
  expect(a.content).toHaveLength(4);
  expect(JSON.stringify(projected[1])).toContain('1350 ms');
  const withdrawn = tool('e', pin, {isError: true});
  expect(JSON.stringify(projectReferenceFrames([a, withdrawn]))).not.toMatch(
    /1350|9j\//,
  );
});

it('rejects URL injection, added frames, stale pins and invalid envelopes', () => {
  expect(referenceResult('third_party', pin, reply(value))).toBeUndefined();
  for (const raw of [
    reply({...value, revision: 4}),
    reply({...value, asset_id: randomUUID()}),
    reply({...value, content: [...value.content, image]}),
    reply({
      ...value,
      content: [image, image, {...image, data: 'https://private.invalid'}],
    }),
    {content: [{type: 'text', text: 'oops'}]},
  ]) {
    const bad = tool('b', pin, raw);
    expect(bad.isError).toBe(true);
    expect(JSON.stringify(bad.content)).not.toMatch(/private|9j\//);
  }
});

it('charges frames to the context estimate and refuses truncated reference documents', () => {
  const compactor = new ContextCompactorService(new TokenBudgetService());
  expect(() => compactor.compactInLoopMessages([tool('a')], 2048)).toThrow(
    '参考内容',
  );
  const doc = {...pin, media_kind: 'document'};
  const body = 'x'.repeat(25000) + '文档末尾';
  const large = tool(
    'd',
    doc,
    reply({...value, ...doc, content: [{type: 'text', text: body}]}),
  );
  expect(JSON.stringify(large.content)).toContain('文档末尾');
  expect(() => compactor.compactInLoopMessages([large], 500)).toThrow(
    '参考内容',
  );
  expect(compactor.compactInLoopMessages([large], 16000).messages[0]).toBe(
    large,
  );
});
