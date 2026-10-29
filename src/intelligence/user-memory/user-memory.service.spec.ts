import type { AgentMemory } from '@/intelligence/context-graph/interfaces/agent-memory.interface';
import { FakeUserMemoryStore } from '../../../test/mocks/user-memory-store.fake';
import {
  INJECTED_MEMORY_LIMIT,
  MEMORY_BODY_MAX_BYTES,
  USER_MEMORY_CAP,
  UserMemoryNameConflictError,
  UserMemoryService,
  UserMemoryTooLargeError,
  userMemoryWriteSchema,
} from './user-memory.service';
import { memoryFingerprint } from './user-memory.text';

const NOW_ISO = '2026-10-29T12:00:00.000Z';

function extracted(content: string, overrides: Partial<AgentMemory> = {}): AgentMemory {
  return {
    id: `extracted_${content.length}`,
    userId: 'user_1',
    organizationId: 'org_1',
    type: 'fact',
    content,
    source: 'conversation',
    confidence: 0.7,
    createdAt: NOW_ISO,
    lastReferencedAt: NOW_ISO,
    ...overrides,
  };
}

function setup() {
  const store = new FakeUserMemoryStore(['user_1', 'user_2']);
  const service = new UserMemoryService(store);
  return { store, service };
}

describe('UserMemoryService.storeAgentMemories', () => {
  it('stores new memories with a derived name, title and description', async () => {
    const { store, service } = setup();

    const stored = await service.storeAgentMemories({
      userId: 'user_1',
      organizationId: 'org_1',
      conversationId: 'chat_1',
      memories: [extracted('Works at Acme as a staff engineer. Leads the platform team.')],
    });

    expect(stored).toBe(1);
    expect(store.lockedUsers).toEqual(['user_1']);
    expect(store.forUser('user_1')).toEqual([
      expect.objectContaining({
        name: 'works-at-acme-as-a-staff-engineer-leads',
        title: 'Works at Acme as a staff engineer',
        description: 'Works at Acme as a staff engineer. Leads the platform team.',
        body: 'Works at Acme as a staff engineer. Leads the platform team.',
        type: 'fact',
        source: 'conversation',
        organizationId: 'org_1',
        conversationId: 'chat_1',
        contentFingerprint: memoryFingerprint(
          'works at acme as a staff engineer leads the platform team',
        ),
      }),
    ]);
  });

  it('updates the existing memory instead of adding a near-identical copy', async () => {
    const { store, service } = setup();
    await service.storeAgentMemories({
      userId: 'user_1',
      organizationId: 'org_1',
      conversationId: 'chat_1',
      memories: [extracted('Prefers dark mode.', { confidence: 0.6, type: 'fact' })],
    });

    await service.storeAgentMemories({
      userId: 'user_1',
      organizationId: 'org_1',
      conversationId: 'chat_2',
      memories: [
        extracted('  prefers DARK mode ', { confidence: 0.9, type: 'preference' }),
        extracted('Prefers dark mode!!', { confidence: 0.5 }),
      ],
    });

    const rows = store.forUser('user_1');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      name: 'prefers-dark-mode',
      body: 'Prefers dark mode.',
      confidence: 0.9,
      conversationId: 'chat_2',
    });
  });

  it('keeps what the user said explicitly when an extraction repeats it', async () => {
    const { store, service } = setup();
    await service.write('user_1', 'org_1', {
      name: 'tea-not-coffee',
      title: 'Tea, not coffee',
      description: 'Drinks tea, never coffee',
      type: 'preference',
      body: 'Drinks tea, never coffee.',
    });

    await service.storeAgentMemories({
      userId: 'user_1',
      organizationId: 'org_1',
      conversationId: 'chat_9',
      memories: [extracted('drinks tea never coffee', { type: 'context', confidence: 0.4 })],
    });

    expect(store.forUser('user_1')).toEqual([
      expect.objectContaining({
        name: 'tea-not-coffee',
        type: 'preference',
        source: 'user_explicit',
        confidence: 1,
        conversationId: null,
      }),
    ]);
  });

  it('gives different memories with the same leading words distinct names', async () => {
    const { store, service } = setup();
    await service.storeAgentMemories({
      userId: 'user_1',
      organizationId: 'org_1',
      memories: [
        extracted('Works at Acme as a staff engineer in Berlin'),
        extracted('Works at Acme as a staff engineer in Lisbon'),
      ],
    });

    expect(store.forUser('user_1').map((row) => row.name)).toEqual([
      'works-at-acme-as-a-staff-engineer-in',
      'works-at-acme-as-a-staff-engineer-in-2',
    ]);
  });

  it(`keeps at most ${USER_MEMORY_CAP} memories per user, evicting the least recently used`, async () => {
    const { store, service } = setup();
    const base = new Date('2026-01-01T00:00:00Z').getTime();
    for (let i = 0; i < USER_MEMORY_CAP; i += 1) {
      await store.insert({
        userId: 'user_1',
        name: `memory-${i}`,
        title: `Memory ${i}`,
        description: `Memory ${i}`,
        type: 'fact',
        body: `Memory number ${i}`,
        source: 'conversation',
        contentFingerprint: memoryFingerprint(`Memory number ${i}`),
        lastReferencedAt: new Date(base + i * 60_000),
      });
    }
    await store.insert({
      userId: 'user_2',
      name: 'other-user',
      title: 'Other',
      description: 'Other',
      type: 'fact',
      body: 'Other user memory',
      source: 'conversation',
      contentFingerprint: memoryFingerprint('Other user memory'),
      lastReferencedAt: new Date(base - 1),
    });

    await service.storeAgentMemories({
      userId: 'user_1',
      organizationId: 'org_1',
      memories: [extracted('A brand new memory')],
    });

    const names = store.forUser('user_1').map((row) => row.name);
    expect(names).toHaveLength(USER_MEMORY_CAP);
    expect(names).toContain('a-brand-new-memory');
    expect(names).not.toContain('memory-0');
    expect(names).toContain('memory-1');
    expect(store.forUser('user_2')).toHaveLength(1);
  });

  it('drops expired memories when storing', async () => {
    const { store, service } = setup();
    await service.storeAgentMemories({
      userId: 'user_1',
      organizationId: 'org_1',
      memories: [extracted('Out of office this week', { expiresAt: '2020-01-01T00:00:00.000Z' })],
    });
    await service.storeAgentMemories({
      userId: 'user_1',
      organizationId: 'org_1',
      memories: [extracted('Lives in Lisbon')],
    });

    expect(store.forUser('user_1').map((row) => row.name)).toEqual(['lives-in-lisbon']);
  });
});

