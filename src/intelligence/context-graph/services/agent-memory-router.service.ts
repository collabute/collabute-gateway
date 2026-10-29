import { Injectable } from '@nestjs/common';
import { MemoryStoreBackendService } from '@/intelligence/user-memory/memory-store-backend.service';
import { UserMemoryService } from '@/intelligence/user-memory/user-memory.service';
import type {
  MemoryReadPurpose,
  UserMemoryIndex,
} from '@/intelligence/user-memory/user-memory.types';
import { GraphDbService } from '../graph-db.service';
import type { AgentMemory, AgentMemoryStoreRequest } from '../interfaces/agent-memory.interface';
import { AgentMemoryService } from './agent-memory.service';

/** How long forgetting a chat may wait on Memgraph before the request fails. */
export const MEMGRAPH_FORGET_TIMEOUT_MS = 15_000;

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms} ms`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/**
 * Sends Flow's per-user memory reads and writes to the store chosen by
 * MEMORY_STORE_BACKEND: the Memgraph AgentMemory nodes (AgentMemoryService,
 * the default for this release) or Postgres (UserMemoryService).
 */
@Injectable()
export class AgentMemoryRouterService {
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
    purpose?: MemoryReadPurpose;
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
   * Forgets what was learned from one chat, in both stores whatever the
   * backend: Postgres holds copied (or, on `postgres`, new) memories, and
   * Memgraph holds the chat's AI traces and the memories the copy reads.
   * When Memgraph is configured, a failed or timed-out delete there rejects,
   * so the caller (meeting-service) keeps the chat and can retry; both
   * deletes are idempotent. Memgraph is skipped only when it isn't configured.
   */
  async forgetConversation(request: {
    userId: string;
    organizationId: string;
    conversationId: string;
  }): Promise<{ memories: number; traces: number }> {
    const postgresMemories = await this.userMemory.forgetConversation(
      request.userId,
      request.conversationId,
    );
    if (!this.graphDb.isAvailable()) {
      return { memories: postgresMemories, traces: 0 };
    }

    const legacy = await withTimeout(
      this.agentMemory.forgetConversation(request),
      MEMGRAPH_FORGET_TIMEOUT_MS,
      'Forgetting the conversation in Memgraph',
    );
    return {
      memories: this.usesPostgres() ? postgresMemories : legacy.memories,
      traces: legacy.traces,
    };
  }
}
