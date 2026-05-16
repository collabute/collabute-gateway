import { Injectable, Logger } from '@nestjs/common';
import type { CandidateNode } from './retrieval.types';

@Injectable()
export class RerankerService {
  private readonly logger = new Logger(RerankerService.name);

  rank(candidates: CandidateNode[]): CandidateNode[] {
    try {
      return candidates
        .map((candidate) => ({
          candidate,
          score: this.scoreCandidate(candidate),
        }))
        .sort((a, b) => b.score - a.score)
        .map(({ candidate, score }) => ({
          ...candidate,
          metadata: {
            ...(candidate.metadata ?? {}),
            rerankedScore: score,
          },
        }));
    } catch (error) {
      this.logger.error('Failed to rerank candidates', error);
      return candidates;
    }
  }

  private scoreCandidate(candidate: CandidateNode): number {
    const semantic = this.clamp(candidate.semanticScore);
    const recency = this.calculateRecencyScore(candidate.date);
    const relationProximity = this.calculateRelationProximity(candidate.relationDistance);
    const sourceConfidence = this.clamp(
      candidate.sourceConfidence ?? this.defaultSourceConfidence(candidate.source),
    );

    return semantic * 0.55 + recency * 0.2 + relationProximity * 0.15 + sourceConfidence * 0.1;
  }

  private calculateRecencyScore(rawDate?: string): number {
    if (!rawDate) {
      return 0.5;
    }

    const ts = Date.parse(rawDate);
    if (Number.isNaN(ts)) {
      return 0.5;
    }

    const now = Date.now();
    const ageMs = Math.max(0, now - ts);
    const ageDays = ageMs / (1000 * 60 * 60 * 24);

    // Half-life of 30 days.
    const decay = Math.exp((-Math.log(2) * ageDays) / 30);
    return this.clamp(decay);
  }

  private calculateRelationProximity(distance?: number): number {
    if (!distance || distance <= 0) {
      return 0.5;
    }

    return this.clamp(1 / distance);
  }

  private defaultSourceConfidence(source: CandidateNode['source']): number {
    switch (source) {
      case 'graph_memory':
      case 'neo4j_memory':
        return 0.85;
      case 'meeting_transcript':
        return 0.8;
      case 'feedback_store':
        return 0.75;
      case 'task_service':
        return 0.7;
      default:
        return 0.65;
    }
  }

  private clamp(value: number): number {
    if (!Number.isFinite(value)) {
      return 0;
    }

    return Math.max(0, Math.min(1, value));
  }
}