describe('UserMemoryService.getForInjection', () => {
  async function seeded() {
    const { store, service } = setup();
    await service.storeAgentMemories({
      userId: 'user_1',
      organizationId: 'org_1',
      memories: [
        extracted('Prefers short answers', { type: 'preference', confidence: 1 }),
        extracted('The launch budget is 40k euros', { type: 'context', confidence: 0.4 }),
        extracted('Decided to ship the mobile app first', { type: 'decision' }),
      ],
    });
    await service.storeAgentMemories({
      userId: 'user_2',
      organizationId: 'org_1',
      memories: [extracted('User two budget secret', { userId: 'user_2' })],
    });
    return { store, service };
  }

  it('ranks a full-text match against the query first', async () => {
    const { service } = await seeded();

    const { memories } = await service.getForInjection({
      userId: 'user_1',
      organizationId: 'org_1',
      query: 'How big is our launch budget?',
    });

    expect(memories.map((memory) => memory.content)).toEqual([
      'The launch budget is 40k euros',
      'Prefers short answers',
      'Decided to ship the mobile app first',
    ]);
  });

  it('returns the legacy AgentMemory shape and only the requesting user’s memories', async () => {
    const { service } = await seeded();

    const { memories } = await service.getForInjection({
      userId: 'user_1',
      organizationId: 'org_1',
    });

    expect(memories).toHaveLength(3);
    expect(memories.every((memory) => memory.userId === 'user_1')).toBe(true);
    expect(memories[0]).toEqual({
      id: expect.any(String),
      userId: 'user_1',
      organizationId: 'org_1',
      type: 'preference',
      content: 'Prefers short answers',
      source: 'conversation',
      confidence: 1,
      createdAt: expect.any(String),
      lastReferencedAt: expect.any(String),
    });
  });

  it('marks returned memories as used, returning when each was used before', async () => {
    const { store, service } = await seeded();
    const stale = new Date('2026-01-01T00:00:00Z');
    store.rows.forEach((row) => (row.lastReferencedAt = stale));

    const { memories } = await service.getForInjection({
      userId: 'user_1',
      organizationId: 'org_1',
    });

    expect(memories.map((memory) => memory.lastReferencedAt)).toEqual(
      memories.map(() => stale.toISOString()),
    );
    expect(store.forUser('user_1').every((row) => row.lastReferencedAt > stale)).toBe(true);
    expect(store.forUser('user_2')[0].lastReferencedAt).toEqual(stale);
  });

  it('does not mark memories as used for background reads', async () => {
    const { store, service } = await seeded();
    const stale = new Date('2026-01-01T00:00:00Z');
    store.rows.forEach((row) => (row.lastReferencedAt = stale));

    const { memories } = await service.getForInjection({
      userId: 'user_1',
      organizationId: 'org_1',
      purpose: 'background',
    });

    expect(memories).toHaveLength(3);
    expect(store.rows.every((row) => row.lastReferencedAt.getTime() === stale.getTime())).toBe(
      true,
    );
  });

  it(`returns at most ${INJECTED_MEMORY_LIMIT} memories but indexes every one`, async () => {
    const { service } = setup();
    for (let i = 0; i < 30; i += 1) {
      await service.storeAgentMemories({
        userId: 'user_1',
        organizationId: 'org_1',
        memories: [extracted(`Fact number ${i} about the user`)],
      });
    }

    const { memories, index } = await service.getForInjection({
      userId: 'user_1',
      organizationId: 'org_1',
    });

    expect(memories).toHaveLength(INJECTED_MEMORY_LIMIT);
    expect(index).toMatchObject({ total: 30, truncated: false });
    expect(index.entries).toHaveLength(30);
    expect(index.text).toContain(
      '- fact-number-0-about-the-user (fact): Fact number 0 about the user',
    );
  });

  it('maps types added later to context for old callers and cuts long bodies', async () => {
    const { store, service } = setup();
    await store.insert({
      userId: 'user_1',
      name: 'future-kind',
      title: 'Future kind',
      description: 'A memory type this contract does not know',
      type: 'relationship',
      body: 'y'.repeat(5_000),
      source: 'agent',
      contentFingerprint: 'fp',
    });

    const { memories } = await service.getForInjection({
      userId: 'user_1',
      organizationId: 'org_1',
    });

    expect(memories[0]).toMatchObject({ type: 'context', source: 'conversation' });
    expect(memories[0].content.length).toBe(2_000);
  });
});

