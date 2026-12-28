import {expect, it} from '@jest/globals';
import {hashContent} from '../src/modules/session/session-identity.helper.js';
import {sessionTitle} from '../src/modules/session/session-title.helper.js';

const instruction =
  '只写 8 个文字分镜，直接在当前画布新增 8 个独立分镜节点，保留原有节点。不要生成任何图片、视频或音频，不要调用媒体生成工具。';
const goal =
  instruction +
  '清晨的海岬，灯塔守夜人修好一台旧收音机，听到故友留下的口信，最后向远处的归船挥手。每镜写标题、景别、运镜、时长、画面描述和对白。';
const answer =
  '先清晨在海岬灯塔守夜人修好旧收音机，再收听到故友留下的口信，最后向远处归船挥手。';
function row(
  prompt = goal,
  content = answer,
  title = '新会话',
  status = 'completed',
) {
  const session = {title, canvasId: 'canvas'};
  return {
    ...session,
    contentHash: hashContent(session),
    runs: [{goal: prompt, status, publicMessages: [{content}]}],
  };
}

it('shares a concise topic between legacy sessions and new conversations', () => {
  const title = sessionTitle(row());
  expect(title).toContain('收音机');
  expect(title).toContain('分镜');
  expect(title).not.toMatch(/只写|当前画布|不要|调用|工具/);
  expect(title.length).toBeLessThanOrEqual(20);
  expect(sessionTitle(row(goal, answer, goal.slice(0, 60)))).toBe(title);
  expect(
    sessionTitle(
      row(instruction + '大雪封山，邮差把信送进村子。', '山村邮差送信'),
    ),
  ).not.toBe(title);
});

it('uses public output and distinguishes failed attempts without leaking errors', () => {
  expect(sessionTitle(row('请给我写一个剧本', '《雪夜来信》'))).toBe(
    '雪夜来信 · 剧本',
  );
  const failed = sessionTitle(row(goal, '《不应显示》', '新会话', 'failed'));
  expect(failed).toContain('未完成');
  expect(failed).not.toContain('不应显示');
  expect(failed).not.toBe(sessionTitle(row()));
});

it('respects custom names and edits even when renamed to match a former prompt', () => {
  expect(sessionTitle(row(goal, answer, '我的片单'))).toBe('我的片单');
  const renamed = {...row(), title: goal.slice(0, 60)};
  expect(sessionTitle(renamed)).toBe(renamed.title);
  expect(sessionTitle({...row(), runs: []})).toBe('新会话');
});

it('keeps a usable subject without generating titles from links or code', () => {
  expect(
    sessionTitle(row('请帮我写一个关于海边咖啡店的广告脚本', '')),
  ).toContain('海边咖啡店');
  expect(sessionTitle(row('https://example.com/private', '```secret```'))).toBe(
    '创作对话',
  );
});

it('prefers the story over shot sequencing', () => {
  expect(
    sessionTitle(
      row('灯塔夜航，先远景后近景。' + instruction, '远景后近景。听见收音机。'),
    ),
  ).toBe('灯塔夜航 · 分镜');
});
