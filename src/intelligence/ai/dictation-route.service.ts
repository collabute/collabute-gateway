import { Inject, Injectable, Logger, forwardRef } from '@nestjs/common';
import { ConfigService } from '@/core/config/config.service';
import { AgentMemoryRouterService } from '@/intelligence/context-graph/services/agent-memory-router.service';
import type { RequestUser } from '@/identity/session/types';
import {
  DICTATION_EVALUATE_URL,
  dictationEvaluationBody,
  routeFinishedTranscript,
  type DictationRouteResult,
} from './dictation-route';

@Injectable()
export class DictationRouteService {
  private readonly logger = new Logger(DictationRouteService.name);

  constructor(
    private readonly configService: ConfigService,
    @Inject(forwardRef(() => AgentMemoryRouterService))
    private readonly agentMemory: AgentMemoryRouterService,
  ) {}

  route(user: RequestUser, transcript: string): Promise<DictationRouteResult> {
    return routeFinishedTranscript({
      transcript,
      userId: user.id,
      organizationId: user.activeOrganizationId ?? user.membership?.organizationId ?? null,
      evaluate: (text) => this.evaluate(text),
      store: (request) => this.agentMemory.store(request),
    });
  }

  private async evaluate(transcript: string): Promise<unknown> {
    const apiKey = this.configService.get('AI_GATEWAY_API_KEY');
    if (!apiKey) {
      throw new Error('AI_GATEWAY_API_KEY is not configured');
    }

    const response = await fetch(DICTATION_EVALUATE_URL, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(dictationEvaluationBody(transcript)),
      signal: AbortSignal.timeout(4_000),
    });

    if (!response.ok) {
      const detail = await response.text().catch(() => '');
      this.logger.warn(`Dictation decision failed: ${response.status} ${detail.slice(0, 300)}`);
      throw new Error(`Dictation decision failed: ${response.status}`);
    }

    return response.json();
  }
}
