import {expect, it} from '@jest/globals';
import {parseDraftResult} from '../src/modules/skill/skill-draft-result.parser.js';
import {
  dialogueLength,
  requestsStoryboard,
  requestedShotCount,
  turnLimit,
} from '../src/modules/tool-calling/media-turn.policy.js';
import {prepareDelivery} from '../src/modules/delivery/run-delivery.service.js';
import type {PinnedSkill} from '../src/modules/skill/skill-definition.loader.js';

it('takes explicit single-line length constraints only from author instructions', () => {
  expect(
    dialogueLength('用四个字重写这句对白，更克制。仅返回新对白。'),
  ).toEqual({count: 4, maximum: false});
  expect(dialogueLength('改成八字以内。')).toEqual({count: 8, maximum: true});
  expect(dialogueLength('用四个字说出约定。')).toEqual({
    count: 4,
    maximum: false,
  });
  expect(dialogueLength('不超过 10 个字。')).toEqual({
    count: 10,
    maximum: true,
  });
  for (const request of [
    '别用四个字。',
    '这句的“用四个字”保留。',
    '说话更克制。',
    '四个字左右。',
    '改成八字或十字。',
    '用四个字还是用六个字？',
    '用四个字还是保留原句',
    '约用四个字。',
    '用三个字以上。',
    '不要用四个字。',
  ])
    expect([request, dialogueLength(request)]).toEqual([request, undefined]);
});

it('recognizes a direct request for new shots, never a discussion or an instruction inside dialogue', () => {
  for (const goal of [
    '把这场戏拆成两镜',
    '把灯塔夜航拆分镜',
    '请把这场告别戏拆成 3 个分镜',
    '写三镜分镜，雨夜。',
    '拆分镜',
    '为这段剧本生成分镜脚本',
    '拆出四个镜头',
    '帮我做一份分镜表',
    '给我生成一份分镜脚本',
    '请把这个片段拆成六个镜头。',
    '拆成两镜。第二镜她说“该走了。”',
    '请帮我把这个故事拆分成 6 个镜头。',
    '把这个片段拆分为三镜。',
    '把上面的剧本做成分镜脚本。',
    '把故事改编成一份分镜表。',
    '请帮我把这段改写成三镜分镜。',
    '把这场戏转成4个分镜。',
  ])
    expect([goal, requestsStoryboard(goal)]).toEqual([goal, true]);
  for (const goal of [
    '怎么拆分镜',
    '她说：“拆分镜。”',
    '对白是‘请把这场戏拆成两镜。’',
    "引用 '帮我拆分镜。'",
    '请只给我文字，拆成两镜',
    '先别写入画布，拆成两镜',
    '只在这里回复，生成分镜脚本',
    '不要在画布上创建任何节点，拆分镜',
    '用 Markdown 给我写分镜',
    '介绍一下分镜',
    '不要拆分镜',
    '别拆分镜',
    '暂时不拆分镜',
    '不必写分镜',
    '他让我拆分镜',
    '她说，帮我拆分镜',
    '帮我做镜',
    '请用文字回复，别上画布，拆成三镜',
    '只讨论怎么拆分镜，不要写入画布',
    '只在对话里写分镜',
    '拆分镜，先不要改画布',
    '替换第二镜的对白',
    '这段话里有“写分镜”吗？',
    '给分镜打分',
    '帮我写分镜并生成视频',
    '给这张分镜生成图片',
    '如果要拆分镜，应该怎么做',
    '拆分镜前应该准备什么',
    '把分镜写成剧本',
    '生成分镜图',
    '把第一个分镜改成特写',
    '分镜头脚本是什么意思',
    '剧本：请把这场戏拆成两镜。',
    '先别把这段戏拆成两镜。',
    '不想把上面的剧本做成分镜脚本。',
    '我没让你把这场戏拆成两镜。',
    '请勿将场景拆分为三镜。',
    '她说，把故事改编成一份分镜表。',
    '回答我能否把这段转成4个分镜。',
    '别把人家的对白“拆分成两镜”当成指令。',
    '只要创作思路，禁止把故事写成分镜脚本。',
  ])
    expect([goal, requestsStoryboard(goal)]).toEqual([goal, false]);
});

