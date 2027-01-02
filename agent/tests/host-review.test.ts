import {episodeSelection} from '@/modules/context/review-scope.helper.js';
import {randomUUID} from 'node:crypto';
import {expect, it} from '@jest/globals';
import {
  evidenceReviewInstructions,
  RunEvidence,
} from '@/modules/context/run-evidence.store.js';
import {
  prepareReview,
  requestedEpisodes,
} from '@/modules/agent/host-review.helper.js';

it('extracts explicit lists, English episode headings and ranges once', () => {
  expect(
    requestedEpisodes('比较第3、9、37集以及第20、25、27集，核对 EPISODE 9'),
  ).toEqual([3, 9, 37, 20, 25, 27]);
  expect(requestedEpisodes('第 1 集和第 9 集，EPISODE 12')).toEqual([1, 9, 12]);
  expect(requestedEpisodes('Episodes 1–3')).toEqual([1, 2, 3]);
  expect(requestedEpisodes('EP9 & EP10')).toEqual([9, 10]);
  expect(requestedEpisodes('第 2–4 集')).toEqual([2, 3, 4]);
  expect(requestedEpisodes('核对第 20 行和第 200 字')).toEqual([]);
});

it('uses the delivery contract for each judgment without seeding a fake citation', () => {
  const instructions = evidenceReviewInstructions(3);
  expect(instructions).toContain('至少 3 个不同分集');
  expect(instructions).toContain('insufficient');
  expect(instructions).toContain('互相排斥');
  expect(instructions).not.toMatch(/\bE\d+\b/);
  expect(evidenceReviewInstructions()).not.toContain('不同分集');
});

it('offers a continuation only for a verified prefix of one explicit ascending range', () => {
  const request = '从第 1 集至第 60 集核对道具';
  const ledger = new RunEvidence();
  expect(ledger.reviewContinuation()).toBeUndefined();
  const read = (
    question: string,
    complete: number[],
    partial: number[] = [],
  ) => {
    const {first, last, forwardRange} = episodeSelection(question);
    ledger.recordReviewScope({
      first,
      last,
      forwardRange,
      complete,
      partial,
      requireQuotes: true,
      passages: new Map(
        [1, 2, 3, 4, 5].map(episode => [
          'E' + episode,
          {episode, text: 'private script'},
        ]),
      ),
    });
    return ledger.reviewContinuation();
  };
  expect(read(request, [1, 2, 3, 4])).toEqual({first: 1, through: 4, last: 60});
  expect(read('EPISODE 2 to 9', [2, 3], [4])).toEqual({
    first: 2,
    through: 3,
    last: 9,
  });
  expect(read(request, [1, 3])).toBeUndefined();
  expect(read(request, [1], [2])).toBeUndefined();
  expect(read(request, [1, 2, 3, 4, 5, 6])).toBeUndefined();
  expect(read('第1集和第9集', [1, 2])).toBeUndefined();
  expect(read('第1至2集和第8至9集', [1, 2])).toBeUndefined();
  expect(read('第1至2集', [1, 2])).toBeUndefined();
  expect(read('第10至1集', [1, 2])).toBeUndefined();
});

