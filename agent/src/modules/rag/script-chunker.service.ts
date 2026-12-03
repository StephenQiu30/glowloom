import { Injectable } from '@nestjs/common';
import type {
  ParsedScriptLine,
  ScriptChunk,
  ScriptChunkingOptions,
  ScriptChunkingResult,
  ScriptFactCandidate,
  ScriptLineKind,
  StatementPolarity,
} from './rag.types.js';

const DEFAULT_MAX_CHUNK_CHARS = 1_200;
const DEFAULT_OVERLAP_CHARS = 160;

const SCENE_HEADING_RE =
  /^(?:第[一二三四五六七八九十百千0-9]+[集场幕]|(?:INT|EXT|INT\.\/EXT|内景|外景|日|夜|场景)\s*[\d一二三四五六七八九十.-]*|\d+-\d+\s+\S+)/i;

const DIALOGUE_RE =
  /^([\u4e00-\u9fa5A-Za-z0-9_·]{1,20})\s*(?:[（(]([^）)]{1,20})[）)])?\s*[：:]\s*(.+)$/;

const VOICEOVER_HINT_RE = /(?:画外音|旁白|OS|O\.S\.|VO|V\.O\.|电话声|广播)/i;
const INNER_MONOLOGUE_HINT_RE = /(?:内心|心声|独白|心想|暗想)/;
const NEGATION_RE =
  /(?:还没|没有|未曾|从未|并未|不是|不能|别|不要|不曾|否认|拒不|绝不|尚未)/;
const UNCERTAIN_RE =
  /(?:也许|可能|大概|似乎|好像|听说|难道|吗[？?]?$|是不是|不知)/;
const ACTION_FACT_RE =
  /(?:戒指|钥匙|信|刀|枪|玉佩|手机|药|交|给|藏|拿|丢|偷|递|戴|摘|发现|看见|揭示|秘密|刻字|签|毁)/;

function detectPolarity(text: string): StatementPolarity {
  if (NEGATION_RE.test(text)) return 'negative';
  if (UNCERTAIN_RE.test(text) || /[？?]$/.test(text.trim())) {
    return 'uncertain';
  }
  return 'affirmative';
}

function classifyLine(
  rawLine: string,
  lineNumber: number,
  startOffset: number,
  endOffset: number,
): ParsedScriptLine {
  const trimmed = rawLine.trim();
  const polarity = detectPolarity(trimmed);

  if (SCENE_HEADING_RE.test(trimmed)) {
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

/**
 * Deterministic Chinese/English script parser and chunker (Design 50 §4.4 & §6.2).
 *
 * Preserves exact UTF-16 character `[startOffset, endOffset)` spans into the
 * original source text, never rewrites dialogue, classifies scene headings /
 * dialogue / voiceover / inner monologue / action, and tags negation/uncertainty
 * polarity so negative statements (e.g. "我还没把戒指给阿兄") are never inverted.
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

    const parsedLines = this.parseLines(sourceText);
    const allSpeakers = new Set<string>();
    const facts: ScriptFactCandidate[] = [];
    let currentSceneHeading: string | undefined;

    for (const line of parsedLines) {
      if (line.kind === 'scene_heading') {
        currentSceneHeading = line.text;
      }
      if (line.speaker) {
        allSpeakers.add(line.speaker);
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

    return {
      strategy,
      chunks,
      facts,
      speakers: [...allSpeakers],
    };
  }

  private parseLines(sourceText: string): ParsedScriptLine[] {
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
          classifyLine(raw, lineNumber, cursor + leadingWs, trimmedEnd),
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

    // Group lines by scene heading first.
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
        chunkIndex += 1;
        chunks.push({
          chunkIndex,
          ...(scene.sceneNumber ? { sceneNumber: scene.sceneNumber } : {}),
          ...(scene.heading ? { sceneHeading: scene.heading } : {}),
          startOffset,
          endOffset,
          text: sourceText.slice(startOffset, endOffset),
          speakers,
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
        chunkIndex += 1;
        chunks.push({
          chunkIndex,
          startOffset: start,
          endOffset: end,
          text: slice,
          speakers,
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
}
