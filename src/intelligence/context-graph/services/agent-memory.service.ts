import { Injectable, Logger } from '@nestjs/common';
import { GraphDbService, graphInt, type GraphRecord } from '../graph-db.service';
import type { AgentMemory, AgentMemoryStoreRequest } from '../interfaces/agent-memory.interface';

@Injectable()
export class AgentMemoryService {
  private readonly logger = new Logger(AgentMemoryService.name);

  constructor(private readonly graphDb: GraphDbService) {}

  async store(request: AgentMemoryStoreRequest): Promise<number> {
    if (!this.graphDb.isAvailable() || request.memories.length === 0) return 0;

    const memories = request.memories.map((memory) => ({
      id: memory.id,
      type: memory.type,
      content: memory.content.trim(),
      source: memory.source,
      confidence: memory.confidence,
      expiresAt: memory.expiresAt ?? null,
      createdAt: memory.createdAt,
      lastReferencedAt: memory.lastReferencedAt,
    }));

    const result = await this.graphDb.runWriteQuery(
      `
      UNWIND $memories AS item
      MERGE (memory:AgentMemory {id: item.id})
      SET memory.userId = $userId,
          memory.organizationId = $orgId,
          memory.type = item.type,
          memory.content = item.content,
          memory.source = item.source,
          memory.confidence = item.confidence,
          memory.conversationId = $conversationId,
          memory.createdAt = datetime(item.createdAt),
          memory.lastReferencedAt = datetime(item.lastReferencedAt),
          memory.expiresAt = CASE
            WHEN item.expiresAt IS NULL THEN NULL
            ELSE datetime(item.expiresAt)
          END
      RETURN count(memory) AS stored
      `,
      {
        userId: request.userId,
        orgId: request.organizationId,
        conversationId: request.conversationId ?? null,
        memories,
      },
    );

    const stored = result.records[0]?.get('stored');
    const count = typeof stored?.toNumber === 'function' ? stored.toNumber() : Number(stored ?? 0);
    this.logger.debug(`Stored ${count} agent memories for user ${request.userId}`);
    return count;
  }

  async getForUser(userId: string, organizationId: string, limit = 50): Promise<AgentMemory[]> {
    if (!this.graphDb.isAvailable()) return [];

    const result = await this.graphDb.runQuery(
      `
      MATCH (memory:AgentMemory {userId: $userId, organizationId: $orgId})
      WHERE memory.expiresAt IS NULL OR memory.expiresAt > datetime()
      WITH memory
      ORDER BY memory.confidence DESC, memory.lastReferencedAt DESC
      LIMIT $limit
      RETURN memory
      `,
      { userId, orgId: organizationId, limit: graphInt(limit) },
    );

    return result.records.map((record) => this.toAgentMemory(record));
  }

  private toAgentMemory(record: GraphRecord): AgentMemory {
    const memory = record.get('memory').properties as Record<string, unknown>;
    return {
      id: String(memory.id),
      userId: String(memory.userId),
      organizationId: String(memory.organizationId),
      type: memory.type as AgentMemory['type'],
      content: String(memory.content),
      source: memory.source as AgentMemory['source'],
      confidence: Number(memory.confidence),
      ...(memory.expiresAt ? { expiresAt: String(memory.expiresAt) } : {}),
      createdAt: String(memory.createdAt),
      lastReferencedAt: String(memory.lastReferencedAt),
    };
  }
}