const version = randomUUID();
const episode = (no: number) => ({
  kind: 'episode',
  title: '## EPISODE ' + no,
  id: randomUUID(),
  parent_id: version,
  part: 1,
  version: 'a'.repeat(64),
  excerpt: '',
});
const pass = (ep: ReturnType<typeof episode>, part = 1) => ({
  ...ep,
  kind: 'episode_passage',
  part,
  excerpt: '不可信搜索片段',
});
function fixture(
  change = false,
  excerpts: string[] = [],
  context?: string,
  structured?: {
    pin: Record<string, unknown>;
    source: Record<string, unknown>;
    position: Record<string, unknown>;
    gap?: number;
  },
) {
  const ledger = new RunEvidence();
  const first = episode(1),
    ninth = episode(9);
  const calls: string[] = [];
  const read = async (name: string, args: Record<string, unknown>) => {
    calls.push(name);
    const ep =
      args.query === '第1集' || args.query === first.id || args.id === first.id
        ? first
        : ninth;
    const open = name === 'read_project_evidence';
    if (args.occurrences) {
      const episode_id = (args.occurrences as {episode_id: string}).episode_id;
      const candidate = {
        position: {episode_id},
        subject: {name: 'JON VALE'},
        object: {name: 'MIRA VALE'},
        relation: 'protects',
        polarity: 'positive',
        narrative: 'present',
        automatic: true,
        evidence: [
          {
            id: episode_id,
            kind: 'episode_passage',
            part: 1,
            quote: {text: 'JON VALE lifts MIRA VALE'},
          },
          ...(context
            ? [
                {
                  id: episode_id,
                  kind: 'episode_passage',
                  part: 2,
                  quote: {text: context},
                },
              ]
            : []),
        ],
      };
      const occurrences = {
        script_version_id: version,
        revision: 'a',
        coverage: {complete: false},
        items: [
          structured
            ? {
                ...candidate,
                position: {episode_id, ...structured.position},
                evidence: [structured.source],
              }
            : candidate,
        ],
      };
      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify({
              status: 'completed',
              result: {
                status: 'ok',
                items: structured ? [structured.pin] : [],
                occurrences,
              },
            }),
          },
        ],
      };
    }
    const part = Number(args.part ?? Number(args.after_part ?? 0) + 1);
    const firstPart = ep === first ? 0 : 2;
    const start =
      100 +
      (part === 1
        ? 0
        : Array.from(excerpts[firstPart] ?? '').length +
          (structured?.gap ?? 0));
    const excerpt = excerpts[firstPart + part - 1] ?? '已回读原文' + part;
    const item = open
      ? {
          ...pass(ep, part),
          ...(structured
            ? {
                start,
                end: start + Array.from(excerpt).length,
                position_unit: 'character',
              }
            : {}),
          excerpt,
          version: change ? 'b'.repeat(64) : ep.version,
        }
      : args.episode_id
        ? pass(ep, part)
        : ep;
    return ledger.observe(name, {
      content: [
        {
          type: 'text',
          text: JSON.stringify({
            status: 'completed',
            result: {
              status: 'ok',
              items: [item],
              ...(args.episode_id && part === 1 ? {next_after_part: 1} : {}),
            },
          }),
        },
      ],
    });
  };
  return {ledger, read, calls};
}
it.each([10, 14, 15])(
  'pages the records of the comparison pair before extending a range (%i calls)',
  async limit => {
    const ledger = new RunEvidence();
    const eps = [episode(1), episode(2), episode(3)];
    const pages: number[] = [];
    let calls = 0;
    const read = async (name: string, args: Record<string, unknown>) => {
      expect(++calls).toBeLessThanOrEqual(limit);
      const q = args.occurrences as
        {episode_id: string; cursor?: string} | undefined;
      const ep = eps.find(
        e =>
          e.id === (q?.episode_id ?? args.id ?? args.episode_id) ||
          args.query === '第' + requestedEpisodes(e.title)[0] + '集',
      )!;
      if (q) pages.push(eps.indexOf(ep) + 1);
      const result = q
        ? {
            status: 'ok',
            items: [],
            occurrences: {
              script_version_id: version,
              revision: 'a',
              coverage: {complete: false},
              ...(q.cursor ? {} : {next_cursor: 'next'}),
              items: [],
            },
          }
        : {
            status: 'ok',
            items: [
              args.id
                ? {...pass(ep), excerpt: 'A light flickers.'}
                : args.episode_id
                  ? pass(ep)
                  : ep,
            ],
          };
      return ledger.observe(name, {
        content: [
          {type: 'text', text: JSON.stringify({status: 'completed', result})},
        ],
      });
    };
    const prompt = await prepareReview(
      '请按顺序通读第1集至第3集，核对道具归属。',
      read,
      () => limit - calls,
      ledger,
      2,
    );
    expect(typeof prompt).toBe('string');
    expect(pages).toEqual([
      1,
      1,
      2,
      2,
      ...[3, 3].slice(0, Math.max(0, limit - 13)),
    ]);
    expect(ledger.reviewContinuation()).toEqual(
      limit === 15 ? undefined : {first: 1, through: 2, last: 3},
    );
    const summary = ledger.review(
      JSON.stringify({
        findings: [
          {
            judgment: 'insufficient',
            statement: '缺少交接依据。',
            citations: ['E1'],
          },
        ],
      }),
      2,
    );
    expect(summary).toContain(
      limit === 15 ? '所查关系中有人工确认 0 条' : '已查第 1 至 2 集的关系记录',
    );
    if (limit === 14) expect(summary).toContain('已读第 1 至 3 集正文');
    expect(ledger.reviewPairs).toEqual({
      first: 1,
      last: 3,
      missing: limit === 15 ? [1, 2] : [1],
      cited: [],
    });
    if (limit === 15) {
      expect(prompt).toContain('相邻');
      expect(prompt).not.toContain('优先交付一至三项');
    }
  },
);

