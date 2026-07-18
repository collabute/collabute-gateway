import type { GraphDbService } from '../graph-db.service';
import { AgentMemoryService } from './agent-memory.service';

const memory = {
  id: 'memory_1',
  userId: 'user_1',
  organizationId: 'org_1',
  type: 'fact' as const,
  content: 'Sadi owns the mobile app.',
  source: 'conversation' as const,
  confidence: 0.9,
  createdAt: '2026-07-09T12:00:00.000Z',
  lastReferencedAt: '2026-07-09T12:00:00.000Z',
};

describe('AgentMemoryService', () => {
  it('stores extracted memories under the request tenant', async () => {
    const graphDb = {
      isAvailable: jest.fn(() => true),
      runWriteQuery: jest.fn().mockResolvedValue({
        records: [{ get: jest.fn(() => ({ toNumber: () => 1 })) }],
      }),
    } as unknown as GraphDbService;
    const service = new AgentMemoryService(graphDb);

    await expect(
      service.store({
        userId: 'user_1',
        organizationId: 'org_1',
        conversationId: 'conversation_1',
        memories: [memory],
      }),
    ).resolves.toBe(1);

    expect(graphDb.runWriteQuery).toHaveBeenCalledWith(
      expect.stringContaining('MERGE (memory:AgentMemory {id: item.id})'),
      expect.objectContaining({
        userId: 'user_1',
        orgId: 'org_1',
        conversationId: 'conversation_1',
      }),
    );
  });

  it('returns active memories for the requesting user and organization', async () => {
    const graphDb = {
      isAvailable: jest.fn(() => true),
      runQuery: jest.fn().mockResolvedValue({
        records: [{ get: jest.fn(() => ({ properties: memory })) }],
      }),
      runWriteQuery: jest.fn(),
    } as unknown as GraphDbService;
    const service = new AgentMemoryService(graphDb);

    await expect(service.getForUser('user_1', 'org_1')).resolves.toEqual([memory]);
    expect(graphDb.runQuery).toHaveBeenCalledWith(
      expect.stringContaining(
        'MATCH (memory:AgentMemory {userId: $userId, organizationId: $orgId})',
      ),
      expect.objectContaining({ userId: 'user_1', orgId: 'org_1' }),
    );
    expect(graphDb.runQuery).toHaveBeenCalledWith(
      expect.not.stringContaining('SET memory.lastReferencedAt'),
      expect.any(Object),
    );
    expect(graphDb.runWriteQuery).not.toHaveBeenCalled();
  });
});
