import { Injectable, Logger } from '@nestjs/common';
import { MemoryStoreBackendService } from '@/intelligence/user-memory/memory-store-backend.service';
import { UserMemoryService } from '@/intelligence/user-memory/user-memory.service';
import type { UserMemoryIndex } from '@/intelligence/user-memory/user-memory.types';
import { GraphDbService } from '../graph-db.service';
import type { AgentMemory, AgentMemoryStoreRequest } from '../interfaces/agent-memory.interface';
import { AgentMemoryService } from './agent-memory.service';

/**
 * Sends Flow's per-user memory reads and writes to the store chosen by
 * MEMORY_STORE_BACKEND: Postgres (UserMemoryService, the default) or the
 * Memgraph AgentMemory nodes (AgentMemoryService, kept for rollback).
 */
@Injectable()
export class AgentMemoryRouterService {
  private readonly logger = new Logger(AgentMemoryRouterService.name);

  constructor(
    private readonly backend: MemoryStoreBackendService,
    private readonly userMemory: UserMemoryService,
    private readonly agentMemory: AgentMemoryService,
    private readonly graphDb: GraphDbService,
  ) {}

  usesPostgres(): boolean {
    return this.backend.usesPostgres();
  }

  async store(request: AgentMemoryStoreRequest): Promise<number> {
    return this.usesPostgres()
      ? this.userMemory.storeAgentMemories(request)
      : this.agentMemory.store(request);
  }

  /** Memories for a prompt, best first. The index comes only from Postgres. */
  async getForInjection(request: {
    userId: string;
    organizationId: string;
    query?: string;
  }): Promise<{ memories: AgentMemory[]; memoryIndex?: UserMemoryIndex }> {
    if (!this.usesPostgres()) {
      return {
        memories: await this.agentMemory.getForUser(request.userId, request.organizationId),
      };
    }
    const { memories, index } = await this.userMemory.getForInjection(request);
    return { memories, memoryIndex: index };
  }

  /**
   * Forgets what was learned from one chat. On Postgres, the graph still holds
   * the chat's AI traces and any memories stored there before the switch, and
   * the Memgraph copy job would bring those memories back, so they are
   * deleted too while Memgraph runs. That part is best effort: Memgraph is
   * being retired and must not block chat deletion.
   */
  async forgetConversation(request: {
    userId: string;
    organizationId: string;
    conversationId: string;
  }): Promise<{ memories: number; traces: number }> {
    if (!this.usesPostgres()) {
      return this.agentMemory.forgetConversation(request);
    }

    const memories = await this.userMemory.forgetConversation(
      request.userId,
      request.conversationId,
    );
    let traces = 0;
    if (this.graphDb.isAvailable()) {
      try {
        const legacy = await this.agentMemory.forgetConversation(request);
        traces = legacy.traces;
      } catch (error) {
        this.logger.warn(
          `Forgetting conversation in Memgraph failed for user ${request.userId}`,
          error,
        );
      }
    }
    return { memories, traces };
  }
}
