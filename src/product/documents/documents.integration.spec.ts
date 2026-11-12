import { readFileSync } from 'node:fs';
import { join } from 'node:path';
jest.mock('@/intelligence/context-graph/services/embedding.service', () => ({
  EmbeddingService: class {},
}));
import { BadRequestException, ServiceUnavailableException } from '@nestjs/common';
import type { FileStorageService } from '@/core/storage/file-storage.service';
import { DocumentsService } from './documents.service';
import { documentType, parseDocument } from './documents.parser';

// Fakes implement only what DocumentsService calls; Pick keeps them in sync with the real signatures.
type DocumentStorage = Pick<
  FileStorageService,
  'isDocumentStorageEnabled' | 'uploadDocument' | 'downloadFile' | 'deleteFile'
>;
const memoryStorage = (originals: Map<string, Buffer>): DocumentStorage => ({
  isDocumentStorageEnabled: () => true,
  uploadDocument: async (_org, id, file) => {
    originals.set(id, file.buffer);
    return {
      storageUrl: id,
      key: id,
      bucket: 'test',
      mimeType: file.mimetype,
      size: file.buffer.length,
    };
  },
  downloadFile: async (id) => {
    const bytes = originals.get(id);
    if (!bytes) throw new Error(`Missing original ${id}`);
    return bytes;
  },
  deleteFile: async (id) => {
    originals.delete(id);
  },
});

describe('Documents chat augmentation when the database fails', () => {
  const owner = { userId: 'owner', organizationId: 'org', role: 'member' };
  // Every query builder call chains, and awaiting it rejects like a dropped connection.
  const failing = (): unknown =>
    new Proxy(() => undefined, {
      get: (_target, prop) =>
        prop === 'then'
          ? (_resolve: unknown, reject: (error: Error) => void) =>
              reject(new Error('Connection refused'))
          : failing(),
      apply: () => failing(),
    });
  const service = new DocumentsService(
    { db: failing() } as never,
    memoryStorage(new Map()) as FileStorageService,
  );
  it('sends the chat without documents when none were explicitly selected', async () => {
    const body = { message: 'pricing', conversationId: 'one' };
    expect(await service.augment(owner, body)).toEqual(body);
  });
  it('fails clearly when the caller selected documents that cannot be retrieved', async () => {
    await expect(
      service.augment(owner, {
        message: 'pricing',
        documentContext: { selectedIds: ['doc_1'], excludedIds: [], automatic: false },
      }),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
  });
  it('still rejects invalid document sources as a client error', async () => {
    await expect(
      service.augment(owner, { message: 'pricing', documentContext: { selectedIds: 'doc_1' } }),
    ).rejects.toBeInstanceOf(BadRequestException);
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