it.each(['revision', 'cursor'])(
  'rejects a %s change or loop while paging the same episode',
  async fault => {
    const {read, ledger} = fixture();
    let pages = 0;
    const unreliable = async (name: string, args: Record<string, unknown>) => {
      const receipt = await read(name, args);
      if (args.occurrences) {
        const block = (receipt as {content: {text: string}[]}).content[0]!;
        const data = JSON.parse(block.text);
        const record = data.result.occurrences;
        pages++;
        record.next_cursor = pages % 2 ? 'A' : 'B';
        if (fault === 'revision' && pages > 1) record.revision = 'b';
        block.text = JSON.stringify(data);
      }
      return receipt;
    };
    await expect(
      prepareReview(
        '核对第1、9集道具归属',
        unreliable,
        () => 12 - pages,
        ledger,
        2,
      ),
    ).rejects.toThrow();
    expect(pages).toBe(fault === 'revision' ? 2 : 3);
    expect(ledger.reviewContinuation()).toBeUndefined();
  },
);

it('anchors short names, possessives and automatic relations to verified actions without mixing record and passage coverage', async () => {
  const first =
    'MIRA VALE and JON VALE enter.\nMira plays with her kite. Jon watches.';
  const next = 'JON VALE lifts MIRA VALE. Mira taps Jon’s watch.';
  const {read} = fixture(false, [first, '', next, 'Mira taps Jon’s watch.']);
  const prompt = await prepareReview(
    '核对第1、9集 mira 的道具与 Jon 的关系',
    read,
    () => 32,
  );
  if (typeof prompt !== 'string') throw new Error('expected a review');
  expect(prompt.split('\n')[0]).toContain('不要展示内部字段名');
  const data = JSON.parse(prompt.slice(prompt.indexOf('\n') + 1));
  expect(data.unreadIntervals).toEqual([{from: 2, to: 8}]);
  expect(data.citationGroups).toEqual([
    {episode: 1, citations: ['E1', 'E2']},
    {episode: 9, citations: ['E3', 'E4']},
  ]);
  expect(data.opened.map((page: {episode: number}) => page.episode)).toEqual([
    1, 1, 9, 9,
  ]);
  expect(data.focus).toEqual([
    {
      citation: 'E1',
      episode: 1,
      names: ['MIRA VALE', 'JON VALE'],
      lines: first.split('\n'),
    },
    {
      citation: 'E3',
      episode: 9,
      names: ['JON VALE', 'MIRA VALE'],
      lines: [next],
    },
  ]);
  expect(data.textGaps).toEqual([]);
  expect(data.records[0]).toMatchObject({
    confirmed: [],
    automatic: 1,
    suggestions: [],
  });
  expect(data.records[1]).toMatchObject({
    confirmed: [],
    relationCoverageComplete: false,
    suggestions: [
      {
        subject: 'JON VALE',
        relation: 'protects',
        object: 'MIRA VALE',
        citation: 'E3',
      },
    ],
  });
  expect(prompt).toContain('所有者');
});
it('reopens all the quotations behind a suggestion, including for Chinese questions without names', async () => {
  const action = 'JON VALE lifts MIRA VALE';
  const context = 'Mira is in danger.';
  for (const question of ['第1、9集的人物关系', '第1、9集 Jon 的关系']) {
    const {read} = fixture(
      false,
      [action, 'wrong context', action, context],
      context,
    );
    const prompt = await prepareReview(question, read, () => 32);
    if (typeof prompt !== 'string') throw new Error('expected a review');
    const data = JSON.parse(prompt.slice(prompt.indexOf('\n') + 1));
    expect(data.records[0]).toMatchObject({automatic: 1, suggestions: []});
    expect(data.records[1].suggestions).toEqual([
      expect.objectContaining({
        relation: 'protects',
        citation: 'E3',
        citations: ['E3', 'E4'],
      }),
    ]);
  }
});

