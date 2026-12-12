import { Injectable } from '@nestjs/common';
import {
  normalizeForContentHash,
  sha256Hex,
  TextCleanerGateService,
  type IngestionQualityWarning,
} from './text-cleaner-gate.service.js';

export const STRUCTURE_CHUNKER_VERSION = 'agent-structure-chunker-v3';

export type DocumentStructureKind = 'markdown' | 'script' | 'plain_text';

export interface StructuredKnowledgeChunk {
  part: number;
  startOffset: number;
  endOffset: number;
  headingPath: string[];
  entities: string[];
  /** Pure verbatim slice from original source text for exact citation grounding. */
  rawBody: string;
  /** Contextual Header + rawBody used exclusively for vector embedding input. */
  embeddingText: string;
  /** Deterministic content fingerprint for cross-version embedding reuse. */
  contentHash: string;
  isDuplicate: boolean;
  isOrphan: boolean;
}

export interface KnowledgeQualityReport {
  parserVersion: string;
  detectedStructure: DocumentStructureKind;
  status: 'passed' | 'warned' | 'rejected';
  failureCode?: string;
  chunkCount: number;
  totalChars: number;
  charLenP50: number;
  charLenP95: number;
  orphanChunkCount: number;
  orphanChunkRatio: number;
  duplicateChunkCount: number;
  duplicateRatio: number;
  headingCoverage: number;
  entityCount: number;
  warnings: IngestionQualityWarning[];
  chunks: StructuredKnowledgeChunk[];
  sampleChunks: Array<{
    part: number;
    startOffset: number;
    endOffset: number;
    headingPath: string[];
    contextualHeader: string;
    preview: string;
    isDuplicate: boolean;
    isOrphan: boolean;
  }>;
}

export interface StructureChunkInput {
  sourceTitle: string;
  text: string;
  maxChunkChars?: number;
  minOrphanChars?: number;
  existingContentHashes?: ReadonlySet<string>;
}

const MD_HEADING_RE = /^(#{1,6})\s+(.+)$/;
const SCRIPT_HEADING_RE =
  /^(?:第[一二三四五六七八九十百千0-9]+[集场幕][^\n]*|(?:INT|EXT|INT\.\/EXT|内景|外景|场景)\s*[\d一二三四五六七八九十.-]+[^\n]*|\d+-\d+\s+\S+[^\n]*)$/i;
const DIALOGUE_SPEAKER_RE =
  /^([\u4e00-\u9fa5A-Za-z0-9_·]{1,16})\s*(?:[（(][^）)]{1,16}[）)])?\s*[：:]/;
const QUOTED_ENTITY_RE = /[「『《]([^「」『』《》]{2,18})[」』》]/g;

interface LogicalBlock {
  startCleaned: number;
  endCleaned: number;
  text: string;
  headingPath: string[];
  isHeading: boolean;
}

function percentile(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(
    sorted.length - 1,
    Math.max(0, Math.ceil(sorted.length * p) - 1),
  );
  return sorted[idx]!;
}

function extractEntities(text: string): string[] {
  const found = new Set<string>();
  for (const line of text.split('\n')) {
    const speaker = DIALOGUE_SPEAKER_RE.exec(line.trim())?.[1]?.trim();
    if (speaker && speaker.length >= 2 && speaker.length <= 12) {
      found.add(speaker);
    }
  }
  QUOTED_ENTITY_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = QUOTED_ENTITY_RE.exec(text)) !== null) {
    const token = match[1]?.trim();
    if (token) found.add(token);
  }
  return [...found].slice(0, 12);
}

function detectStructure(lines: readonly string[]): DocumentStructureKind {
  let mdCount = 0;
  let scriptCount = 0;
  for (const line of lines) {
    const trimmed = line.trim();
    if (MD_HEADING_RE.test(trimmed)) mdCount += 1;
    if (SCRIPT_HEADING_RE.test(trimmed) || DIALOGUE_SPEAKER_RE.test(trimmed)) {
      scriptCount += 1;
    }
  }
  if (scriptCount >= 2 && scriptCount >= mdCount) return 'script';
  if (mdCount >= 1) return 'markdown';
  return 'plain_text';
}

