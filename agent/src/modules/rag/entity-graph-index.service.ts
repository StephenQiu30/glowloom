import { Injectable } from '@nestjs/common';
import type { ScriptChunk, ScriptFactCandidate } from './rag.types.js';

export interface EntityAppearance {
  episodeId: string;
  episodeTitle?: string;
  sceneHeading?: string;
  sceneNumber?: string;
  startOffset: number;
  endOffset: number;
  coEntities: string[];
  snippet: string;
}

export interface EntityFactEntry {
  episodeId: string;
  sceneHeading?: string;
  speaker?: string;
  polarity: ScriptFactCandidate['polarity'];
  statement: string;
}

export interface EntityGraphNode {
  entity: string;
  appearances: EntityAppearance[];
  relatedEntities: Array<{ entity: string; coOccurrenceCount: number }>;
  facts: EntityFactEntry[];
}

export interface ProjectEntityGraph {
  entities: Record<string, EntityGraphNode>;
  episodeCount: number;
}

export interface EpisodeEntitySourceInput {
  episodeId: string;
  episodeTitle?: string;
  chunks: readonly ScriptChunk[];
  facts: readonly ScriptFactCandidate[];
}

/**
 * Lightweight Entity–Episode–Fact Graph Index (Light GraphRAG).
 *
 * Aggregates `speakers`, `entityMentions`, and `facts` extracted by
 * `ScriptChunkerService` across multiple episodes so cross-episode tracking
 * queries ("某道具/人物在各集的变化") can retrieve complete trajectories
 * without being truncated by flat Top-K chunk limits.
 */
@Injectable()
export class EntityGraphIndexService {
  buildGraph(
    episodes: readonly EpisodeEntitySourceInput[],
  ): ProjectEntityGraph {
    const nodes = new Map<
      string,
      {
        appearances: EntityAppearance[];
        coCounts: Map<string, number>;
        facts: EntityFactEntry[];
      }
    >();

    const ensureNode = (entity: string) => {
      const normalized = entity.trim();
      let node = nodes.get(normalized);
      if (!node) {
        node = {
          appearances: [],
          coCounts: new Map(),
          facts: [],
        };
        nodes.set(normalized, node);
      }
      return node;
    };

    for (const ep of episodes) {
      for (const chunk of ep.chunks) {
        const mentioned = [
          ...new Set([...chunk.speakers, ...(chunk.entityMentions ?? [])]),
        ]
          .map((e) => e.trim())
          .filter((e) => e.length >= 2);
        if (mentioned.length === 0) continue;

        const snippet = chunk.text.replace(/\s+/g, ' ').trim().slice(0, 160);
        for (const entity of mentioned) {
          const node = ensureNode(entity);
          const coEntities = mentioned.filter((other) => other !== entity);
          node.appearances.push({
            episodeId: ep.episodeId,
            ...(ep.episodeTitle ? { episodeTitle: ep.episodeTitle } : {}),
            ...(chunk.sceneHeading ? { sceneHeading: chunk.sceneHeading } : {}),
            ...(chunk.sceneNumber ? { sceneNumber: chunk.sceneNumber } : {}),
            startOffset: chunk.startOffset,
            endOffset: chunk.endOffset,
            coEntities,
            snippet,
          });
          for (const other of coEntities) {
            node.coCounts.set(other, (node.coCounts.get(other) ?? 0) + 1);
          }
        }
      }

      for (const fact of ep.facts) {
        const factEntities = [
          ...new Set([
            ...(fact.speaker ? [fact.speaker] : []),
            ...(fact.entities ?? []),
          ]),
        ]
          .map((e) => e.trim())
          .filter((e) => e.length >= 2);
        for (const entity of factEntities) {
          const node = ensureNode(entity);
          node.facts.push({
            episodeId: ep.episodeId,
            ...(fact.sceneHeading ? { sceneHeading: fact.sceneHeading } : {}),
            ...(fact.speaker ? { speaker: fact.speaker } : {}),
            polarity: fact.polarity,
            statement: fact.statement,
          });
        }
      }
    }

    const entities: Record<string, EntityGraphNode> = {};
    for (const [entity, raw] of nodes.entries()) {
      const relatedEntities = [...raw.coCounts.entries()]
        .map(([other, count]) => ({
          entity: other,
          coOccurrenceCount: count,
        }))
        .sort((a, b) => b.coOccurrenceCount - a.coOccurrenceCount)
        .slice(0, 12);
      entities[entity] = {
        entity,
        appearances: raw.appearances,
        relatedEntities,
        facts: raw.facts,
      };
    }

    return {
      entities,
      episodeCount: episodes.length,
    };
  }

  queryEntityTrajectory(
    graph: ProjectEntityGraph,
    query: string,
  ): EntityGraphNode[] {
    const normalized = query.trim().toLowerCase();
    if (!normalized) return [];
    const matched: EntityGraphNode[] = [];
    for (const node of Object.values(graph.entities)) {
      const lower = node.entity.toLowerCase();
      if (
        lower === normalized ||
        normalized.includes(lower) ||
        lower.includes(normalized)
      ) {
        matched.push(node);
      }
    }
    return matched.sort((a, b) => b.appearances.length - a.appearances.length);
  }
}
