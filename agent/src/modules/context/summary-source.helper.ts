import {createHash} from 'node:crypto';
import type {Message} from '@earendil-works/pi-ai';
import {
  evaluateMemoryWriteHygiene,
  normalizeMemoryText,
} from '@/modules/context/context-memory-hygiene.helper.js';
export interface StructuredSummaryJson {
  schemaVersion: 1;
  text: string;
  goals?: string[];
  decisions?: string[];
  openQuestions?: string[];
  canvasRefs?: string[];
  evidenceCitations?: string[];
  shortSessionSnapshot?: boolean;
  rolledUp?: boolean;
}

export type MemorySource = {
  actorId: string;
  projectId: string;
  scopeId: string;
  orgId: string;
  sourceRevision: string;
};
export function memorySourceRevision(source?: {
  version?: string;
  evidenceVersion?: string;
}) {
  return createHash('sha256')
    .update(
      JSON.stringify([
        source?.version ?? null,
        source?.evidenceVersion ?? null,
      ]),
    )
    .digest('hex');
}

export type HistoryTurn = {
  episodeId?: string;
  episodeVersion?: string;
  messages?: readonly Message[];
  role: 'user' | 'assistant';
  content: string;
  sequence?: number;
};
const tentative =
  /(?:未确认|没确认|并未|暂不|不确定|还没定|也许|可能|或许|假设|草稿|猜测|如果|试试看|尚未|不要记|别记|不用记|忘[掉记]|删除偏好|先别|不采[用纳]|未定|待定|待核|待确认|仅供|[?？])/u;
const decided =
  /(?:^|[，。；、\s:：])(?:我(?:们)?(?:已)?(?:决定|确认)|已确认|确定采用|确认采用|统一按|定稿为|最终决定|确定使用|正式采用|明确设定|设定为)/u;

// A summarizer may select excerpts. Only unambiguous creator statements in the
// source turn can acquire a decision label. Never persist invented text or pins.
export function summarizeSource(
  turns: readonly HistoryTurn[],
  evidence?: readonly string[],
  canvas?: readonly string[],
  selection?: string,
): StructuredSummaryJson {
  const goals: string[] = [],
    decisions: string[] = [],
    questions: string[] = [];
  const excluded = new Set<string>();
  for (const item of turns) {
    if (item.role !== 'user') continue;
    const value = normalizeMemoryText(item.content);
    if (
      !value ||
      excluded.has(value) ||
      /(?:密钥|密码|口令|api[_ -]?key|authorization:|bearer\s+|sk-[a-z\d]{8,}|<source>|<think>)/i.test(
        value,
      )
    )
      continue;
    excluded.add(value);
    const text = value.length > 160 ? value.slice(0, 157) + '…' : value;
    if (tentative.test(value) || !evaluateMemoryWriteHygiene(value).allowed) {
      if (/[?？]$/.test(value)) questions.push(text);
      continue;
    }
    if (decided.test(value)) decisions.push(text);
    else goals.push(text);
  }
  // Only source-exact goals may be promoted. Generated decisions, free text,
  // evidence IDs, canvas IDs and unverified claims are never authoritative.
  const selected = new Set<string>();
  if (selection) {
    try {
      const doc: unknown = JSON.parse(selection);
      if (
        doc &&
        typeof doc === 'object' &&
        'goals' in doc &&
        Array.isArray(doc.goals)
      )
        for (const goal of doc.goals)
          if (typeof goal === 'string' && goals.includes(goal))
            selected.add(goal);
    } catch {
      /* fall back to the same deterministic excerpts */
    }
  }
  const keepGoals = Array.from(
    new Set([...selected, ...goals.slice(-4)]),
  ).slice(0, 4);
  const keepDecisions = decisions.slice(-4);
  const evidenceRefs = [...new Set(evidence)].slice(0, 12);
  const canvasRefs = [...new Set(canvas)].slice(0, 8);
  const lines = [
    ...keepDecisions.map(v => '- 创作者确认：' + v),
    ...keepGoals.map(summaryGoalLine),
    ...questions.slice(-2).map(v => '- 待答问题：' + v),
  ];
  return {
    schemaVersion: 1,
    text: lines.join('\n').slice(0, 800),
    ...(keepGoals.length ? {goals: keepGoals} : {}),
    ...(keepDecisions.length ? {decisions: keepDecisions} : {}),
    ...(questions.length ? {openQuestions: questions.slice(-2)} : {}),
    ...(canvasRefs.length ? {canvasRefs} : {}),
    ...(evidenceRefs.length ? {evidenceCitations: evidenceRefs} : {}),
  };
}

export function mergeSummaries(texts: string[]): StructuredSummaryJson {
  const lines = Array.from(
    new Set(
      texts
        .flatMap(t => t.split('\n'))
        .map(t => t.trim())
        .filter(Boolean),
    ),
  );
  const facts = lines.filter(line => line.startsWith('- 创作者确认：'));
  const rest = lines.filter(line => !line.startsWith('- 创作者确认：'));
  const chosen = Array.from(
    new Set([...facts.slice(0, 1), ...facts.slice(-4)]),
  );
  const text = [...chosen, ...rest.slice(-4)].join('\n').slice(0, 800);
  return {
    schemaVersion: 1,
    text,
    rolledUp: true,
    ...(chosen.length
      ? {decisions: chosen.map(t => t.slice('- 创作者确认：'.length))}
      : {}),
  };
}

export function summaryGoalLine(goal: string) {
  return '- 用户需求：' + goal;
}
