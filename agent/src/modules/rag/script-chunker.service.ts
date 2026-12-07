import { Injectable } from '@nestjs/common';
import type {
  ParsedScriptLine,
  ScriptChildChunk,
  ScriptChunk,
  ScriptChunkingOptions,
  ScriptChunkingResult,
  ScriptFactCandidate,
  ScriptLineKind,
  StatementPolarity,
} from './rag.types.js';

const DEFAULT_MAX_CHUNK_CHARS = 1_200;
const DEFAULT_OVERLAP_CHARS = 160;
const DEFAULT_CHILD_MAX_CHARS = 360;
const DEFAULT_CHILD_OVERLAP_CHARS = 64;

const SCENE_HEADING_RE =
  /^(?:第[一二三四五六七八九十百千0-9]+[集场幕]|(?:INT|EXT|INT\.\/EXT|内景|外景|日|夜|场景)\s*[\d一二三四五六七八九十.-]*|\d+-\d+\s+\S+)/i;

const MARKDOWN_HEADING_RE = /^#{1,6}\s+\S+/;

const DIALOGUE_RE =
  /^([\u4e00-\u9fa5A-Za-z0-9_·]{1,20})\s*(?:[（(]([^）)]{1,20})[）)])?\s*[：:]\s*(.+)$/;

const VOICEOVER_HINT_RE = /(?:画外音|旁白|OS|O\.S\.|VO|V\.O\.|电话声|广播)/i;
const INNER_MONOLOGUE_HINT_RE = /(?:内心|心声|独白|心想|暗想)/;
const NEGATION_RE =
  /(?:还没|没有|未曾|从未|并未|不是|不能|别|不要|不曾|否认|拒不|绝不|尚未)/;
const UNCERTAIN_RE =
  /(?:也许|可能|大概|似乎|好像|听说|难道|吗[？?]?$|是不是|不知)/;
const ACTION_FACT_RE =
  /(?:戒指|银戒|钥匙|信|刀|枪|玉佩|铜铃|手机|药|刻字|交|给|藏|拿|丢|偷|递|戴|摘|发现|看见|揭示|秘密|签|毁)/;
const PROP_ENTITY_RE =
  /(?:银戒|金戒|戒指|钥匙|玉佩|铜铃|手机|匕首|手枪|族徽|刻字|密信|合约|药瓶|项链|怀表)/g;
const QUOTED_ENTITY_RE = /[「『《"']([^「」『』《》"']{2,20})[」』》"']/g;

function detectPolarity(text: string): StatementPolarity {
  if (NEGATION_RE.test(text)) return 'negative';
  if (UNCERTAIN_RE.test(text) || /[？?]$/.test(text.trim())) {
    return 'uncertain';
  }
  return 'affirmative';
}

function extractLineEntities(text: string, speaker?: string): string[] {
  const entities = new Set<string>();
  if (speaker) entities.add(speaker);

  PROP_ENTITY_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = PROP_ENTITY_RE.exec(text)) !== null) {
    if (match[0]) entities.add(match[0]);
  }

  QUOTED_ENTITY_RE.lastIndex = 0;
  while ((match = QUOTED_ENTITY_RE.exec(text)) !== null) {
    const token = match[1]?.trim();
    if (token) entities.add(token);
  }

  return [...entities];
}

function classifyLine(
  rawLine: string,
  lineNumber: number,
  startOffset: number,
  endOffset: number,
  treatMarkdownHeadings: boolean,
): ParsedScriptLine {
  const trimmed = rawLine.trim();
  const polarity = detectPolarity(trimmed);

  if (
    SCENE_HEADING_RE.test(trimmed) ||
    (treatMarkdownHeadings && MARKDOWN_HEADING_RE.test(trimmed))
  ) {
    return {
      lineNumber,
      kind: 'scene_heading',
      text: trimmed,
      startOffset,
      endOffset,
      polarity: 'affirmative',
    };
  }

  const dialogueMatch = DIALOGUE_RE.exec(trimmed);
  if (dialogueMatch) {
    const speaker = dialogueMatch[1]!.trim();
    const cue = dialogueMatch[2]?.trim() ?? '';
    const spoken = dialogueMatch[3]!.trim();
    let kind: ScriptLineKind = 'dialogue';
    if (INNER_MONOLOGUE_HINT_RE.test(cue) || speaker === '内心') {
      kind = 'inner_monologue';
    } else if (VOICEOVER_HINT_RE.test(cue) || VOICEOVER_HINT_RE.test(speaker)) {
      kind = 'voiceover';
    }
    return {
      lineNumber,
      kind,
      speaker,
      text: trimmed,
      startOffset,
      endOffset,
      polarity: detectPolarity(spoken),
    };
  }

  if (trimmed.startsWith('△') || trimmed.startsWith('【')) {
    return {
      lineNumber,
      kind: 'action',
      text: trimmed,
      startOffset,
      endOffset,
      polarity,
    };
  }

  return {
    lineNumber,
    kind: 'narration',
    text: trimmed,
    startOffset,
    endOffset,
    polarity,
  };
}

