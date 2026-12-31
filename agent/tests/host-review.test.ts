import {randomUUID} from 'node:crypto';
import {expect, it} from '@jest/globals';
import {RunEvidence} from '@/modules/context/run-evidence.store.js';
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

const version = randomUUID();
const episode = (no: number) => ({
  kind: 'episode',
  title: 'EPISODE ' + no,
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
function fixture(change = false) {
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
    const part = Number(args.part ?? Number(args.after_part ?? 0) + 1);
    const item = open
      ? {
          ...pass(ep, part),
          excerpt: '已回读原文' + part,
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