it('anchors structured actions only to the same scene, revision and reopened source line', async () => {
  const scene = randomUUID(),
    id = randomUUID();
  const text = 'JON VALE lifts MIRA VALE';
  const intro = '🌧 On the roof. ';
  const start = 100 + Array.from(intro).length;
  const end = start + Array.from(text).length;
  const position = {scene_key: scene, structure_version: 4};
  const source = {
    id,
    kind: 'script_line',
    source_start: start,
    source_end: end,
    quote: {text},
  };
  const pin = {
    id,
    kind: 'script_line',
    title: 'Scene',
    parent_id: scene,
    part: 1,
    revision: 4,
    version: 'b'.repeat(64),
    start,
    end,
    position_unit: 'character',
    excerpt: text,
  };
  // The first episode has the words in a different line. The second
  // contains them at precisely the referenced Unicode offsets.
  const run = async (
    override: Record<string, unknown>,
    parts = [intro + text, 'end'],
    gap = 0,
  ) => {
    const {read} = fixture(
      false,
      [text + ' '.repeat(40), 'end', ...parts],
      undefined,
      {position, pin: {...pin, ...override}, source, gap},
    );
    const prompt = await prepareReview('第1、9集的人物关系', read, () => 32);
    if (typeof prompt !== 'string') throw new Error('expected a review');
    const data = JSON.parse(prompt.slice(prompt.indexOf('\n') + 1));
    expect(data.records[0]).toMatchObject({automatic: 1, suggestions: []});
    return data.records[1].suggestions;
  };
  expect(await run({})).toEqual([
    expect.objectContaining({relation: 'protects', citation: 'E3'}),
  ]);
  const split = [intro + 'JON VALE lifts ', 'MIRA VALE'];
  expect(await run({}, split)).toEqual([
    expect.objectContaining({citations: ['E3', 'E4']}),
  ]);
  expect(await run({}, split, 1)).toEqual([]);
  expect(
    await run({}, [intro + 'JON VALE lifts ', 'lifts MIRA VALE'], -6),
  ).toEqual([expect.objectContaining({citations: ['E3', 'E4']})]);
  expect(
    await run({}, [intro + 'JON VALE lifts ', 'calls MIRA VALE'], -6),
  ).toEqual([]);
  expect(await run({}, [intro + 'JON VALE leaves MIRA VALE', 'end'])).toEqual(
    [],
  );
  for (const override of [
    {draft: true},
    {revision: 5},
    {parent_id: randomUUID()},
    {id: randomUUID()},
    {start: start - 1},
    {position_unit: 'byte'},
  ]) {
    expect(await run(override)).toEqual([]);
  }
});

it('does not infer a unique full name when the same short name could identify two people', async () => {
  const {read} = fixture(false, ['MIRA VALE meets MIRA HILL. Mira nods.']);
  const prompt = await prepareReview('第1集 Mira', read, () => 32);
  expect(prompt).toContain('"focus":[]');
});
it('feeds only reopened current versions to the specialist and requires distinct episode citations', async () => {
  const {ledger, read, calls} = fixture();
  const evidence = await prepareReview(
    '核对第1、9集',
    read,
    () => 32,
    ledger,
    2,
  );
  expect(evidence).toContain('每项跨集判断至少引用 2 集');
  expect(evidence).toContain('同一项');
  if (typeof evidence !== 'string') throw new Error('missing evidence');
  const grouped = JSON.parse(evidence.slice(evidence.indexOf('\n') + 1));
  expect(grouped.citationGroups).toEqual([
    {episode: 1, citations: ['E1', 'E2']},
    {episode: 9, citations: ['E3', 'E4']},
  ]);
  expect(calls.filter(n => n === 'read_project_evidence')).toHaveLength(4);
  expect(evidence).toContain('已回读原文2');
  expect(evidence).not.toContain('不可信搜索片段');
  expect(ledger.sources).toHaveLength(4);
  const finding = (keys: string[]) =>
    JSON.stringify({
      findings: [{judgment: 'supported', statement: '已核查', citations: keys}],
    });
  expect(
    ledger.review('```json\n' + finding(['E1', 'E3']) + '\n```', 2),
  ).toContain('[E3]');
  expect(() => ledger.review(finding(['E1', 'E2']), 2)).toThrow('不同分集');
  expect(() => ledger.review(finding(['E3']), 2)).toThrow('不同分集');
  expect(() => ledger.review(finding(['E1', 'E9']), 2)).toThrow('未打开');
});
it('refuses a source replaced between search and read', async () => {
  const {read} = fixture(true);
  await expect(prepareReview('EPISODE 9', read, () => 32)).rejects.toThrow();
});
it('cannot fabricate an empty lookup on missing or invalid MCP receipts', async () => {
  await expect(
    prepareReview(
      '第9集',
      async () => undefined,
      () => 32,
    ),
  ).rejects.toThrow();
});