function extractSceneNumber(heading: string): string | undefined {
  const match =
    /第([一二三四五六七八九十百千0-9]+)场|^(\d+-\d+)|^场景\s*([0-9]+)/.exec(
      heading,
    );
  return match?.[1] ?? match?.[2] ?? match?.[3];
}

function buildContextualPrefix(
  heading: string | undefined,
  speakers: readonly string[],
  entities: readonly string[],
): string {
  const parts: string[] = [];
  if (heading) parts.push(heading);
  if (speakers.length > 0) parts.push(`角色:${speakers.slice(0, 6).join(',')}`);
  const nonSpeakerEntities = entities.filter(
    (entity) => !speakers.includes(entity),
  );
  if (nonSpeakerEntities.length > 0) {
    parts.push(`要素:${nonSpeakerEntities.slice(0, 6).join(',')}`);
  }
  return parts.length > 0 ? `[${parts.join(' | ')}]` : '';
}

/**
 * Deterministic Chinese/English script & knowledge parser/chunker
 * (Design 50 §4.4 & §6.2).
 *
 * Preserves exact UTF-16 character `[startOffset, endOffset)` spans into the
 * original source text, never rewrites dialogue, classifies scene headings /
 * dialogue / voiceover / inner monologue / action, extracts multi-entity links,
 * produces Parent-Child retrieval chunks with contextual prefixes, and tags
 * negation/uncertainty polarity so negative statements are never inverted.
 */
@Injectable()
export class ScriptChunkerService {
  chunk(
    sourceText: string,
    options: ScriptChunkingOptions = {},
  ): ScriptChunkingResult {
    const strategy = options.strategy ?? 'scene_boundary';
    const maxChunkChars = Math.max(
      120,
      options.maxChunkChars ?? DEFAULT_MAX_CHUNK_CHARS,
    );
    const overlapChars = Math.max(
      0,
      Math.min(
        Math.floor(maxChunkChars / 3),
        options.overlapChars ?? DEFAULT_OVERLAP_CHARS,
      ),
    );
    const childMaxChars = Math.max(
      80,
      Math.min(maxChunkChars, options.childMaxChars ?? DEFAULT_CHILD_MAX_CHARS),
    );
    const childOverlapChars = Math.max(
      0,
      Math.min(
        Math.floor(childMaxChars / 3),
        options.childOverlapChars ?? DEFAULT_CHILD_OVERLAP_CHARS,
      ),
    );

    const parsedLines = this.parseLines(
      sourceText,
      strategy === 'markdown_section',
    );
    const allSpeakers = new Set<string>();
    const allEntities = new Set<string>();
    const facts: ScriptFactCandidate[] = [];
    let currentSceneHeading: string | undefined;

    for (const line of parsedLines) {
      if (line.kind === 'scene_heading') {
        currentSceneHeading = line.text;
      }
      if (line.speaker) {
        allSpeakers.add(line.speaker);
      }
      const lineEntities = extractLineEntities(line.text, line.speaker);
      for (const entity of lineEntities) {
        allEntities.add(entity);
      }
      if (
        line.kind !== 'scene_heading' &&
        (line.polarity === 'negative' || ACTION_FACT_RE.test(line.text))
      ) {
        facts.push({
          ...(currentSceneHeading ? { sceneHeading: currentSceneHeading } : {}),
          ...(line.speaker ? { speaker: line.speaker } : {}),
          polarity: line.polarity,
          statement: line.text,
          ...(lineEntities.length > 0 ? { entities: lineEntities } : {}),
          startOffset: line.startOffset,
          endOffset: line.endOffset,
        });
      }
    }

    const chunks =
      strategy === 'fixed_window'
        ? this.buildFixedWindowChunks(
            sourceText,
            parsedLines,
            maxChunkChars,
            overlapChars,
          )
        : this.buildSceneBoundaryChunks(
            sourceText,
            parsedLines,
            maxChunkChars,
            overlapChars,
          );

    const childChunks = this.buildChildChunks(
      sourceText,
      chunks,
      childMaxChars,
      childOverlapChars,
    );

    return {
      strategy,
      chunks,
      childChunks,
      facts,
      speakers: [...allSpeakers],
      entities: [...allEntities],
    };
  }

