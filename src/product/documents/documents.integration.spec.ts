import { readFileSync } from 'node:fs';
import { join } from 'node:path';
jest.mock('@/intelligence/context-graph/services/embedding.service', () => ({
  EmbeddingService: class {},
}));
import neo4j from 'neo4j-driver';
import { DocumentsService } from './documents.service';
import { documentType, parseDocument } from './documents.parser';

// Explicitly local: these tests never connect to Railway/AWS or upload real user files.
const url = process.env.DOCUMENTS_TEST_GRAPH_URL;
const integration =
  url && /^bolt:\/\/(localhost|127\.0\.0\.1):\d+$/.test(url) ? describe : describe.skip;
integration('Documents access and retrieval (local Memgraph)', () => {
  const driver = neo4j.driver(url ?? 'bolt://127.0.0.1:17687');
  const originals = new Map<string, Buffer>();
  const graph = {
    isAvailable: () => true,
    runQuery: async (query: string, params: Record<string, unknown>) => {
      const session = driver.session();
      try {
        return await session.run(query, params);
      } finally {
        await session.close();
      }
    },
    runWriteQuery: async (query: string, params: Record<string, unknown>) => {
      const session = driver.session();
      try {
        return await session.executeWrite((tx) => tx.run(query, params));
      } finally {
        await session.close();
      }
    },
  };
  const storage = {
    isDocumentStorageEnabled: () => true,
    uploadDocument: async (_org: string, id: string, file: { buffer: Buffer }) => {
      originals.set(id, file.buffer);
      return { storageUrl: id };
    },
    downloadFile: async (id: string) => originals.get(id),
    deleteFile: async (id: string) => {
      originals.delete(id);
    },
  };
  const service = new DocumentsService(graph as any, storage as any);
  const owner = {
    userId: 'owner',
    organizationId: 'documents-test-' + crypto.randomUUID(),
    role: 'member',
    name: 'Owner',
  };
  const member = { userId: 'member', organizationId: owner.organizationId, role: 'member' };
  const admin = { ...member, userId: 'admin', role: 'admin' };
  const outsider = { ...owner, organizationId: 'other-test-org' };
  let id: string;
  beforeAll(async () => {
    await graph.runQuery('CREATE CONSTRAINT ON (d:HubDocument) ASSERT d.id IS UNIQUE', {});
  });
  afterAll(async () => {
    await graph.runWriteQuery(
      'MATCH (d:HubDocument {organizationId: $organizationId}) OPTIONAL MATCH (d)-[:HAS_DOCUMENT_SECTION]->(s) DETACH DELETE s, d',
      { organizationId: owner.organizationId },
    );
    await graph.runWriteQuery(
      'MATCH (c:DocumentChatContext) WHERE c.id STARTS WITH $prefix DETACH DELETE c',
      { prefix: owner.organizationId + ':' },
    );
    await driver.close();
  });
  it('uploads privately, extracts readable sections, and reuses duplicate originals', async () => {
    const first = await service.upload(
      owner,
      'pricing.txt',
      Buffer.from('Pricing is nineteen dollars. The team plan includes shared documents.'),
      'chat',
    );
    id = first.id;
    expect(first.status).toBe('ready');
    expect(first.access).toBe('private');
    expect(first.availableToAi).toBe(true);
    expect((await service.get(owner, id)).sections[0].content).toContain('nineteen');
    const duplicate = await service.upload(
      owner,
      'copy.txt',
      Buffer.from('Pricing is nineteen dollars. The team plan includes shared documents.'),
      'chat',
    );
    expect(duplicate.id).toBe(id);
    expect(originals.size).toBe(1);
  });
  it('denies private list, preview, download and mutations to peers, admins and other organizations', async () => {
    for (const actor of [member, admin, outsider]) {
      expect(await service.list(actor)).toEqual([]);
      await expect(service.get(actor, id)).rejects.toThrow();
      await expect(service.download(actor, id)).rejects.toThrow();
      await expect(service.update(actor, id, { availableToAi: false })).rejects.toThrow();
      await expect(service.delete(actor, id)).rejects.toThrow();
      const answer = await service.augment(actor, { message: 'pricing' });
      expect(answer.parts).toBeUndefined();
    }
  });
  it('automatically retrieves matching documents in a new chat and supplies exact citation locations', async () => {
    const result = await service.augment(owner, { message: 'pricing', conversationId: 'one' });
    expect(result.parts.at(-1).text).toContain(`https://documents.collabute.com/${id}?section=0`);
    expect(result.parts.at(-1).text).toContain('nineteen');
    expect(result.message).toBeUndefined();
    expect(result.parts.at(-1).text).toMatch(/^\[pasted_text label="Saved document excerpts"\]/);
  });
  it('distinguishes AI availability from explicit selection, and persists per-chat exclusions', async () => {
    await service.update(owner, id, { availableToAi: false });
    expect((await service.augment(owner, { message: 'pricing' })).parts).toBeUndefined();
    expect(
      (
        await service.augment(owner, {
          message: 'pricing',
          documentContext: { selectedIds: [id], excludedIds: [], automatic: false },
        })
      ).parts,
    ).toHaveLength(2);
    await service.update(owner, id, { availableToAi: true });
    await service.augment(owner, {
      message: 'pricing',
      conversationId: 'excluded',
      documentContext: { selectedIds: [], excludedIds: [id], automatic: true },
    });
    expect(
      (await service.augment(owner, { message: 'pricing', conversationId: 'excluded' })).parts,
    ).toBeUndefined();
    expect(
      (await service.augment(owner, { message: 'pricing', conversationId: 'different' })).parts,
    ).toHaveLength(2);
  });
  it('shares within the workspace, enforces manager permissions and revokes retrieval after unsharing', async () => {
    await service.update(owner, id, { access: 'workspace' });
    expect((await service.list(member))[0].canManage).toBe(false);
    expect((await service.list(admin))[0].canManage).toBe(true);
    expect((await service.augment(member, { message: 'pricing' })).parts).toHaveLength(2);
    await expect(service.update(member, id, { name: 'changed' })).rejects.toThrow();
    await service.update(admin, id, { name: 'Updated pricing.txt' });
    await service.update(owner, id, { access: 'private' });
    await expect(service.get(member, id)).rejects.toThrow();
    await expect(
      service.augment(member, {
        message: 'pricing',
        documentContext: { selectedIds: [id], excludedIds: [], automatic: true },
      }),
    ).rejects.toThrow();
  });
  it('keeps failed extraction retryable and blocks using it in chat', async () => {
    const failed = await service.upload(owner, 'empty-text.txt', Buffer.from('   '), 'hub');
    expect(failed.status).toBe('failed');
    expect(originals.has(failed.id)).toBe(true);
    await expect(
      service.augment(owner, {
        message: 'read this',
        documentContext: { selectedIds: [failed.id], excludedIds: [], automatic: false },
      }),
    ).rejects.toThrow('not ready');
    expect((await service.retry(owner, failed.id)).status).toBe('failed');
    await service.delete(owner, failed.id);
  });
  it('does not let a long selected file crowd out other selected documents', async () => {
    const long = await service.upload(
      owner,
      'long.txt',
      Buffer.from('pricing '.repeat(12000)),
      'hub',
    );
    const result = await service.augment(owner, {
      message: 'pricing',
      documentContext: { selectedIds: [long.id, id], excludedIds: [], automatic: false },
    });
    expect(result.parts.at(-1).text).toContain(long.id);
    expect(result.parts.at(-1).text).toContain(id);
    await service.delete(owner, long.id);
  });
  it('recovers an expired processing lease after an interrupted upload', async () => {
    const doc = await service.upload(
      owner,
      'interrupted.txt',
      Buffer.from('Recovery document'),
      'hub',
    );
    await graph.runWriteQuery(
      "MATCH (d:HubDocument {id: $id}) SET d.status = 'processing', d.lease = 'interrupted', d.leaseUntil = 0",
      { id: doc.id },
    );
    expect((await service.retry(owner, doc.id)).status).toBe('ready');
    await service.delete(owner, doc.id);
  });
  it('blocks retrieval after a storage deletion failure and allows deletion to be retried', async () => {
    const doc = await service.upload(
      owner,
      'delete-retry.txt',
      Buffer.from('Deletion retry document'),
      'hub',
    );
    const failing = new DocumentsService(
      graph as any,
      {
        ...storage,
        deleteFile: async () => {
          throw new Error('Storage unavailable');
        },
      } as any,
    );
    await expect(failing.delete(owner, doc.id)).rejects.toThrow('Storage unavailable');
    expect((await service.get(owner, doc.id)).status).toBe('deleting');
    expect(originals.has(doc.id)).toBe(true);
    await expect(
      service.augment(owner, {
        message: 'read this',
        documentContext: { selectedIds: [doc.id], excludedIds: [], automatic: false },
      }),
    ).rejects.toThrow('not ready');
    await service.delete(owner, doc.id);
    expect(originals.has(doc.id)).toBe(false);
  });
  it('finds semantic matches without exposing private vector results or excluded documents', async () => {
    await graph.runQuery(
      'CREATE VECTOR INDEX hub_document_embedding ON :HubDocumentSection(embedding) WITH CONFIG {"dimension": 1536, "capacity": 1000, "metric": "cos"}',
      {},
    );
    const vector = Array.from({ length: 1536 }, (_, index) => (index === 0 ? 1 : 0));
    const semantic = new DocumentsService(
      graph as any,
      storage as any,
      {
        isAvailable: () => true,
        embed: async () => vector,
        embedBatch: async (texts: string[]) => texts.map(() => vector),
      } as any,
    );
    const doc = await semantic.upload(
      owner,
      'membership.txt',
      Buffer.from('Annual membership fee is two hundred dollars.'),
      'hub',
    );
    expect((await semantic.augment(owner, { message: 'pricing' })).parts.at(-1).text).toContain(
      doc.id,
    );
    expect((await semantic.augment(member, { message: 'pricing' })).parts).toBeUndefined();
    expect(
      (
        await semantic.augment(owner, {
          message: 'pricing',
          documentContext: { selectedIds: [], excludedIds: [doc.id, id], automatic: true },
        })
      ).parts,
    ).toBeUndefined();
    await semantic.delete(owner, doc.id);
    await graph.runQuery('DROP VECTOR INDEX hub_document_embedding', {});
  });
  it('removes the original and graph sections only after acknowledged deletion', async () => {
    await service.delete(owner, id);
    expect(originals.has(id)).toBe(false);
    await expect(service.get(owner, id)).rejects.toThrow();
    expect((await service.augment(owner, { message: 'pricing' })).parts).toBeUndefined();
  });
});