it('reports absent episode passages without asking the model to infer from Markdown headers', async () => {
  const ledger = new RunEvidence();
  const episodes = [1, 9, 10, 11, 12].map(episode);
  const ids: string[] = [];
  const result = await prepareReview(
    '请核对第 1 集和第 9 集的关系',
    async (name, args) => {
      expect(name).toBe('search_project_evidence');
      if (args.episode_id) ids.push(String(args.episode_id));
      const items = args.episode_id
        ? []
        : episodes.filter(e =>
            e.title.startsWith(
              args.query === '第1集' ? '## EPISODE 1' : '## EPISODE 9',
            ),
          );
      return ledger.observe(name, {
        content: [
          {
            type: 'text',
            text: JSON.stringify({
              status: 'completed',
              result: {
                retrieval_mode: 'lexical',
                status: items.length ? 'ok' : 'no_match',
                items,
              },
            }),
          },
        ],
      });
    },
    () => 32,
  );
  expect(ids).toEqual([episodes[0]!.id, episodes[1]!.id]);
  expect(typeof result).toBe('object');
  if (typeof result === 'string') throw new Error('expected an evidence gap');
  expect(ledger.review(result.reply, 2)).toContain(
    '第1集正式正文未就绪。第9集正式正文未就绪。',
  );
  expect(ledger.sources).toHaveLength(0);
});

it('keeps verified comparisons while withholding an unsupported side claim and still rejects any invented source', async () => {
  const {ledger, read} = fixture();
  await prepareReview('核对第1、9集', read, () => 32);
  const combined = (citation: string) =>
    JSON.stringify({
      findings: [
        {
          judgment: 'supported',
          statement: '场景在两集均出现',
          citations: ['E1', 'E3'],
        },
        {
          judgment: 'contradicted',
          statement: '不能展示的单集推断',
          citations: [citation],
        },
        {
          judgment: 'insufficient',
          statement: '尚未核实中间的转移',
          citations: ['E2'],
        },
      ],
    });
  const checked = ledger.review(combined('E4'), 2);
  expect(checked).toContain('有据支持 · 场景在两集均出现 [E1] [E3]');
  expect(checked).toContain('证据不足 · 第 2 项');
  expect(checked).toContain('尚未核实中间的转移');
  expect(checked).not.toContain('不能展示的单集推断');
  expect(() => ledger.review(combined('E42'), 2)).toThrow(/未打开/);
});

it('reads the interior of a range even if both endpoints carry episode labels', () => {
  expect(requestedEpisodes('第1集至第4集和第8集')).toEqual([1, 2, 3, 4, 8]);
  expect(requestedEpisodes('第 1 集 到 3 集、第 7–9 集')).toEqual([
    1, 2, 3, 7, 8, 9,
  ]);
  expect(requestedEpisodes('第1集和第4集')).toEqual([1, 4]);
  expect(requestedEpisodes('EPISODE 7 to Episode 9, EP. 12')).toEqual([
    7, 8, 9, 12,
  ]);
  expect(requestedEpisodes('第1集至第60集')).toEqual(
    Array.from({length: 13}, (_, i) => i + 1),
  );
  expect(requestedEpisodes('第10000集、编号 E2、共 30 集')).toEqual([]);
});

