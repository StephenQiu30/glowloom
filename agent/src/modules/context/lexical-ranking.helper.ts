import type {GatewayDispatchIdentity} from '@/modules/gateway/gateway.types.js';

export interface SkillIndexDocument {
  skillId: string;
  name: string;
  title: string;
  description: string;
  triggers?: readonly string[];
  deliveryKind?: string;
  version: string;
}

export interface MemoryIndexDocument {
  id: string;
  orgId: string;
  actorId: string;
  projectId?: string;
  kind: 'summary' | 'preference';
  text: string;
  createdAt?: Date | string;
  hasDecisions?: boolean;
}

function tokenizeLexical(text: string): Set<string> {
  const normalized = text.toLowerCase().trim();
  const tokens = new Set<string>();
  for (const word of normalized.split(
    /[\s,.;:!?()[\]{}<>/\\|"'，。；：！？（）【】《》、]+/,
  )) {
    if (word.length >= 2) {
      tokens.add(word);
    }
    // Add CJK bigrams so Chinese lexical matching works without an external tokenizer.
    const cjk = [...word].filter(ch => /[\u4e00-\u9fa5]/.test(ch));
    for (let i = 0; i < cjk.length - 1; i += 1) {
      tokens.add(`${cjk[i]}${cjk[i + 1]}`);
    }
  }
  return tokens;
}

function recencyDecayScore(
  createdAt: Date | string | undefined,
  nowMs: number,
): number {
  if (!createdAt) return 0.5;
  const parsedMs =
    createdAt instanceof Date ? createdAt.getTime() : Date.parse(createdAt);
  if (!Number.isFinite(parsedMs)) return 0.5;
  const deltaDays = Math.max(0, (nowMs - parsedMs) / 86_400_000);
  return Math.exp(-deltaDays / 30);
}

function computeMemoryHybridScore(
  similarity: number,
  doc: MemoryIndexDocument,
  nowMs: number,
): number {
  const sim = Math.max(0, Math.min(1, similarity));
  const recency = recencyDecayScore(doc.createdAt, nowMs);
  const decisionBonus = doc.hasDecisions ? 1 : 0;
  return Number((0.65 * sim + 0.25 * recency + 0.1 * decisionBonus).toFixed(4));
}

function lexicalSimilarity(query: string, documentText: string): number {
  const qTokens = tokenizeLexical(query);
  if (qTokens.size === 0) return 0;
  const dTokens = tokenizeLexical(documentText);
  let overlap = 0;
  for (const token of qTokens) {
    if (dTokens.has(token)) overlap += 1;
  }
  const substringBonus = documentText
    .toLowerCase()
    .includes(query.toLowerCase().trim())
    ? 0.35
    : 0;
  return Number((overlap / qTokens.size + substringBonus).toFixed(4));
}

function skillDocumentText(doc: SkillIndexDocument): string {
  return [
    doc.name,
    doc.title,
    doc.description,
    doc.deliveryKind ?? '',
    ...(doc.triggers ?? []),
  ]
    .filter(Boolean)
    .join('\n');
}

export function rankSkills(input: {
  query: string;
  candidates: readonly SkillIndexDocument[];
  limit?: number;
}) {
  const limit = Math.max(1, Math.min(20, input.limit ?? 5));
  return input.candidates
    .map(doc => ({
      id: doc.skillId,
      score: lexicalSimilarity(input.query, skillDocumentText(doc)),
      metadata: doc,
    }))
    .filter(hit => hit.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit);
}
export function rankMemories(input: {
  identity: GatewayDispatchIdentity;
  query: string;
  documents: readonly MemoryIndexDocument[];
  limit?: number;
  rankWithDecay?: boolean;
  now?: Date;
}) {
  const limit = Math.max(1, Math.min(20, input.limit ?? 5));
  const rankWithDecay = input.rankWithDecay === true;
  const nowMs = (input.now ?? new Date()).getTime();
  const authorizedDocs = input.documents.filter(
    doc =>
      doc.orgId === input.identity.orgId &&
      doc.actorId === input.identity.actorId &&
      (!doc.projectId || doc.projectId === input.identity.projectId),
  );
  return authorizedDocs
    .map(doc => {
      const lex = lexicalSimilarity(input.query, doc.text);
      if (lex <= 0) return {id: doc.id, score: 0};
      const score = rankWithDecay
        ? computeMemoryHybridScore(Math.min(1, lex), doc, nowMs)
        : lex;
      return {id: doc.id, score};
    })
    .filter(hit => hit.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit);
}