describe('UserMemoryService.forgetConversation', () => {
  it('deletes the memories from that chat for that user only', async () => {
    const { store, service } = setup();
    await service.storeAgentMemories({
      userId: 'user_1',
      organizationId: 'org_1',
      conversationId: 'chat_1',
      memories: [extracted('From chat one'), extracted('Also from chat one')],
    });
    await service.storeAgentMemories({
      userId: 'user_1',
      organizationId: 'org_1',
      conversationId: 'chat_2',
      memories: [extracted('From chat two')],
    });
    await service.storeAgentMemories({
      userId: 'user_2',
      organizationId: 'org_1',
      conversationId: 'chat_1',
      memories: [extracted('Other user, same chat id', { userId: 'user_2' })],
    });

    await expect(service.forgetConversation('user_1', 'chat_1')).resolves.toBe(2);

    expect(store.forUser('user_1').map((row) => row.body)).toEqual(['From chat two']);
    expect(store.forUser('user_2')).toHaveLength(1);
  });
});

describe('UserMemoryService explicit memories', () => {
  const input = {
    title: 'Prefers morning meetings',
    description: 'Schedule meetings\nbefore noon',
    type: 'preference' as const,
    body: 'Prefers meetings before noon.',
  };

  it('creates a memory named from its title and reads it back', async () => {
    const { service } = setup();

    const { entry, created } = await service.write('user_1', 'org_1', input);

    expect(created).toBe(true);
    expect(entry).toMatchObject({
      name: 'prefers-morning-meetings',
      description: 'Schedule meetings before noon',
      source: 'user_explicit',
      confidence: 1,
    });
    await expect(
      service.read('user_1', 'org_1', 'prefers-morning-meetings'),
    ).resolves.toMatchObject({
      body: 'Prefers meetings before noon.',
    });
    await expect(service.read('user_2', 'org_1', 'prefers-morning-meetings')).resolves.toBeNull();
  });

  it('rewrites a memory by name, and renames a duplicate to the requested name', async () => {
    const { store, service } = setup();
    await service.write('user_1', 'org_1', { ...input, name: 'meetings' });

    const rewritten = await service.write('user_1', 'org_1', {
      ...input,
      name: 'meetings',
      body: 'Prefers meetings before 11am.',
    });
    expect(rewritten.created).toBe(false);
    expect(store.forUser('user_1')).toHaveLength(1);

    const renamed = await service.write('user_1', 'org_1', {
      ...input,
      name: 'morning-meetings',
      body: 'prefers meetings before 11am',
    });
    expect(renamed).toMatchObject({ created: false, entry: { name: 'morning-meetings' } });
    expect(store.forUser('user_1').map((row) => row.name)).toEqual(['morning-meetings']);
  });

  it('deletes by name for the owner only', async () => {
    const { store, service } = setup();
    await service.write('user_1', 'org_1', { ...input, name: 'meetings' });

    await expect(service.delete('user_2', 'org_1', 'meetings')).resolves.toBe(false);
    await expect(service.delete('user_1', 'org_1', 'meetings')).resolves.toBe(true);
    expect(store.rows).toHaveLength(0);
  });

  it('caps bodies at 16 KB', async () => {
    const { service } = setup();
    const body = 'x'.repeat(MEMORY_BODY_MAX_BYTES + 1);

    expect(userMemoryWriteSchema.safeParse({ ...input, body }).success).toBe(false);
    expect(
      userMemoryWriteSchema.safeParse({ ...input, body: 'x'.repeat(MEMORY_BODY_MAX_BYTES) })
        .success,
    ).toBe(true);
    await expect(service.write('user_1', 'org_1', { ...input, body })).rejects.toBeInstanceOf(
      UserMemoryTooLargeError,
    );
  });

  it('lists the index for one user', async () => {
    const { service } = setup();
    await service.write('user_1', 'org_1', input);
    await service.write('user_2', 'org_1', { ...input, title: 'Someone else' });

    const index = await service.getIndex('user_1', 'org_1');

    expect(index.entries).toEqual([
      {
        name: 'prefers-morning-meetings',
        description: 'Schedule meetings before noon',
        type: 'preference',
      },
    ]);
  });

  it('unties a rewritten memory from the chat it was learned in', async () => {
    const { store, service } = setup();
    await service.storeAgentMemories({
      userId: 'user_1',
      organizationId: 'org_1',
      conversationId: 'chat_1',
      memories: [extracted('Prefers meetings before noon')],
    });
    const [learned] = store.forUser('user_1');
    expect(learned.conversationId).toBe('chat_1');

    await service.write('user_1', 'org_1', { ...input, name: learned.name, body: 'Mornings.' });

    expect(store.forUser('user_1')[0]).toMatchObject({
      conversationId: null,
      source: 'user_explicit',
    });
    await expect(service.forgetConversation('user_1', 'chat_1')).resolves.toBe(0);
    expect(store.forUser('user_1')).toHaveLength(1);
  });
});

