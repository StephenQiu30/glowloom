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
function fixture(change = false, excerpts: string[] = []) {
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
        ],
      };
      const occurrences = {
        script_version_id: version,
        revision: 'a',
        coverage: {complete: false},
        items: [candidate],
      };
      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify({
              status: 'completed',
              result: {status: 'ok', items: [], occurrences},
            }),
          },
        ],
      };
    }
    const part = Number(args.part ?? Number(args.after_part ?? 0) + 1);
    const item = open
      ? {
          ...pass(ep, part),
          excerpt:
            excerpts[(ep === first ? 0 : 2) + part - 1] ?? '已回读原文' + part,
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
  expect(data.focus).toEqual([
    {
      citation: 'E1',
      names: ['MIRA VALE', 'JON VALE'],
      lines: first.split('\n'),
    },
    {citation: 'E3', names: ['JON VALE', 'MIRA VALE'], lines: [next]},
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
it('does not infer a unique full name when the same short name could identify two people', async () => {
  const {read} = fixture(false, ['MIRA VALE meets MIRA HILL. Mira nods.']);
  const prompt = await prepareReview('第1集 Mira', read, () => 32);
  expect(prompt).toContain('"focus":[]');
});
it('feeds only reopened current versions to the specialist and requires distinct episode citations', async () => {
  const {ledger, read, calls} = fixture();
  const evidence = await prepareReview('核对第1、9集', read, () => 32);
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
