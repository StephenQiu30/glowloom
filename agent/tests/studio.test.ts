import {publicResearchTopic} from '../src/modules/mcp/public-research.helper.js';
import {it, expect} from '@jest/globals';
import {randomUUID} from 'node:crypto';
import {
  studioDigest,
  studioExperts,
} from '../src/modules/agent/studio.helper.js';
import {turnLimit} from '../src/modules/tool-calling/media-turn.policy.js';
it('projects scoped receipts without private drafts', () => {
  const operation_id = randomUUID();
  const result = {
    canvas_id: null,
    has_more: true,
    script_available: false,
    operations: [
      {
        operation_id,
        status: 'running',
        capability: 'image.generate',
        cancel_requested: true,
        draft: 'private',
      },
    ],
  };
  const digest = studioDigest({
    content: [{text: JSON.stringify({status: 'completed', result})}],
  });
  expect(digest).toContain(operation_id);
  expect(digest).not.toContain('private');
  expect(studioDigest({status: 'failed', result})).toBeUndefined();
  expect(
    studioDigest({...result, operations: [{operation_id: 'spoof'}]}),
  ).toBeUndefined();
});
it('offers the studio roster without requiring a user command', () => {
  expect(studioExperts.map(x => x.role)).toEqual([
    'scriptwriter',
    'asset_director',
    'production',
    'continuity_reviewer',
  ]);
  expect(turnLimit('我们上次做到哪里了？')).toBe('status');
});
it('permits topic extraction from natural language without exporting hidden context', () => {
  const goal = '帮我考证民国时期的上海服饰，参考「一段对白」';
  expect(publicResearchTopic(goal, {query: '民国 上海 服饰'})).toBe(true);
  for (const query of ['一段对白', '其他项目资料', 'sk-secret', '12345678910'])
    expect(publicResearchTopic(goal, {query})).toBe(false);
  expect(publicResearchTopic('不要联网，上海服饰', {query: '上海服饰'})).toBe(
    false,
  );
});

it.each([
  '不要搜索',
  '请勿上网',
  '只根据剧本',
  '不要对外检索',
  '未公开',
  "don't search",
])('honors %s before automatic research', instruction => {
  expect(
    publicResearchTopic(instruction + '，上海服饰', {query: '上海服饰'}),
  ).toBe(false);
});
it('rejects partial credentials and identifiers from the current question', () => {
  const goal = '上海服饰 sk-hiddenvalue 4c21bfea-897f-4fa0-92d8-a470021ca0bd';
  for (const query of ['hiddenvalue', '4c21bfea'])
    expect(publicResearchTopic(goal, {query})).toBe(false);
});
