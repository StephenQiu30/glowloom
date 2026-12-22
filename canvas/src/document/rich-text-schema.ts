import {getSchema, Node, type JSONContent} from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import Mention from '@tiptap/extension-mention';
import TextAlign from '@tiptap/extension-text-align';

const mention = Mention.extend({
  addAttributes() {
    return {...this.parent?.(), token: {default: null}};
  },
});

// Glowloom stores reference identity separately from transient preview URLs and labels.
const reference = Node.create({
  name: 'reference',
  group: 'inline',
  inline: true,
  atom: true,
  addAttributes: () => ({referenceId: {default: null}}),
  renderHTML: ({node}) => [
    'span',
    {'data-reference-id': node.attrs.referenceId},
  ],
});

export const richTextSchema: ReturnType<typeof getSchema> = getSchema([
  StarterKit.configure({undoRedo: false}),
  TextAlign.configure({
    types: ['paragraph', 'heading'],
    alignments: ['left', 'center', 'right'],
  }),
  mention,
  reference,
]);

const ALLOWED_ATTRS: Record<string, string[]> = {
  paragraph: ['textAlign'],
  heading: ['level', 'textAlign'],
  orderedList: ['start'],
  codeBlock: ['language'],
  mention: ['id', 'label', 'token'],
  reference: ['referenceId'],
  link: ['href', 'target', 'rel', 'class'],
};

const fail = (code: string): Error => Object.assign(new Error(code), {code});

function isRichTextRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object';
}

/** Remove editor-only attributes, never silently discard unknown business data. */
export function persistentRichText(value: unknown): JSONContent {
  const node = structuredClone(value);
  const walk = (item: unknown, depth = 0): void => {
    if (depth > 32 || !isRichTextRecord(item)) {
      throw fail('INVALID_RICH_TEXT');
    }
    const itemType = typeof item.type === 'string' ? item.type : '';
    const itemAttrs = isRichTextRecord(item.attrs) ? item.attrs : undefined;
    if (
      itemType === 'reference' &&
      (typeof itemAttrs?.referenceId !== 'string' ||
        !itemAttrs.referenceId.length ||
        itemAttrs.referenceId.length > 128)
    ) {
      throw fail('INVALID_REFERENCE_IDENTITY');
    }
    if (itemAttrs) {
      if (itemType === 'mention') delete itemAttrs.mentionSuggestionChar;
      for (const field of Object.keys(itemAttrs)) {
        if (
          field === 'textAlign' &&
          ['paragraph', 'heading'].includes(itemType)
        ) {
          // Tiptap adds a null default. Omit it so opening legacy documents
          // cannot alter their persisted representation or accepted graph hash.
          if (itemAttrs.textAlign === null) {
            delete itemAttrs.textAlign;
          } else if (
            typeof itemAttrs.textAlign !== 'string' ||
            !['left', 'center', 'right'].includes(itemAttrs.textAlign)
          ) {
            throw fail('INVALID_TEXT_ALIGNMENT');
          }
          continue;
        }
        if (
          (itemType === 'orderedList' && field === 'type') ||
          (itemType === 'link' && field === 'title')
        ) {
          if (itemAttrs[field] !== null) {
            throw fail('UNREGISTERED_TEXT_ATTRIBUTE');
          }
          delete itemAttrs[field];
        } else if (!(ALLOWED_ATTRS[itemType] ?? []).includes(field)) {
          throw fail('UNREGISTERED_TEXT_ATTRIBUTE');
        }
      }
      if (!Object.keys(itemAttrs).length) delete item.attrs;
    }
    if (Array.isArray(item.content)) {
      for (const child of item.content) walk(child, depth + 1);
    }
    if (Array.isArray(item.marks)) {
      for (const mark of item.marks) walk(mark, depth + 1);
    }
  };
  walk(node);
  return node as JSONContent;
}

export function normalizeRichText(value: unknown): JSONContent {
  const input = persistentRichText(value);
  const node = richTextSchema.nodeFromJSON(input);
  node.check();
  return persistentRichText(node.toJSON());
}