function buildContextualHeader(
  sourceTitle: string,
  headingPath: readonly string[],
  entities: readonly string[],
): string {
  const pathParts = [sourceTitle.trim(), ...headingPath].filter(Boolean);
  const segments = [pathParts.join(' > ')];
  if (entities.length > 0) {
    segments.push(`要素:${entities.slice(0, 6).join(',')}`);
  }
  return `[${segments.join(' | ')}]`;
}

/**
 * Structure-aware document & script chunker with exact original offset preservation
 * and Contextual Retrieval embedding headers (Design 58 §4.1).
 */
@Injectable()
export class StructureAwareChunkerService {
  constructor(private readonly cleaner: TextCleanerGateService) {}

  analyzeAndChunk(input: StructureChunkInput): KnowledgeQualityReport {
    const maxChunkChars = Math.max(
      240,
      Math.min(4_000, input.maxChunkChars ?? 1_000),
    );
    const minOrphanChars = Math.max(20, input.minOrphanChars ?? 80);

    const cleanedResult = this.cleaner.cleanAndValidate(input.text);
    if (!cleanedResult.passed) {
      return {
        parserVersion: STRUCTURE_CHUNKER_VERSION,
        detectedStructure: 'plain_text',
        status: 'rejected',
        ...(cleanedResult.failureCode
          ? { failureCode: cleanedResult.failureCode }
          : {}),
        chunkCount: 0,
        totalChars: input.text.length,
        charLenP50: 0,
        charLenP95: 0,
        orphanChunkCount: 0,
        orphanChunkRatio: 0,
        duplicateChunkCount: 0,
        duplicateRatio: 0,
        headingCoverage: 0,
        entityCount: 0,
        warnings: [],
        chunks: [],
        sampleChunks: [],
      };
    }

    const { cleaned, offsetMap } = cleanedResult;
    const rawLines = cleaned.split('\n');
    const detectedStructure = detectStructure(rawLines);

    // 1. Parse lines into logical paragraph/dialogue/heading blocks keeping exact cleaned offsets.
    const headingStack: Array<{ level: number; text: string }> = [];
    const blocks: LogicalBlock[] = [];
    let cursor = 0;
    let paraStart = -1;
    let paraEnd = -1;
    let paraHeadingPath: string[] = [];

    const flushParagraph = () => {
      if (paraStart >= 0 && paraEnd > paraStart) {
        const text = cleaned.slice(paraStart, paraEnd);
        if (text.trim().length > 0) {
          blocks.push({
            startCleaned: paraStart,
            endCleaned: paraEnd,
            text,
            headingPath: [...paraHeadingPath],
            isHeading: false,
          });
        }
      }
      paraStart = -1;
      paraEnd = -1;
    };

    for (let i = 0; i < rawLines.length; i += 1) {
      const line = rawLines[i]!;
      const lineStart = cursor;
      const lineEnd = cursor + line.length;
      cursor = lineEnd + 1; // account for '\n'
      const trimmed = line.trim();

      if (trimmed.length === 0) {
        flushParagraph();
        continue;
      }

      const mdMatch = MD_HEADING_RE.exec(trimmed);
      if (mdMatch) {
        flushParagraph();
        const level = mdMatch[1]!.length;
        const headingText = mdMatch[2]!.trim();
        while (
          headingStack.length > 0 &&
          headingStack[headingStack.length - 1]!.level >= level
        ) {
          headingStack.pop();
        }
        headingStack.push({ level, text: headingText });
        blocks.push({
          startCleaned: lineStart,
          endCleaned: lineEnd,
          text: line,
          headingPath: headingStack.map((h) => h.text),
          isHeading: true,
        });
        continue;
      }

      if (SCRIPT_HEADING_RE.test(trimmed)) {
        flushParagraph();
        const level = /第.+集/.test(trimmed) ? 1 : 2;
        while (
          headingStack.length > 0 &&
          headingStack[headingStack.length - 1]!.level >= level
        ) {
          headingStack.pop();
        }
        headingStack.push({ level, text: trimmed });
        blocks.push({
          startCleaned: lineStart,
          endCleaned: lineEnd,
          text: line,
          headingPath: headingStack.map((h) => h.text),
          isHeading: true,
        });
        continue;
      }

      // Keep individual dialogue turns atomic rather than splitting mid-line.
      if (
        detectedStructure === 'script' &&
        DIALOGUE_SPEAKER_RE.test(trimmed) &&
        paraStart >= 0
      ) {
        flushParagraph();
      }

      if (paraStart < 0) {
        paraStart = lineStart;
        paraHeadingPath = headingStack.map((h) => h.text);
      }
      paraEnd = lineEnd;
    }
    flushParagraph();

    // 2. Pack logical blocks into bounded chunks, never leaving orphan headings or splitting sentences unnecessarily.
    const grouped: Array<{
      startCleaned: number;
      endCleaned: number;
      headingPath: string[];
    }> = [];
    let currentStart = -1;
    let currentEnd = -1;
    let currentPath: string[] = [];

    const pushGroup = (start: number, end: number, path: string[]) => {
      if (end <= start) return;
      if (end - start <= maxChunkChars) {
        grouped.push({
          startCleaned: start,
          endCleaned: end,
          headingPath: path,
        });
        return;
      }
      // Split oversized single block along sentence punctuation boundaries.
      let pos = start;
      while (pos < end) {
        let cut = Math.min(end, pos + maxChunkChars);
        if (cut < end) {
          const slice = cleaned.slice(pos, cut);
          const breakIdx = Math.max(
            slice.lastIndexOf('。'),
            slice.lastIndexOf('！'),
            slice.lastIndexOf('？'),
            slice.lastIndexOf('. '),
            slice.lastIndexOf('\n'),
          );
          if (breakIdx >= Math.floor(maxChunkChars * 0.4)) {
            cut = pos + breakIdx + 1;
          }
        }
        grouped.push({
          startCleaned: pos,
          endCleaned: cut,
          headingPath: path,
        });
        pos = cut;
      }
    };

    for (const block of blocks) {
      if (currentStart < 0) {
        currentStart = block.startCleaned;
        currentEnd = block.endCleaned;
        currentPath = block.headingPath;
        continue;
      }
      const sameHeading =
        block.isHeading ||
        block.headingPath.join('>') === currentPath.join('>');
      const candidateLen = block.endCleaned - currentStart;

      // Start new chunk on major heading transition (unless current chunk only contains a heading).
      const currentSlice = cleaned.slice(currentStart, currentEnd).trim();
      const currentIsHeadingOnly =
        currentSlice.length < 120 &&
        (MD_HEADING_RE.test(currentSlice) ||
          SCRIPT_HEADING_RE.test(currentSlice));

      if (
        !currentIsHeadingOnly &&
        (block.isHeading || !sameHeading || candidateLen > maxChunkChars)
      ) {
        pushGroup(currentStart, currentEnd, currentPath);
        currentStart = block.startCleaned;
        currentEnd = block.endCleaned;
        currentPath = block.headingPath;
      } else {
        currentEnd = block.endCleaned;
        if (block.headingPath.length > 0) {
          currentPath = block.headingPath;
        }
      }
    }
    if (currentStart >= 0) {
      pushGroup(currentStart, currentEnd, currentPath);
    }

    // 3. Map offsets back to verbatim original string & compute quality metrics.
    const seenHashes = new Set<string>();
    const allEntities = new Set<string>();
    const chunks: StructuredKnowledgeChunk[] = [];
    const lengths: number[] = [];
    const duplicateIndices: number[] = [];
    const orphanIndices: number[] = [];
    let headedCount = 0;

    for (let i = 0; i < grouped.length; i += 1) {
      const g = grouped[i]!;
      const origStart = offsetMap[g.startCleaned] ?? 0;
      const lastCleanedIdx = Math.max(g.startCleaned, g.endCleaned - 1);
      const origEnd = Math.min(
        input.text.length,
        (offsetMap[lastCleanedIdx] ?? origStart) + 1,
      );
      const rawBody = input.text.slice(origStart, origEnd);
      const trimmedLen = rawBody.trim().length;
      if (trimmedLen === 0) continue;

      const entities = extractEntities(rawBody);
      for (const entity of entities) allEntities.add(entity);
      const contextualHeader = buildContextualHeader(
        input.sourceTitle,
        g.headingPath,
        entities,
      );
      const embeddingText = `${contextualHeader}\n${rawBody.trim()}`;
      const contentHash = sha256Hex(normalizeForContentHash(rawBody));
      const isDuplicate = seenHashes.has(contentHash);
      seenHashes.add(contentHash);
      const isOrphan = trimmedLen < minOrphanChars;

      const part = chunks.length + 1;
      if (isDuplicate) duplicateIndices.push(part);
      if (isOrphan) orphanIndices.push(part);
      if (g.headingPath.length > 0 || input.sourceTitle.trim().length > 0) {
        headedCount += 1;
      }
      lengths.push(trimmedLen);

      chunks.push({
        part,
        startOffset: origStart,
        endOffset: origEnd,
        headingPath: g.headingPath,
        entities,
        rawBody,
        embeddingText,
        contentHash,
        isDuplicate,
        isOrphan,
      });
    }

    lengths.sort((a, b) => a - b);
    const chunkCount = chunks.length;
    const orphanChunkRatio =
      chunkCount > 0
        ? Number((orphanIndices.length / chunkCount).toFixed(4))
        : 0;
    const duplicateRatio =
      chunkCount > 0
        ? Number((duplicateIndices.length / chunkCount).toFixed(4))
        : 0;
    const headingCoverage =
      chunkCount > 0 ? Number((headedCount / chunkCount).toFixed(4)) : 0;

    const warnings: IngestionQualityWarning[] = [];
    if (orphanChunkRatio > 0.25 && orphanIndices.length >= 2) {
      warnings.push({
        code: 'high_orphan_ratio',
        message: `检测到 ${orphanIndices.length} 个过短碎片分片（占比 ${Math.round(orphanChunkRatio * 100)}%）。`,
        chunkIndices: orphanIndices.slice(0, 10),
      });
    }
    if (duplicateRatio > 0.35 && duplicateIndices.length >= 1) {
      warnings.push({
        code: 'high_duplicate_ratio',
        message: `检测到 ${duplicateIndices.length} 个高度重复分片（占比 ${Math.round(duplicateRatio * 100)}%）。`,
        chunkIndices: duplicateIndices.slice(0, 10),
      });
    }
    if (this.cleaner.hasTemplatePlaceholders(cleaned)) {
      warnings.push({
        code: 'template_placeholder_detected',
        message:
          '源文本包含模板占位符（如 TODO / 待补充），建议补全后再正式发布。',
      });
    }

    const sampleChunks = [
      ...chunks.filter((c) => c.isDuplicate || c.isOrphan).slice(0, 4),
      ...chunks.slice(0, 6),
    ]
      .filter(
        (item, idx, arr) => arr.findIndex((x) => x.part === item.part) === idx,
      )
      .slice(0, 8)
      .map((c) => ({
        part: c.part,
        startOffset: c.startOffset,
        endOffset: c.endOffset,
        headingPath: c.headingPath,
        contextualHeader: buildContextualHeader(
          input.sourceTitle,
          c.headingPath,
          c.entities,
        ),
        preview: c.rawBody.trim().slice(0, 220),
        isDuplicate: c.isDuplicate,
        isOrphan: c.isOrphan,
      }));

    return {
      parserVersion: STRUCTURE_CHUNKER_VERSION,
      detectedStructure,
      status: warnings.length > 0 ? 'warned' : 'passed',
      chunkCount,
      totalChars: input.text.length,
      charLenP50: percentile(lengths, 0.5),
      charLenP95: percentile(lengths, 0.95),
      orphanChunkCount: orphanIndices.length,
      orphanChunkRatio,
      duplicateChunkCount: duplicateIndices.length,
      duplicateRatio,
      headingCoverage,
      entityCount: allEntities.size,
      warnings,
      chunks,
      sampleChunks,
    };
  }
}