  private parseLines(
    sourceText: string,
    treatMarkdownHeadings: boolean,
  ): ParsedScriptLine[] {
    const results: ParsedScriptLine[] = [];
    let cursor = 0;
    let lineNumber = 0;

    while (cursor <= sourceText.length) {
      const nextNewline = sourceText.indexOf('\n', cursor);
      const end = nextNewline === -1 ? sourceText.length : nextNewline;
      const raw = sourceText.slice(cursor, end).replace(/\r$/, '');
      lineNumber += 1;

      if (raw.trim().length > 0) {
        const leadingWs = raw.length - raw.trimStart().length;
        const trimmedEnd = cursor + raw.trimEnd().length;
        results.push(
          classifyLine(
            raw,
            lineNumber,
            cursor + leadingWs,
            trimmedEnd,
            treatMarkdownHeadings,
          ),
        );
      }

      if (nextNewline === -1) break;
      cursor = nextNewline + 1;
    }

    return results;
  }

  private buildSceneBoundaryChunks(
    sourceText: string,
    lines: readonly ParsedScriptLine[],
    maxChunkChars: number,
    overlapChars: number,
  ): ScriptChunk[] {
    if (lines.length === 0) return [];

    // Group lines by scene or section heading first.
    const scenes: Array<{
      heading?: string;
      sceneNumber?: string;
      lines: ParsedScriptLine[];
    }> = [];

    for (const line of lines) {
      if (line.kind === 'scene_heading' || scenes.length === 0) {
        const heading = line.kind === 'scene_heading' ? line.text : undefined;
        const sceneNumber = heading ? extractSceneNumber(heading) : undefined;
        scenes.push({
          ...(heading ? { heading } : {}),
          ...(sceneNumber ? { sceneNumber } : {}),
          lines: [line],
        });
      } else {
        scenes[scenes.length - 1]!.lines.push(line);
      }
    }

    const chunks: ScriptChunk[] = [];
    let chunkIndex = 0;

    for (const scene of scenes) {
      let bucket: ParsedScriptLine[] = [];
      let bucketChars = 0;

      const flushBucket = () => {
        if (bucket.length === 0) return;
        const startOffset = bucket[0]!.startOffset;
        const endOffset = bucket[bucket.length - 1]!.endOffset;
        const speakers = [
          ...new Set(
            bucket
              .map((item) => item.speaker)
              .filter((value): value is string => Boolean(value)),
          ),
        ];
        const entityMentions = [
          ...new Set(
            bucket.flatMap((item) =>
              extractLineEntities(item.text, item.speaker),
            ),
          ),
        ];
        chunkIndex += 1;
        chunks.push({
          chunkIndex,
          ...(scene.sceneNumber ? { sceneNumber: scene.sceneNumber } : {}),
          ...(scene.heading ? { sceneHeading: scene.heading } : {}),
          startOffset,
          endOffset,
          text: sourceText.slice(startOffset, endOffset),
          speakers,
          ...(entityMentions.length > 0 ? { entityMentions } : {}),
          hasNegation: bucket.some((item) => item.polarity === 'negative'),
          lines: [...bucket],
        });
      };

      for (const line of scene.lines) {
        const lineLen = line.text.length + 1;
        if (bucket.length > 0 && bucketChars + lineLen > maxChunkChars) {
          flushBucket();
          // Retain tail overlap lines within the same scene.
          const overlapLines: ParsedScriptLine[] = [];
          let acc = 0;
          for (let i = bucket.length - 1; i >= 0; i -= 1) {
            const candidate = bucket[i]!;
            if (acc + candidate.text.length > overlapChars) break;
            overlapLines.unshift(candidate);
            acc += candidate.text.length + 1;
          }
          bucket = overlapLines;
          bucketChars = acc;
        }
        bucket.push(line);
        bucketChars += lineLen;
      }

      flushBucket();
    }

    return chunks;
  }

