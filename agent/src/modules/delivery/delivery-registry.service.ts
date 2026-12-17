import {Injectable} from '@nestjs/common';
import {z} from 'zod';
import {
  draftCardKind,
  parseDraftResult,
} from '../skill/skill-draft-result.parser.js';
import type {
  SkillDeliveryKind,
  SkillRuntimeMetadata,
} from '../skill/skill.types.js';

type DeliveryMetadata = Pick<
  SkillRuntimeMetadata,
  'deliveryKind' | 'deliveryKinds' | 'deliveryCount'
>;

export interface DeliveryValidationResult {
  draft?: NonNullable<ReturnType<typeof parseDraftResult>>;
  valid: boolean;
  reason?: string;
}

export interface DeliveryStrategy {
  readonly kind: SkillDeliveryKind;
  validate(output: string, meta: DeliveryMetadata): DeliveryValidationResult;
}

/**
 * Zero-hardcoding Delivery Strategy Registry.
 * Routes output validation and writeback solely by `metadata['glowloom.delivery']`,
 * never by hardcoded Skill names.
 */
@Injectable()
export class DeliveryRegistryService {
  private readonly strategies = new Map<SkillDeliveryKind, DeliveryStrategy>();

  constructor() {
    this.register({
      kind: 'text',
      validate(output) {
        return output.trim().length > 0
          ? {valid: true}
          : {valid: false, reason: 'Expected non-empty text output'};
      },
    });
    this.register({...this.get('text'), kind: 'canvas-scene'});
    this.register({
      kind: 'json-string-list',
      validate(output) {
        try {
          const ok = z
            .array(z.string().trim().min(1))
            .min(1)
            .safeParse(JSON.parse(output)).success;
          return ok
            ? {valid: true}
            : {valid: false, reason: 'Expected non-empty JSON string array'};
        } catch {
          return {valid: false, reason: 'Invalid JSON string list'};
        }
      },
    });
    this.register({
      kind: 'shot-field',
      validate(output) {
        const trimmed = output.trim();
        const valid =
          trimmed.length > 0 &&
          Array.from(trimmed).length <= 500 &&
          !/[\r\n]/.test(trimmed) &&
          !output.includes('\0');
        return valid
          ? {valid: true}
          : {
              valid: false,
              reason: 'Expected single-line shot field value (<= 500 chars)',
            };
      },
    });
    this.register({
      kind: 'canvas-cards',
      validate(output, meta) {
        const allowedKinds = new Set(
          meta.deliveryKinds.filter(
            (k): k is z.infer<typeof draftCardKind> =>
              draftCardKind.safeParse(k).success,
          ),
        );
        const parsed = parseDraftResult(output, allowedKinds);
        if (!parsed || parsed.cards.length === 0) {
          return {valid: false, reason: 'Expected valid canvas draft cards'};
        }
        if (
          meta.deliveryCount !== undefined &&
          parsed.cards.length !== meta.deliveryCount
        ) {
          return {
            valid: false,
            reason: `Expected exactly ${meta.deliveryCount} canvas cards, got ${parsed.cards.length}`,
          };
        }
        return {valid: true, draft: parsed};
      },
    });
    this.register({
      kind: 'evidence-review',
      validate(output) {
        try {
          const parsed = z
            .object({
              findings: z
                .array(
                  z.object({
                    judgment: z.enum([
                      'supported',
                      'contradicted',
                      'insufficient',
                    ]),
                    statement: z.string().trim().min(1),
                    citations: z.array(z.string().regex(/^E[1-9]\d*$/)),
                  }),
                )
                .min(1),
            })
            .safeParse(JSON.parse(output));
          return parsed.success
            ? {valid: true}
            : {valid: false, reason: 'Expected structured evidence findings'};
        } catch {
          return {valid: false, reason: 'Invalid evidence review JSON'};
        }
      },
    });
  }

  register(strategy: DeliveryStrategy): void {
    this.strategies.set(strategy.kind, strategy);
  }

  get(kind: SkillDeliveryKind): DeliveryStrategy {
    const strategy = this.strategies.get(kind);
    if (!strategy) {
      throw new Error(`Unregistered delivery strategy: ${kind}`);
    }
    return strategy;
  }

  validate(output: string, meta: DeliveryMetadata): DeliveryValidationResult {
    return this.get(meta.deliveryKind).validate(output, meta);
  }
}