it('uses verified page boundaries for scope and distinguishes labels from an operator', async () => {
  const {ledger, read} = fixture(false, [
    'NORA LANE walks up to IVAN LANE.',
    'Nora protects Ivan.',
    'Nora taps Ivan’s watch.',
    'Ivan nods.',
  ]);
  await prepareReview('审稿第1集和第9集 Nora 的关系', read, () => 32, ledger);
  const ok = {
    judgment: 'supported',
    statement: 'Nora 照顾 Ivan。',
    citations: ['E2', 'E3'],
  };
  const render = (items: unknown[]) =>
    ledger.review(JSON.stringify({findings: items}), 2);
  const view = render([
    ok,
    {...ok, statement: 'Kellan 交出了手表。'},
    {...ok, judgment: 'contradicted', statement: '其实不构成矛盾。'},
    {...ok, judgment: 'insufficient', statement: '第1集到第8集均未查阅。'},
  ]);
  expect(view).toContain('已读第 1、9 集正文');
  expect(view).toContain('第 2 至 8 集未读');
  expect(view).toContain('自动建议 2 条');
  expect(view).toContain('人工确认 0 条');
  expect(view).toContain('Nora 照顾 Ivan。 [E2] [E3]');
  expect(view).not.toMatch(/Kellan|不构成矛盾|第1集到第8集均未查阅/);
  expect(() => render([{...ok, statement: 'Kellan 交出了手表。'}])).toThrow(
    /专名/,
  );
  expect(() => render([ok, {...ok, statement: '第1集未查阅 [E99]'}])).toThrow(
    /未打开/,
  );
});

it('checks each quoted episode and each named character against the cited passages alone', async () => {
  const {read, ledger} = fixture(false, [
    'Nora opens her watch.',
    'Nora waves to Ken.',
    'Ivan drops his wallet.',
    'Nora uses her watch.',
  ]);
  await prepareReview(
    '请核对第1集和第9集的物品变化，逐项引用原句。',
    read,
    () => 32,
    ledger,
  );
  const valid = {
    judgment: 'supported',
    statement:
      '第1集「Nora opens her watch」和第9集「Nora uses her watch」都有操作手表的动作。',
    citations: ['E1', 'E4'],
  };
  const publish = (findings: unknown[]) =>
    ledger.review(JSON.stringify({findings}), 2);
  expect(publish([valid])).toContain(valid.statement);
  for (const wrong of [
    {...valid, citations: ['E1', 'E3']},
    {...valid, statement: valid.statement.replace('第9集', '第8集')},
    {...valid, statement: valid.statement.replace('Nora uses', 'Nora drops')},
    {...valid, statement: valid.statement + 'Ken 也在。'},
    {...valid, statement: '两集都出现了手表。'},
    {
      ...valid,
      statement: '第1集「Nora opens her watch」和第1集「her watch」均在用表。',
    },
  ]) {
    const result = publish([wrong, valid]);
    expect(result).toContain('第 1 项已略过');
    expect(result).toContain(valid.statement);
    expect(() => publish([wrong])).toThrow();
  }
});
it('preserves paraphrases but requires two grounded quotes for claims shared by both episodes', async () => {
  const {read, ledger} = fixture(false, [
    'Nora taps a watch.',
    'Ken leaves.',
    'Nora adjusts a watch.',
    'Ivan calls.',
  ]);
  await prepareReview('请对照第1集和第9集的道具。', read, () => 32, ledger);
  const publish = (statement: string) =>
    ledger.review(
      JSON.stringify({
        findings: [{judgment: 'supported', statement, citations: ['E1', 'E3']}],
      }),
      2,
    );
  expect(publish('Nora 先轻敲手表，之后又作了调整。')).toContain('Nora');
  expect(publish('Nora 对手表的动作直到第12集都不能由这两段推出。')).toContain(
    'Nora',
  );
  expect(() => publish('Ken 拿走了手表。')).toThrow(/专名/);
  expect(() => publish('两集均出现手表。')).toThrow(/原文/);
  expect(
    publish('两集都有手表，第1集「taps a watch」和第9集「adjusts a watch」。'),
  ).toContain('两集都有手表');
});
it('marks partial, missing and unrequested episodes separately when the read budget ends', async () => {
  const {ledger, read, calls} = fixture();
  await prepareReview(
    '第1集与第9集的道具',
    read,
    () => 8 - calls.length,
    ledger,
  );
  const view = ledger.review(
    JSON.stringify({
      findings: [
        {
          judgment: 'insufficient',
          statement: '缺少转交证据。',
          citations: ['E1'],
        },
      ],
    }),
    2,
  );
  expect(view).toContain('已读第 1 集正文');
  expect(view).toContain('第 9 集仅部分读到');
  expect(view).toContain('第 2 至 8 集未读');
  expect(view).not.toContain('人工确认 0 条');
  expect(view).toContain('关系记录未读完');
});

