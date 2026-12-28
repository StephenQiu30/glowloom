import {hashContent} from '@/modules/session/session-identity.helper.js';

// Fetch only the opening turn and its first public reply. Private reasoning,
// tool arguments, and later follow-ups never become sidebar text.
export const titleSource = {
  runs: {
    where: {acceptedRevision: 1n},
    take: 1,
    select: {
      goal: true,
      status: true,
      publicMessages: {
        where: {kind: 'assistant'},
        orderBy: [{seq: 'asc' as const}, {partIndex: 'asc' as const}],
        take: 1,
        select: {content: true},
      },
    },
  },
};

type TitleSource = {
  title: string;
  contentHash: string;
  canvasId: string | null;
  runs?: {goal: string; status: string; publicMessages: {content: string}[]}[];
};

const tasks: [RegExp, string][] = [
  [/分镜|镜头拆分|storyboard/i, '分镜'],
  [/剧本|剧作|screenplay/i, '剧本'],
  [/短剧/, '短剧'],
  [/脚本|\bscript\b/i, '脚本'],
  [/角色设定|人物小传|角色设计/, '角色设定'],
  [/提示词|prompt\b/i, '提示词'],
  [/海报|poster\b/i, '海报'],
  [/文案|广告语/, '文案'],
  [/配乐|音乐/, '配乐'],
  [/视频|短片/, '视频'],
  [/图片|插画|图像/, '图像'],
];
const words = new Intl.Segmenter('zh', {granularity: 'word'});
const lengthOf = (s: string) => Array.from(s).length;

function clean(text: string) {
  return text
    .slice(0, 1500)
    .replace(/```[\s\S]*?(?:```|$)/g, ' ')
    .replace(/https?:\/\/\S+|\S+@\S+|[\w-]{25,}|\d{7,}/gu, ' ')
    .replace(
      /(?:^|[，,。；;])\s*(?:请)?(?:不要|不用|无需|禁止|别)[^，,。；;]*/gu,
      ' ',
    )
    .replace(/[*#`<>\[\]{}]/gu, ' ')
    .trim();
}

function topics(text: string, task: string) {
  const result: string[] = [];
  for (const clause of text.split(/[\n。，,！？!?；;：:、]/u)) {
    const phrase = clause
      .trim()
      .replace(
        /^(?:好的|当然|可以|下面是|以下是|请问|请帮忙|请你|请|麻烦|帮我|给我|我想要?|拍一部|我们|需要|一个|一部|关于|以|为|只写|写一?个?|创作|生成|制作|设计|先|在|再|最后|能否|能不能|直接|尝试|来)+/u,
        '',
      )
      .replace(
        /^(?:please |can you |could you |help me |write |create |generate |a |an |the )+/i,
        '',
      )
      .replace(
        /(?:的|为主题|为背景|为主角|的故事|的方案|的内容|一下|谢谢)$/u,
        '',
      )
      .replace(
        /(?:[零一二三四五六七八九十百两\d]+\s*(?:个|段|镜|秒)|文字分镜|分镜脚本|镜头拆分)/gu,
        '',
      )
      .replace(task, '')
      .replace(/^(?:晨|清晨|傍晚|夜晚|凌晨)(?:的|在)/u, '')
      .replace(/(?:一台|一位|一个|一张|一只|一座)/gu, '')
      .replace(/的$/u, '')
      .replace(/\s+/g, ' ')
      .trim();
    if (
      !phrase ||
      /^(?:远景|全景|中景|近景|特写|推镜|拉镜|摇镜|跟拍|然后|切到|后|再|转|到|和|与|\s)+$/u.test(
        phrase,
      ) ||
      /画布|节点|工具|调用|格式|每镜|标题|运镜|时长|景别|对白|如下|我会|已完成|为你|为您|输出|^好的|^(?:你好|谢谢|是的|好|可以|如下|清晨|直接|当前|继续|写|改)$/u.test(
        phrase,
      )
    )
      continue;
    if (lengthOf(phrase) >= 2) result.push(phrase);
  }
  return result;
}

// Extractive summary. Prefer distinctive phrases shared by both sides over
// formatting instructions. Keep whole words when a clause is too long.
function subject(goal: string, reply: string, task: string) {
  const named = /《([^》\n]{2,16})》/u.exec(goal + '\n' + reply)?.[1];
  if (named) return named;
  let best = '',
    score = 0;
  for (const [source, other] of [
    [goal, reply],
    [reply, goal],
  ] as const) {
    for (const phrase of topics(source, task)) {
      const pieces = Array.from(words.segment(phrase)).filter(
        x => x.isWordLike,
      );
      const overlap = pieces.filter(
        x => lengthOf(x.segment) > 1 && other.includes(x.segment),
      );
      const shared = overlap.reduce((n, x) => n + lengthOf(x.segment), 0);
      if (source === reply && !shared && best) continue;
      const rank =
        2 * shared +
        Math.min(8, lengthOf(phrase)) -
        (lengthOf(phrase) > 16 ? 4 : 0);
      if (rank <= score) continue;
      let candidate = phrase;
      if (lengthOf(candidate) > 16) {
        const terms =
          overlap.length >= 2
            ? overlap
            : pieces.filter(x => lengthOf(x.segment) > 1);
        const picked: string[] = [];
        for (const {segment} of terms) {
          if (picked.includes(segment)) continue;
          if (lengthOf([...picked, segment].join(' ')) > 16) continue;
          picked.push(segment);
        }
        candidate = picked.join(/\p{Script=Han}/u.test(phrase) ? '' : ' ');
      }
      if (candidate) {
        best = candidate;
        score = rank;
      }
    }
  }
  return best;
}

export function sessionTitle(row: TitleSource): string {
  const first = row.runs?.[0];
  if (!first) return row.title;
  // Older clients stored 60 code points. A rename changes the visible name
  // but not the original idempotency digest, even if it matches the goal.
  if (
    row.title !== '新会话' &&
    row.title !== Array.from(first.goal.trim()).slice(0, 60).join('')
  )
    return row.title;
  if (
    row.contentHash !== hashContent({title: row.title, canvasId: row.canvasId})
  )
    return row.title;
  const goal = clean(first.goal);
  const answer =
    first.status === 'completed'
      ? clean(first.publicMessages[0]?.content ?? '')
      : '';
  const task = tasks.find(([match]) => match.test(goal))?.[1] ?? '';
  const topic = subject(goal, answer, task);
  const label =
    topic && task && !topic.includes(task)
      ? topic + ' · ' + task
      : topic || task || '创作对话';
  return first.status === 'failed' ? label + '（未完成）' : label;
}
