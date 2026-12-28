import {Injectable} from '@nestjs/common';
import {
  type parseDraftResult,
  validateDeliveryOutput,
} from '@/modules/skill/skill-draft-result.parser.js';
import type {
  SkillDeliveryKind,
  SkillRuntimeMetadata,
} from '@/modules/skill/skill.types.js';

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

const BUILTIN_DELIVERY_KINDS: readonly SkillDeliveryKind[] = [
  'text',
  'canvas-scene',
  'json-string-list',
  'shot-field',
  'canvas-cards',
  'evidence-review',
];

/**
 * Zero-hardcoding Delivery Strategy Registry.
 * Routes output validation and writeback solely by `metadata['glowloom.delivery']`,
 * never by hardcoded Skill names.
 */
@Injectable()
export class DeliveryRegistryService {
  private readonly strategies = new Map<SkillDeliveryKind, DeliveryStrategy>();

  constructor() {
    for (const kind of BUILTIN_DELIVERY_KINDS) {
      this.register({
        kind,
        validate: (output, meta) =>
          validateDeliveryOutput(output, {
            type: kind,
            kinds: meta.deliveryKinds,
            ...(meta.deliveryCount !== undefined
              ? {count: meta.deliveryCount}
              : {}),
          }),
      });
    }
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