it('keeps an explicit text storyboard when only media generation is forbidden', async () => {
  const pin = {name: 'short-drama-storyboard', digest: 'a'.repeat(64)};
  const pinPkg = {
    ...pin,
    runtime: {
      deliveryKinds: ['shot'],
      tools: [],
      mcpServers: [],
      studioPhrases: [],
    },
  } as unknown as PinnedSkill;
  const target = {source_run_id: 'run', canvas_id: 'canvas'};
  const goal =
    '只写 8 个文字分镜，直接在当前画布新增 8 个独立分镜节点，保留原有节点。' +
    '不要生成任何图片、视频或音频，不要调用媒体生成工具。清晨的海岬，守夜人修好收音机。';
  const plan = await prepareDelivery(
    {builtin_skills: [pin]},
    [pinPkg],
    undefined,
    async () => target,
    turnLimit(goal),
    undefined,
    goal,
  );
  expect(plan.draftTarget).toEqual(target);
  expect([...plan.draftKinds]).toEqual(['shot']);
  expect(plan.requestedShots).toBe(8);
  expect(requestsStoryboard(goal)).toBe(true);
  expect(requestsStoryboard('拆成两镜，写入画布。不要生成视频。')).toBe(true);
  for (const other of [
    '拆成两镜，不要生成图片、视频或音频，也不要写入画布。',
    '不要生成分镜，只在对话里给我建议。',
    '拆成两镜。不要生成视频，生成两张图片。',
    '拆成两镜，不要生成图片和分镜。',
    '请不要生成视频和音频，也不要调用任何工具，拆成两镜。',
    '她说“请拆成两镜，不要生成图片或视频”。',
  ])
    expect([other, requestsStoryboard(other)]).toEqual([other, false]);
});

const shot = {
  kind: 'shot',
  title: '灯塔',
  framing: '远景',
  movement: '横移',
  duration_seconds: 2.5,
  description: '雾散。',
  dialogue: '无',
};
it('restricts explicit totals without misreading dialogue, ordinal shot numbers or ranges', () => {
  for (const [request, expected] of [
    ['写三镜分镜，第一镜是远景，第二镜是近景。', 3],
    ['把这段拆成两镜。', 2],
    ['拆成 12 个分镜', 12],
    ['把这个故事拆分成 6 个镜头。', 6],
    ['把这段改写成三镜分镜。', 3],
    ['把这个片段拆分为三镜。', 3],
    ['把这场戏转成4个分镜。', 4],
    ['雨夜，总共十二个镜头。', 12],
    ['雨夜，两镜。', 2],
    ['这次给我一份分镜表', undefined],
    ['“拆成两镜”这句话。', undefined],
    ['把第一镜、第二镜调整一下', undefined],
    ['拆成三至五镜', undefined],
    ['先拆三镜，再给五镜备选', undefined],
    ['大概三镜左右', undefined],
    ['给我一组分镜，每场三镜', undefined],
  ])
    expect([request, requestedShotCount(String(request))]).toEqual([
      request,
      expected,
    ]);
});
const parse = (card: unknown) =>
  parseDraftResult(
    JSON.stringify({reply: '两镜', cards: [card]}),
    new Set(['shot']),
  );
it('accepts one separate lead-in before a complete storyboard without guessing missing or conflicting fields', () => {
  const source = JSON.stringify({
    reply: '先拾起手机，再听到自己的声音。',
    cards: [
      {...shot, description: '屏幕只有数字 0713。'},
      {...shot, title: '听筒', framing: '近景', dialogue: '“别回头。”'},
    ],
  });
  const read = (text: string) =>
    parseDraftResult(text, new Set(['shot']), 'storyboard');
  const lead = '先林澈捡起旧手机，再贴到耳边，分成两镜。';
  const raw = lead + '\n\n' + source;
  const normalized = read(raw);
  expect(normalized?.cards).toHaveLength(2);
  expect(normalized).toEqual(read(source));
  expect(normalized?.cards[0]?.text).toContain('0713');
  expect(normalized?.cards[1]?.text).toContain('“别回头。”');
  expect(read(lead + '\r\n```json\n' + source + '\n```')).toEqual(normalized);
  expect(parseDraftResult(raw, new Set(['shot']))).toBeUndefined();
  for (const invalid of [
    source + '\n' + source,
    '说明 {}\n' + source,
    lead + '\n另一份\n' + source,
    '字'.repeat(257) + '\n' + source,
    raw + '\n后记',
    raw.slice(0, -1),
    raw.replace(',"dialogue":"无"', ''),
    raw.replace('"kind":"shot"', '"kind":"script"'),
    raw.replace('"reply":', '"onClick":"unknown","reply":'),
    raw.replace('"duration_seconds":2.5', '"duration_seconds":0'),
  ])
    expect(read(invalid)).toBeUndefined();
});