  private buildFixedWindowChunks(
    sourceText: string,
    lines: readonly ParsedScriptLine[],
    maxChunkChars: number,
    overlapChars: number,
  ): ScriptChunk[] {
    if (sourceText.trim().length === 0) return [];
    const chunks: ScriptChunk[] = [];
    const step = Math.max(1, maxChunkChars - overlapChars);
    let start = 0;
    let chunkIndex = 0;

    while (start < sourceText.length) {
      const end = Math.min(sourceText.length, start + maxChunkChars);
      const slice = sourceText.slice(start, end);
      if (slice.trim().length > 0) {
        const overlappingLines = lines.filter(
          (line) => line.endOffset > start && line.startOffset < end,
        );
        const speakers = [
          ...new Set(
            overlappingLines
              .map((item) => item.speaker)
              .filter((value): value is string => Boolean(value)),
          ),
        ];
        const entityMentions = [
          ...new Set(
            overlappingLines.flatMap((item) =>
              extractLineEntities(item.text, item.speaker),
            ),
          ),
        ];
        chunkIndex += 1;
        chunks.push({
          chunkIndex,
          startOffset: start,
          endOffset: end,
          text: slice,
          speakers,
          ...(entityMentions.length > 0 ? { entityMentions } : {}),
          hasNegation: overlappingLines.some(
            (item) => item.polarity === 'negative',
          ),
          lines: overlappingLines,
        });
      }
      if (end >= sourceText.length) break;
      start += step;
    }

    return chunks;
  }

  /**
   * Produces finer-grained retrieval child chunks bound to their parent chunk,
   * enriched with contextual prefixes so embedding and lexical retrieval retain
   * scene/speaker/entity context even for short dialogue turns.
   */
  private buildChildChunks(
    sourceText: string,
    parentChunks: readonly ScriptChunk[],
    childMaxChars: number,
    childOverlapChars: number,
  ): ScriptChildChunk[] {
    const children: ScriptChildChunk[] = [];
    let childIndex = 0;

    for (const parent of parentChunks) {
      if (parent.lines.length === 0) {
        const prefix = buildContextualPrefix(
          parent.sceneHeading,
          parent.speakers,
          parent.entityMentions ?? [],
        );
        childIndex += 1;
        children.push({
          childIndex,
          parentChunkIndex: parent.chunkIndex,
          ...(parent.sceneNumber ? { sceneNumber: parent.sceneNumber } : {}),
          ...(parent.sceneHeading ? { sceneHeading: parent.sceneHeading } : {}),
          contextualPrefix: prefix,
          startOffset: parent.startOffset,
          endOffset: parent.endOffset,
          text: parent.text,
          contextualText: prefix ? `${prefix}\n${parent.text}` : parent.text,
          speakers: [...parent.speakers],
          entityMentions: [...(parent.entityMentions ?? [])],
          hasNegation: parent.hasNegation,
        });
        continue;
      }

      let bucket: ParsedScriptLine[] = [];
      let bucketChars = 0;

      const flushChild = () => {
        if (bucket.length === 0) return;
        const startOffset = bucket[0]!.startOffset;
        const endOffset = bucket[bucket.length - 1]!.endOffset;
        const text = sourceText.slice(startOffset, endOffset);
        const speakers = [
          ...new Set(
            bucket
              .map((item) => item.speaker)
              .filter((value): value is string => Boolean(value)),
          ),
        ];
        const entityMentions = [
          ...new Set(
            bucket.flatMap((item) =>
              extractLineEntities(item.text, item.speaker),
            ),
          ),
        ];
        const prefix = buildContextualPrefix(
          parent.sceneHeading,
          speakers.length > 0 ? speakers : parent.speakers,
          entityMentions,
        );
        childIndex += 1;
        children.push({
          childIndex,
          parentChunkIndex: parent.chunkIndex,
          ...(parent.sceneNumber ? { sceneNumber: parent.sceneNumber } : {}),
          ...(parent.sceneHeading ? { sceneHeading: parent.sceneHeading } : {}),
          contextualPrefix: prefix,
          startOffset,
          endOffset,
          text,
          contextualText: prefix ? `${prefix}\n${text}` : text,
          speakers,
          entityMentions,
          hasNegation: bucket.some((item) => item.polarity === 'negative'),
        });
      };

      for (const line of parent.lines) {
        const lineLen = line.text.length + 1;
        if (bucket.length > 0 && bucketChars + lineLen > childMaxChars) {
          flushChild();
          const overlapLines: ParsedScriptLine[] = [];
          let acc = 0;
          for (let i = bucket.length - 1; i >= 0; i -= 1) {
            const candidate = bucket[i]!;
            if (acc + candidate.text.length > childOverlapChars) break;
            overlapLines.unshift(candidate);
            acc += candidate.text.length + 1;
          }
          bucket = overlapLines;
          bucketChars = acc;
        }
        bucket.push(line);
        bucketChars += lineLen;
      }

      flushChild();
    }

    return children;
  }
}