describe('Document parser validation', () => {
  it('extracts PDF pages and warns about unreadable pages', async () => {
    const result = await parseDocument(
      readFileSync(join(__dirname, 'fixtures/pricing.pdf')),
      'application/pdf',
    );
    expect(result.sections[0].content).toContain('nineteen');
    expect(result.sections[0].label).toBe('Page 1');
    expect(result.warning).toContain('Some pages could not be read');
  });
  it('extracts DOCX text without interpreting it as HTML', async () => {
    const bytes = readFileSync(join(__dirname, 'fixtures/pricing.docx'));
    const result = await parseDocument(bytes, documentType('pricing.docx', bytes));
    expect(result.sections[0].content).toContain('Pricing is nineteen dollars.');
  });
  it('rejects binary masquerading as text and invalid PDF signatures', () => {
    expect(() => documentType('file.txt', Buffer.from([1, 0, 2]))).toThrow();
    expect(() => documentType('file.pdf', Buffer.from('not a pdf'))).toThrow();
    expect(() => documentType('file.exe', Buffer.from('not supported'))).toThrow();
  });
  it('rejects empty extraction and invalid encoding instead of marking documents ready', async () => {
    await expect(parseDocument(Buffer.from('  '), 'text/plain')).rejects.toThrow(
      'No readable text',
    );
    await expect(parseDocument(Buffer.from([255, 255]), 'text/plain')).rejects.toThrow('UTF-8');
  });
});
