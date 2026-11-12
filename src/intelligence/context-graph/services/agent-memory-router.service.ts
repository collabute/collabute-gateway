import { Injectable } from '@nestjs/common';
import { UserMemoryService } from '@/intelligence/user-memory/user-memory.service';
import type {
  MemoryReadPurpose,
  MemorySearchResponse,
  UserMemoryIndex,
} from '@/intelligence/user-memory/user-memory.types';
import type { AgentMemory, AgentMemoryStoreRequest } from '../interfaces/agent-memory.interface';

/**
 * Flow's per-user memory reads and writes for the internal endpoints and
 * dictation, served from Postgres (UserMemoryService).
 */
@Injectable()
export class AgentMemoryRouterService {
  constructor(private readonly userMemory: UserMemoryService) {}

  async store(request: AgentMemoryStoreRequest): Promise<number> {
    return this.userMemory.storeAgentMemories(request);
  }

  /** Memories for a prompt, best first, with the memory index. */
  async getForInjection(request: {
    userId: string;
    organizationId: string;
    query?: string;
    purpose?: MemoryReadPurpose;
  }): Promise<{ memories: AgentMemory[]; memoryIndex?: UserMemoryIndex }> {
    const { memories, index } = await this.userMemory.getForInjection(request);
    return { memories, memoryIndex: index };
  }

  /** Searches the user's memories by meaning, with keywords as the fallback. */
  async search(request: {
    userId: string;
    organizationId: string;
    query: string;
    limit?: number;
  }): Promise<MemorySearchResponse> {
    return this.userMemory.search(request);
  }

  /** Forgets what was learned from one chat. */
  async forgetConversation(request: {
    userId: string;
    organizationId: string;
    conversationId: string;
  }): Promise<{ memories: number; traces: number }> {
    const memories = await this.userMemory.forgetConversation(
      request.userId,
      request.conversationId,
    );
    return { memories, traces: 0 };
  }
}