it('requires two located quotes and a single incompatible fact before calling a follow-up a contradiction', async () => {
  const {ledger, read} = fixture(false, [
    'At noon Nora locks the door.',
    'The watch is gone.',
    'Ivan enters.',
    'At noon the door was unlocked.',
  ]);
  await prepareReview('核对第1、9集的承接。', read, () => 32, ledger);
  const compare = {
    judgment: 'supported',
    citations: ['E1', 'E4'],
    statement: '两段各自交代门的状态。',
  };
  const quotes =
    '第1集「At noon Nora locks the door」和第9集「At noon the door was unlocked」';
  const publish = (statement: string) =>
    ledger.review(
      JSON.stringify({
        findings: [compare, {...compare, judgment: 'contradicted', statement}],
      }),
      2,
    );
  expect(
    publish(quotes + '对同一时刻这扇门的锁定状态给出相反明文，不能同时成立。'),
  ).toContain('存在矛盾');
  for (const statement of [
    '同一把锁的状态不能同时成立。',
    quotes + '只是先后发生，前后处置相反。',
    quotes + '不是同一时点，不构成明确矛盾，证据不足。',
    quotes + '显示同一扇门，但没有直接互斥明文。',
    quotes + '涉及同一主体，但无法同时确证行动经过。',
    quotes + '是先后动作，称呼并存而非互斥。',
    '第1集「At noon Nora locks the door」与第9集「the door shuts」对同一时刻互斥。',
  ]) {
    const answer = publish(statement);
    expect(answer).not.toContain('存在矛盾');
    expect(answer).not.toContain(statement);
    expect(answer).toContain('第 2 项已略过');
    expect(answer).toContain(compare.statement);
  }
});

it('keeps separate findings and withheld claims out of the adjacent episode count', async () => {
  const ledger = new RunEvidence();
  const eps = [7, 8, 9, 10].map(episode);
  const read = async (name: string, args: Record<string, unknown>) => {
    const ep = eps.find(
      e =>
        e.id === (args.id ?? args.episode_id) ||
        args.query === '第' + requestedEpisodes(e.title)[0] + '集',
    )!;
    const result = {
      status: 'ok',
      items: [args.id || args.episode_id ? pass(ep) : ep],
    };
    return ledger.observe(name, {
      content: [
        {type: 'text', text: JSON.stringify({status: 'completed', result})},
      ],
    });
  };
  await prepareReview(
    '请按顺序通读第 7 至 10 集，核对时间线。',
    read,
    () => 32,
    ledger,
    2,
  );
  expect(ledger.reviewPairs).toBeUndefined();
  const entry = (
    citations: string[],
    judgment = 'insufficient',
    statement = '时间未明。',
  ) => ({judgment, statement, citations});
  const assess = (...findings: ReturnType<typeof entry>[]) =>
    ledger.review(JSON.stringify({findings}), 2);
  assess(
    entry(['E4', 'E3']),
    entry(['E1', 'E2'], 'supported', '时间一致。'),
    entry(['E2', 'E3'], 'supported', 'Nora 仍然在场。'),
  );
  // Ep. 8 and 9 each appear, but never together in a delivered finding.
  expect(ledger.reviewPairs).toEqual({
    first: 7,
    last: 10,
    missing: [8],
    cited: [7, 9],
  });
  assess(entry(['E3', 'E2', 'E4']), entry(['E2', 'E1']));
  expect(ledger.reviewPairs).toEqual({
    first: 7,
    last: 10,
    missing: [],
    cited: [7, 8, 9],
  });
  assess(entry(['E1', 'E4']));
  expect(ledger.reviewPairs?.missing).toEqual([7, 8, 9]);
  expect(() => assess(entry(['E19']))).toThrow('未打开');
  expect(ledger.reviewPairs).toBeUndefined();
  await prepareReview(
    '请按顺序通读第 8 集至第 9 集，核对时间线。',
    read,
    () => 32,
    ledger,
    2,
  );
  assess(entry(['E2']));
  expect(ledger.reviewPairs).toBeUndefined();
  assess(entry(['E2', 'E3']));
  expect(ledger.reviewPairs).toEqual({
    first: 8,
    last: 9,
    missing: [],
    cited: [8],
  });
  const ordinary = await prepareReview(
    '第 7 至 10 集中的一个反转是什么？',
    read,
    () => 32,
    ledger,
    2,
  );
  expect(ordinary).toContain('优先交付一至三项');
  assess(entry(['E1', 'E4']));
  expect(ledger.reviewPairs).toBeUndefined();
});