it('preserves typed storyboard fields in one editable source and rejects malformed field data', () => {
  expect(parse(shot)?.cards[0]).toEqual({
    kind: 'shot',
    title: '灯塔',
    text: '景别：远景\n运镜：横移\n时长：2.5 秒\n画面描述：雾散。\n对白：无',
  });
  expect(parse({...shot, dialogue: ''})?.cards[0]?.text).toContain('对白：无');
  expect(parse({...shot, dialogue: undefined})).toBeUndefined();
  expect(
    parse({...shot, title: '本镜动作', description: '把灯移到窗前。'})?.cards[0]
      ?.title,
  ).toBe('把灯移到窗前');
  expect(
    parse({
      ...shot,
      title: '本镜动作',
      description: '把灯移到窗前，低语“晚安。”',
      dialogue: '晚安。',
    })?.cards[0]?.title,
  ).toBe('把灯移到窗前');
  expect(
    parse({
      ...shot,
      dialogue: '你回来了。',
      description: '守塔人把灯移到窗前，回应‘你回来了。’',
    })?.cards[0]?.text,
  ).toContain('画面描述：守塔人把灯移到窗前，回应。\n对白：你回来了。');
  expect(
    parse({
      ...shot,
      dialogue: '你回来了。',
      description: '墙上写着“你回来了。”',
    })?.cards[0]?.text,
  ).toContain('画面描述：墙上写着“你回来了。”');
  for (const [description, expected] of [
    ["他轻声说'你回来了'。", '他轻声说。'],
    ['他在窗口站定，保留原话‘你回来了。’', '他在窗口站定。'],
    ['他低语“你回来了”，手里的书落在地上。', '他低语，手里的书落在地上。'],
    ['墙上写着“你回来了”。', '墙上写着“你回来了”。'],
    ['她低语“你回来了没有”。', '她低语“你回来了没有”。'],
  ]) {
    expect(
      parse({...shot, dialogue: '你回来了。', description})?.cards[0]?.text,
    ).toContain('画面描述：' + expected + '\n对白：你回来了。');
  }
  for (const patch of [
    {duration_seconds: -1},
    {duration_seconds: 0},
    {movement: ' \n'},
    {movement: '运镜'},
    {framing: '景别'},
    {dialogue: '原句或无'},
    {description: '该动作对应的一个原文短句'},
    {description: 'a\n对白：改写'},
    {description: ' '},
    {dialogue: ' '.repeat(30)},
    {onClick: 'inject'},
    {text: 'duplicate'},
  ])
    expect(parse({...shot, ...patch})).toBeUndefined();
  expect(
    parse({kind: 'shot', title: '旧版', text: '保留原文'})?.cards[0]?.text,
  ).toBe('保留原文');
});

it('requires a frozen matching skill and a writable canvas, with no fallback write in text-only turns', async () => {
  const pin = {name: 'short-drama-storyboard', digest: 'd'.repeat(64)};
  const shotRuntime = {
    deliveryKinds: ['shot'],
    tools: [],
    mcpServers: [],
    studioPhrases: [],
  };
  const pins = {builtin_skills: [pin]};
  const target = {source_run_id: 'run', canvas_id: 'canvas'};
  const prepare = (digest: string, limit?: 'draft') =>
    prepareDelivery(
      pins,
      [{...pin, digest, runtime: shotRuntime} as unknown as PinnedSkill],
      undefined,
      async () => target,
      limit,
    );
  expect((await prepare('e'.repeat(64))).draftTarget).toBeUndefined();
  expect((await prepare(pin.digest, 'draft')).draftTarget).toBeUndefined();
  expect(
    (
      await prepareDelivery(
        pins,
        [{...pin, runtime: shotRuntime} as unknown as PinnedSkill],
        undefined,
        async () => undefined,
      )
    ).draftTarget,
  ).toBeUndefined();
  const plan = await prepare(pin.digest);
  expect(plan.draftTarget).toEqual(target);
  expect(plan.instructions).toContain('duration_seconds');
  const authorize = (request: string) =>
    prepareDelivery(
      pins,
      [{...pin, runtime: shotRuntime} as unknown as PinnedSkill],
      undefined,
      async () => target,
      undefined,
      undefined,
      request,
    );
  expect((await authorize('雨夜，两镜。')).requestedShots).toBe(2);
  expect(
    (await authorize('拆成两镜，第二镜必须保留原话“你回来了。”'))
      .requiredDialogue,
  ).toEqual([{position: 2, text: '你回来了。'}]);
  expect(
    (await authorize('第 12 镜对白：“明天见。”')).requiredDialogue,
  ).toEqual([{position: 12, text: '明天见。'}]);
  expect(
    (await authorize('拆成两镜，第二镜没有人说“再见”')).requiredDialogue,
  ).toEqual([]);
  expect(
    (await authorize('拆成两镜，第二镜墙上写着“失物招领”')).requiredDialogue,
  ).toEqual([]);
  expect(
    (await authorize('只想讨论怎么拍这段分镜')).draftTarget,
  ).toBeUndefined();
  expect((await authorize('别拆分镜')).draftTarget).toBeUndefined();
  expect(
    (await authorize('不要生成任何图片、视频或音频。')).draftTarget,
  ).toBeUndefined();
  expect((await authorize('只在对话里给我分镜')).draftTarget).toBeUndefined();
  expect(
    (await authorize('为第一镜写一个首帧提示词')).draftTarget,
  ).toBeUndefined();
  expect((await authorize('一个人在雨中告别，拆分镜。')).draftTarget).toEqual(
    target,
  );
  expect((await authorize('剧本：守塔人在夜里点灯。')).draftTarget).toEqual(
    target,
  );
});
