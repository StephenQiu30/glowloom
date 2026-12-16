import {type z} from 'zod';
import {draftCardKind} from './skill-draft-result.parser.js';
import {skillToolBinding} from './skill-definition.loader.js';
import type {DomainSnapshot} from './skill-domains.loader.js';
import type {DynamicSkillPackage} from './skill.types.js';

const validCardKinds = new Set(draftCardKind.options);

/**
 * Determines whether a DynamicSkillPackage declares structured runtime contract
 * metadata (scope, delivery strategy, role, tools, or studio phrases).
 */
export function hasRuntimeContract(pkg: DynamicSkillPackage): boolean {
  return (
    pkg.runtime.scope !== 'submitted-text' ||
    pkg.runtime.deliveryKind !== 'text' ||
    pkg.runtime.role !== undefined ||
    pkg.runtime.tools.length > 0 ||
    pkg.runtime.studioPhrases.length > 0
  );
}

/**
 * Projects a standard `resources/skills/<name>/SKILL.md` package with
 * `metadata['glowloom.*']` into an immutable runtime execution contract snapshot.
 */
export function dynamicSkillToDomainSnapshot(
  pkg: DynamicSkillPackage,
): DomainSnapshot {
  const {runtime} = pkg;
  const parsedCardKinds = runtime.deliveryKinds.filter(
    (k): k is z.infer<typeof draftCardKind> =>
      validCardKinds.has(k as z.infer<typeof draftCardKind>),
  );

  const output: DomainSnapshot['contract']['output'] =
    runtime.deliveryKind === 'evidence-review'
      ? {
          type: 'evidence-review',
          description: pkg.description,
          ...(runtime.deliveryMinEpisodes !== undefined
            ? {minEpisodes: runtime.deliveryMinEpisodes}
            : {}),
        }
      : runtime.deliveryKind === 'shot-field'
        ? {type: 'shot-field', description: pkg.description}
        : runtime.deliveryKind === 'canvas-cards'
          ? {
              type: 'canvas-cards',
              description: pkg.description,
              kinds: parsedCardKinds.length > 0 ? parsedCardKinds : ['shot'],
              ...(runtime.deliveryCount !== undefined
                ? {count: runtime.deliveryCount}
                : {}),
            }
          : {
              type:
                runtime.deliveryKind === 'json-string-list'
                  ? 'json-string-list'
                  : 'text',
              description: pkg.description,
            };

  const optionalTools = new Set(runtime.optionalTools);
  const servers = runtime.mcpServers;
  const tools: DomainSnapshot['contract']['tools'] = runtime.tools.map(tool => {
    return {
      ...skillToolBinding(tool, servers),
      effect: 'read' as const,
      optional: optionalTools.has(tool),
      inputSchema: {type: 'object' as const, not: {}},
    };
  });

  const experts: DomainSnapshot['contract']['experts'] =
    runtime.role && runtime.role !== 'producer'
      ? [
          {
            id: `${pkg.name.replaceAll('-', '_')}_expert`,
            role: runtime.role,
            instructions: pkg.instructions.slice(0, 4000) || pkg.description,
          },
        ]
      : [];

  return {
    contract: {
      id: pkg.name,
      title: runtime.title ?? pkg.catalogTitle ?? pkg.name,
      version: runtime.version,
      source: runtime.source ?? `glowloom:${pkg.sourceKind}`,
      appliesTo: pkg.description,
      ...(runtime.studioPhrases.length > 0
        ? {studioPhrases: runtime.studioPhrases}
        : {}),
      excludes: 'Out of scope tasks',
      input: {type: 'text', description: 'User creative goal'},
      output,
      scope: runtime.scope,
      skills: [pkg.name],
      experts,
      tools,
    },
    digest: pkg.digest,
    allowPartial: optionalTools.size > 0,
    ...(runtime.reasoningEffort
      ? {reasoningEffort: runtime.reasoningEffort}
      : {}),
  };
}