describe('UserMemoryService organization scoping', () => {
  const input = {
    title: 'Prefers morning meetings',
    description: 'Schedule meetings before noon',
    type: 'preference' as const,
    body: 'Prefers meetings before noon.',
  };

  async function seeded() {
    const { store, service } = setup();
    await service.write('user_1', 'org_a', { ...input, name: 'org-a-note', body: 'Org A note' });
    await service.write('user_1', 'org_b', { ...input, name: 'org-b-note', body: 'Org B note' });
    await store.insert({
      userId: 'user_1',
      organizationId: null,
      name: 'personal-note',
      title: 'Personal note',
      description: 'Not tied to an org',
      type: 'fact',
      body: 'Personal note',
      source: 'conversation',
      contentFingerprint: memoryFingerprint('Personal note'),
    });
    return { store, service };
  }

  it('injects only memories of the request org or of no org', async () => {
    const { service } = await seeded();

    const { memories, index } = await service.getForInjection({
      userId: 'user_1',
      organizationId: 'org_a',
    });

    expect(memories.map((memory) => memory.content).sort()).toEqual([
      'Org A note',
      'Personal note',
    ]);
    expect(index.entries.map((entry) => entry.name).sort()).toEqual([
      'org-a-note',
      'personal-note',
    ]);
  });

  it('lists, reads and deletes only within the org', async () => {
    const { store, service } = await seeded();

    const index = await service.getIndex('user_1', 'org_a');
    expect(index.entries.map((entry) => entry.name).sort()).toEqual([
      'org-a-note',
      'personal-note',
    ]);
    await expect(service.read('user_1', 'org_a', 'org-b-note')).resolves.toBeNull();
    await expect(service.delete('user_1', 'org_a', 'org-b-note')).resolves.toBe(false);
    expect(store.forUser('user_1')).toHaveLength(3);
    // An unknown org sees everything.
    await expect(service.getIndex('user_1', null)).resolves.toMatchObject({ total: 3 });
  });

  it('does not rewrite or merge into another org’s memory', async () => {
    const { store, service } = await seeded();

    await expect(
      service.write('user_1', 'org_a', { ...input, name: 'org-b-note', body: 'Hijack' }),
    ).rejects.toBeInstanceOf(UserMemoryNameConflictError);

    const { created, entry } = await service.write('user_1', 'org_a', {
      ...input,
      body: 'Org B note',
    });
    expect(created).toBe(true);
    expect(entry.name).not.toBe('org-b-note');
    expect(store.rows.find((row) => row.name === 'org-b-note')).toMatchObject({
      organizationId: 'org_b',
      body: 'Org B note',
    });
  });

  it('does not merge extracted memories across orgs', async () => {
    const { store, service } = await seeded();

    await service.storeAgentMemories({
      userId: 'user_1',
      organizationId: 'org_a',
      memories: [extracted('Org B note')],
    });

    expect(store.rows.filter((row) => row.body === 'Org B note')).toEqual([
      expect.objectContaining({ organizationId: 'org_b' }),
      expect.objectContaining({ organizationId: 'org_a' }),
    ]);
  });
});
