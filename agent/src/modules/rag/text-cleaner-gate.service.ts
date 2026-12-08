import { createHash } from 'node:crypto';
import { Injectable } from '@nestjs/common';

export interface CleanedTextResult {
  cleaned: string;
  /** Maps index i in `cleaned` -> original UTF-16 code unit offset in raw input. */
  offsetMap: number[];
  originalLength: number;
  removedControlChars: number;
  replacementCharRatio: number;
  passed: boolean;
  failureCode?: 'empty_text' | 'mojibake_ratio_exceeded' | 'too_short';
}

export interface IngestionQualityWarning {
  code:
    | 'high_orphan_ratio'
    | 'high_duplicate_ratio'
    | 'low_heading_coverage'
    | 'template_placeholder_detected';
  message: string;
  chunkIndices?: number[];
}

const MIN_READABLE_CHARS = 10;
const MAX_REPLACEMENT_RATIO = 0.02;
const PLACEHOLDER_RE = /(?:TODO|TBD|待补充|占位符|Lorem ipsum|\[待填写\])/i;

export function normalizeForContentHash(text: string): string {
  return text.replace(/\s+/g, ' ').trim().toLowerCase();
}

export function sha256Hex(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

/**
 * Deterministic write-time text cleaner & hard quality gate for TXT, Markdown,
 * non-macro DOCX plain text, scripts, and canvas notes (Design 58 §4.1).
 * Explicitly excludes PDF/OCR.
 */
@Injectable()
export class TextCleanerGateService {
  cleanAndValidate(raw: string): CleanedTextResult {
    const originalLength = raw.length;
    const chars: string[] = [];
    const offsetMap: number[] = [];
    let removedControlChars = 0;
    let replacementChars = 0;

    for (let i = 0; i < raw.length; i += 1) {
      const code = raw.charCodeAt(i);
      // Strip UTF-8 BOM at start.
      if (i === 0 && code === 0xfeff) {
        removedControlChars += 1;
        continue;
      }
      // Normalize CRLF -> LF while preserving exact offset of the LF.
      if (code === 0x0d && raw.charCodeAt(i + 1) === 0x0a) {
        continue;
      }
      // Convert lone CR -> LF.
      if (code === 0x0d) {
        chars.push('\n');
        offsetMap.push(i);
        continue;
      }
      // Strip zero-width & illegal ASCII control chars (keep \n and \t).
      if (
        (code < 0x20 && code !== 0x0a && code !== 0x09) ||
        code === 0x7f ||
        code === 0x200b ||
        code === 0x200c ||
        code === 0x200d ||
        code === 0xfeff
      ) {
        removedControlChars += 1;
        continue;
      }
      if (code === 0xfffd) {
        replacementChars += 1;
      }
      chars.push(raw[i]!);
      offsetMap.push(i);
    }

    const cleaned = chars.join('');
    const nonWhitespaceLen = cleaned.replace(/\s+/g, '').length;
    const replacementCharRatio =
      nonWhitespaceLen > 0 ? replacementChars / nonWhitespaceLen : 0;

    if (nonWhitespaceLen === 0) {
      return {
        cleaned,
        offsetMap,
        originalLength,
        removedControlChars,
        replacementCharRatio,
        passed: false,
        failureCode: 'empty_text',
      };
    }

    if (replacementCharRatio > MAX_REPLACEMENT_RATIO) {
      return {
        cleaned,
        offsetMap,
        originalLength,
        removedControlChars,
        replacementCharRatio: Number(replacementCharRatio.toFixed(4)),
        passed: false,
        failureCode: 'mojibake_ratio_exceeded',
      };
    }

    if (nonWhitespaceLen < MIN_READABLE_CHARS) {
      return {
        cleaned,
        offsetMap,
        originalLength,
        removedControlChars,
        replacementCharRatio: Number(replacementCharRatio.toFixed(4)),
        passed: false,
        failureCode: 'too_short',
      };
    }

    return {
      cleaned,
      offsetMap,
      originalLength,
      removedControlChars,
      replacementCharRatio: Number(replacementCharRatio.toFixed(4)),
      passed: true,
    };
  }

  hasTemplatePlaceholders(text: string): boolean {
    return PLACEHOLDER_RE.test(text);
  }
}
