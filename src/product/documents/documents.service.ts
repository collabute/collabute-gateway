import {
  Injectable,
  BadRequestException,
  NotFoundException,
  ServiceUnavailableException,
  ConflictException,
  HttpException,
  Logger,
  Optional,
} from '@nestjs/common';
import { createHash } from 'node:crypto';
import type { Integer } from 'neo4j-driver';
import { z } from 'zod';
import { GraphDbService, graphInt } from '@/intelligence/context-graph/graph-db.service';
import { EmbeddingService } from '@/intelligence/context-graph/services/embedding.service';
import { FileStorageService } from '@/core/storage/file-storage.service';
import { DOCUMENT_CAPABILITIES, documentType, parseDocument } from './documents.parser';

export interface DocumentActor {
  userId: string;
  organizationId: string;
  name?: string;
  role?: string;
}
/** HubDocument node properties as written by this service. Integers come back as driver Integers. */
interface HubDocumentRecord {
  id: string;
  organizationId: string;
  ownerId: string;
  ownerName: string;
  name: string;
  mediaType: string;
  size: Integer | number;
  access: 'private' | 'workspace';
  availableToAi: boolean;
  status: 'processing' | 'ready' | 'failed' | 'deleting';
  origin: 'chat' | 'hub';
  error?: string;
  warning?: string;
  storageUrl?: string;
  lease?: string | null;
  leaseUntil?: Integer | number;
  createdAt: string;
  updatedAt: string;
}
interface ChatTextPart {
  type: string;
  text?: string;
}
/** Saved-document section sent to the chat service. `attached` = user-selected; `retrieved` = automatic match. */
export interface DocumentExcerpt {
  id: string;
  name: string;
  label: string;
  index: number;
  content: string;
  citationUrl: string;
  origin: 'attached' | 'retrieved';
}
/** Chat request forwarded by the proxy. Only fields read here are typed; the rest passes through. */
export interface ChatRequestBody {
  message?: unknown;
  conversationId?: string;
  documentContext?: unknown;
  parts?: ChatTextPart[];
  documents?: DocumentExcerpt[];
  [key: string]: unknown;
}
export const contextSchema = z.object({
  selectedIds: z.array(z.string().max(100)).max(5),
  excludedIds: z.array(z.string().max(100)).max(500),
  automatic: z.boolean(),
});
export type DocumentContext = z.infer<typeof contextSchema>;
export const updateSchema = z
  .object({
    name: z.string().trim().min(1).max(255).optional(),
    access: z.enum(['private', 'workspace']).optional(),
    availableToAi: z.boolean().optional(),
  })
  .strict();
const ACCESS =
  "d.organizationId = $organizationId AND (d.ownerId = $userId OR d.access = 'workspace')";
const MANAGE =
  "d.organizationId = $organizationId AND (d.ownerId = $userId OR (d.access = 'workspace' AND $admin))";
const SEARCH_UNAVAILABLE = 'Document search is unavailable. Retry or send without documents.';
const defaults = () => ({
  selectedIds: [] as string[],
  excludedIds: [] as string[],
  automatic: true,
});
/** Matches the downstream chat service's combined text budget across parts and documents. */
const CHAT_TEXT_BUDGET = 250000;
const WORD_PATTERN = /[\p{L}\p{N}][\p{L}\p{N}_-]*/gu;
/** Greetings, filler and function words that would make any document look relevant. */
const NON_SEARCH_TERMS = new Set([
  'about', 'after', 'again', 'all', 'also', 'and', 'any', 'are', 'bro', 'boy', 'buddy', 'but',
  'bye', 'can', 'cheers', 'cool', 'could', 'did', 'does', 'doing', 'done', 'dude', 'each', 'evening',
  'for', 'from', 'get', 'give', 'going', 'good', 'got', 'great', 'guys', 'had', 'haha', 'has',
  'have', 'hello', 'help', 'her', 'here', 'hey', 'heya', 'him', 'his', 'hiya', 'hmm', 'how',
  'howdy', 'into', 'its', 'just', 'know', 'let', 'like', 'lol', 'make', 'man', 'mate', 'may',
  'might', 'more', 'morning', 'most', 'much', 'must', 'need', 'nice', 'night', 'nope', 'not',
  'now', 'okay', 'one', 'only', 'other', 'our', 'ours', 'out', 'over', 'please', 'pls', 'said',
  'say', 'see', 'she', 'should', 'show', 'some', 'sup', 'sure', 'tell', 'thank', 'thanks', 'than',
  'that', 'the', 'their', 'them', 'then', 'there', 'these', 'they', 'thing', 'things', 'this',
  'those', 'thx', 'too', 'very', 'want', 'was', 'wassup', 'wasup', 'were', 'what', 'whats',
  'whatsup', 'when', 'where', 'which', 'who', 'why', 'will', 'with', 'would', 'yeah', 'yep', 'yes',
  'yet', 'you', 'your', 'yours',
]);
const toWords = (text: string): string[] => text.toLowerCase().match(WORD_PATTERN) ?? [];
const extractSearchTerms = (query: string): string[] =>
  [
    ...new Set(toWords(query).filter((word) => word.length >= 3 && !NON_SEARCH_TERMS.has(word))),
  ].slice(0, 16);
const countWholeWordMatches = (text: string, terms: readonly string[]): number => {
  const words = new Set(toWords(text));
  return terms.filter((term) => words.has(term)).length;
};
/** Longer questions need proportionally more overlap before a document counts as related. */
const requiredKeywordMatches = (terms: readonly string[]): number =>
  Math.max(1, Math.ceil(terms.length / 3));

@Injectable()
export class DocumentsService {
  private readonly logger = new Logger(DocumentsService.name);
  constructor(
    private readonly graph: GraphDbService,
    private readonly storage: FileStorageService,
    @Optional() private readonly embeddings?: EmbeddingService,
  ) {}
  capabilities() {
    return {
      ...DOCUMENT_CAPABILITIES,
      enabled: this.graph.isAvailable() && this.storage.isDocumentStorageEnabled(),
    };
  }
  private params(actor: DocumentActor) {
    return {
      userId: actor.userId,
      organizationId: actor.organizationId,
      admin: actor.role === 'admin' || actor.role === 'owner',
    };
  }
  private ensureAvailable() {
    if (!this.graph.isAvailable())
      throw new ServiceUnavailableException('Documents are temporarily unavailable. Please retry.');
  }
  private present(d: HubDocumentRecord, actor: DocumentActor) {
    return {
      id: String(d.id),
      name: String(d.name),
      mediaType: String(d.mediaType),
      ownerId: String(d.ownerId),
      ownerName: String(d.ownerName),
      access: d.access,
      availableToAi: Boolean(d.availableToAi),
      status: d.status,
      error: d.error,
      warning: d.warning,
      origin: d.origin,
      createdAt: String(d.createdAt),
      updatedAt: String(d.updatedAt),
      size: Number(d.size),
      canManage:
        d.ownerId === actor.userId ||
        (d.access === 'workspace' && ['owner', 'admin'].includes(actor.role ?? '')),
      canShare: d.ownerId === actor.userId,
    };
  }
  async list(actor: DocumentActor) {
    this.ensureAvailable();
    const result = await this.graph.runQuery(
      `MATCH (d:HubDocument) WHERE ${ACCESS} RETURN d ORDER BY d.createdAt DESC`,
      this.params(actor),
    );
    return result.records.map((record) => this.present(record.get('d').properties, actor));
  }
  private async read(actor: DocumentActor, id: string, manage = false) {
    this.ensureAvailable();
    const result = await this.graph.runQuery(
      `MATCH (d:HubDocument {id: $id}) WHERE ${manage ? MANAGE : ACCESS} RETURN d`,
      { ...this.params(actor), id },
    );
    if (!result.records[0])
      throw new NotFoundException('Document is unavailable or you no longer have access.');
    return result.records[0].get('d').properties as HubDocumentRecord;
  }
  async get(actor: DocumentActor, id: string) {
    const d = await this.read(actor, id);
    const result = await this.graph.runQuery(
      `MATCH (d:HubDocument {id: $id})-[:HAS_DOCUMENT_SECTION]->(s:HubDocumentSection) WHERE ${ACCESS} RETURN s ORDER BY s.index`,
      { ...this.params(actor), id },
    );
    return {
      ...this.present(d, actor),
      sections: result.records.map((record) => {
        const s = record.get('s').properties;
        return { index: Number(s.index), label: s.label, content: s.content };
      }),
    };
  }
  async upload(actor: DocumentActor, name: string, bytes: Buffer, origin: string) {
    this.ensureAvailable();
    if (!this.storage.isDocumentStorageEnabled())
      throw new ServiceUnavailableException('Document storage is not configured.');
    const mediaType = documentType(name, bytes);
    const id =
      'doc_' +
      createHash('sha256')
        .update(`${actor.organizationId}:${actor.userId}:`)
        .update(bytes)
        .digest('hex')
        .slice(0, 32);
    const now = new Date().toISOString();
    const result = await this.graph.runWriteQuery(
      `MERGE (d:HubDocument {id: $id}) ON CREATE SET d.organizationId = $organizationId, d.ownerId = $userId, d.ownerName = $ownerName, d.name = $name, d.mediaType = $mediaType, d.size = $size, d.access = 'private', d.availableToAi = true, d.status = 'processing', d.origin = $origin, d.createdAt = $now, d.updatedAt = $now RETURN d`,
      {
        ...this.params(actor),
        id,
        ownerName: actor.name || 'You',
        name: name.slice(0, 255),
        mediaType,
        size: graphInt(bytes.length),
        origin: origin === 'chat' ? 'chat' : 'hub',
        now,
      },
    );
    const d = result.records[0].get('d').properties;
    // Byte-identical uploads within one user's workspace reuse the original record.
    if (d.status === 'deleting')
      throw new ConflictException('Deletion is in progress. Retry after it finishes.');
    if (d.status === 'ready') return this.present(d, actor);
    // Processing is idempotent and retryable after interrupted requests or restarts.
    await this.process(actor, id, bytes, mediaType, name);
    return this.present(await this.read(actor, id), actor);
  }
  private async process(
    actor: DocumentActor,
    id: string,
    bytes: Buffer,
    mediaType: string,
    name: string,
  ) {
    const lease = crypto.randomUUID();
    const claim = await this.graph.runWriteQuery(
      `MATCH (d:HubDocument {id: $id}) WHERE ${MANAGE} AND d.status <> 'deleting' AND (d.lease IS NULL OR d.leaseUntil < $now) SET d.lease = $lease, d.leaseUntil = $until, d.status = 'processing', d.error = '' RETURN d`,
      { ...this.params(actor), id, lease, now: Date.now(), until: Date.now() + 120000 },
    );
    if (!claim.records.length) return;
    let stage: 'saving' | 'reading' | 'indexing' = 'saving';
    try {
      const stored = await this.storage.uploadDocument(actor.organizationId, id, {
        buffer: bytes,
        originalname: name,
        mimetype: mediaType,
      });
      await this.graph.runWriteQuery(
        `MATCH (d:HubDocument {id: $id, lease: $lease}) SET d.storageUrl = $storageUrl`,
        { id, lease, storageUrl: stored.storageUrl },
      );
      stage = 'reading';
      const parsed = await parseDocument(bytes, mediaType);
      stage = 'indexing';
      const vectors: number[][] = [];
      if (this.embeddings?.isAvailable()) {
        try {
          for (let offset = 0; offset < parsed.sections.length; offset += 20) {
            vectors.push(
              ...(await this.embeddings.embedBatch(
                parsed.sections.slice(offset, offset + 20).map((section) => section.content),
              )),
            );
          }
        } catch {
          this.logger.warn(
            'Document semantic indexing unavailable; keyword search remains available.',
          );
        }
      }
      await this.graph.runWriteQuery(
        `MATCH (d:HubDocument {id: $id, lease: $lease}) WHERE d.status = 'processing' OPTIONAL MATCH (d)-[:HAS_DOCUMENT_SECTION]->(old:HubDocumentSection) WITH d, collect(old) AS oldSections FOREACH (old IN oldSections | DETACH DELETE old) WITH d UNWIND $sections AS section CREATE (s:HubDocumentSection {id: section.id, index: section.index, label: section.label, content: section.content, embedding: section.embedding}) CREATE (d)-[:HAS_DOCUMENT_SECTION]->(s) WITH DISTINCT d SET d.status = 'ready', d.warning = $warning, d.error = '', d.lease = null, d.updatedAt = $now`,
        {
          id,
          lease,
          sections: parsed.sections.map((s) => ({
            ...s,
            index: graphInt(s.index),
            id: `${id}:${s.index}`,
            embedding: vectors[s.index] ?? null,
          })),
          warning: parsed.warning,
          now: new Date().toISOString(),
        },
      );
    } catch (error) {
      this.logger.warn(
        `Document processing failed: ${id}: ${error instanceof Error ? error.message : String(error)}`,
      );
      const detail =
        error instanceof Error && /UTF-8|readable text|too much text/.test(error.message)
          ? error.message
          : stage === 'saving'
            ? 'Could not save this document. Retry the upload.'
            : stage === 'indexing'
              ? 'Could not prepare this document for AI. Retry processing.'
              : 'This document could not be read. Check that it is readable and not password protected, then retry.';
      await this.graph.runWriteQuery(
        `MATCH (d:HubDocument {id: $id, lease: $lease}) WHERE d.status <> 'deleting' SET d.status = 'failed', d.error = $error, d.lease = null, d.updatedAt = $now`,
        { id, lease, error: detail, now: new Date().toISOString() },
      );
    }
  }
  async retry(actor: DocumentActor, id: string) {
    const d = await this.read(actor, id, true);
    if (d.status === 'deleting') throw new BadRequestException('Deletion is in progress.');
    if (!d.storageUrl) throw new BadRequestException('Upload this file again to retry.');
    await this.process(
      actor,
      id,
      await this.storage.downloadFile(d.storageUrl),
      d.mediaType,
      d.name,
    );
    return this.present(await this.read(actor, id), actor);
  }
  async update(actor: DocumentActor, id: string, input: unknown) {
    const parsed = updateSchema.safeParse(input);
    if (!parsed.success) throw new BadRequestException('Invalid document settings.');
    const previous = await this.read(actor, id, true);
    if (parsed.data.access && previous.ownerId !== actor.userId)
      throw new BadRequestException('Only the owner can change sharing.');
    const result = await this.graph.runWriteQuery(
      `MATCH (d:HubDocument {id: $id}) WHERE ${MANAGE} AND d.status <> 'deleting' SET d += $patch, d.updatedAt = $now RETURN d`,
      { ...this.params(actor), id, patch: parsed.data, now: new Date().toISOString() },
    );
    if (!result.records.length) throw new NotFoundException('Document is unavailable.');
    return this.present(result.records[0].get('d').properties, actor);
  }
  async delete(actor: DocumentActor, id: string) {
    const d = await this.read(actor, id, true);
    if (d.lease && Number(d.leaseUntil) > Date.now())
      throw new ConflictException(
        'This document is still processing. Wait for processing to finish before deleting.',
      );
    // Block retrieval first. Keep a retryable tombstone until original storage is removed.
    const marked = await this.graph.runWriteQuery(
      `MATCH (d:HubDocument {id: $id}) WHERE ${MANAGE} AND (d.lease IS NULL OR d.leaseUntil < $now) SET d.status = 'deleting', d.availableToAi = false, d.lease = null RETURN d`,
      { ...this.params(actor), id, now: Date.now() },
    );
    if (!marked.records.length)
      throw new ConflictException('This document is processing or no longer available.');
    if (d.storageUrl) await this.storage.deleteFile(d.storageUrl);
    await this.graph.runWriteQuery(
      `MATCH (d:HubDocument {id: $id}) WHERE ${MANAGE} OPTIONAL MATCH (d)-[:HAS_DOCUMENT_SECTION]->(s:HubDocumentSection) DETACH DELETE s, d`,
      { ...this.params(actor), id },
    );
  }
  async download(actor: DocumentActor, id: string) {
    const d = await this.read(actor, id);
    if (d.status === 'deleting' || !d.storageUrl)
      throw new NotFoundException('Original file is unavailable.');
    return {
      name: d.name,
      mediaType: d.mediaType,
      bytes: await this.storage.downloadFile(d.storageUrl),
    };
  }
  async getContext(actor: DocumentActor, conversationId: string): Promise<DocumentContext> {
    const result = await this.graph.runQuery(`MATCH (c:DocumentChatContext {id: $id}) RETURN c`, {
      id: `${actor.organizationId}:${actor.userId}:${conversationId}`,
    });
    const c = result.records[0]?.get('c').properties;
    return c
      ? { selectedIds: c.selectedIds, excludedIds: c.excludedIds, automatic: c.automatic }
      : defaults();
  }
  async augment(actor: DocumentActor, input: ChatRequestBody): Promise<ChatRequestBody> {
    // Excerpts are resolved server-side only; never forward client-supplied ones.
    const body: ChatRequestBody = { ...input, documents: undefined };
    const parsed = contextSchema.safeParse(body.documentContext);
    if (body.documentContext !== undefined && !parsed.success)
      throw new BadRequestException('Invalid document sources.');
    const explicitlySelected = parsed.success && parsed.data.selectedIds.length > 0;
    if (!this.graph.isAvailable()) {
      if (explicitlySelected) throw new ServiceUnavailableException(SEARCH_UNAVAILABLE);
      return body;
    }
    try {
      return await this.augmentWithDocuments(actor, body, parsed.success ? parsed.data : undefined);
    } catch (error) {
      // Validation errors are the caller's; anything else means the graph failed after boot.
      if (error instanceof HttpException) throw error;
      if (explicitlySelected) throw new ServiceUnavailableException(SEARCH_UNAVAILABLE);
      this.logger.warn(
        `Document retrieval skipped for chat: ${error instanceof Error ? error.message : String(error)}`,
      );
      return body;
    }
  }
  private async augmentWithDocuments(
    actor: DocumentActor,
    body: ChatRequestBody,
    requested: DocumentContext | undefined,
  ): Promise<ChatRequestBody> {
    const context =
      requested ??
      (body.conversationId ? await this.getContext(actor, body.conversationId) : defaults());
    if (body.conversationId && requested)
      await this.graph.runWriteQuery(
        `MERGE (c:DocumentChatContext {id: $id}) SET c.selectedIds = $selectedIds, c.excludedIds = $excludedIds, c.automatic = $automatic`,
        { id: `${actor.organizationId}:${actor.userId}:${body.conversationId}`, ...context },
      );
    const selectedIds = new Set(
      context.selectedIds.filter((id) => !context.excludedIds.includes(id)),
    );
    for (const id of selectedIds) {
      const d = await this.read(actor, id);
      if (d.status !== 'ready')
        throw new BadRequestException(`${d.name} is not ready. Retry or send without this file.`);
    }
    const inputMessage = typeof body.message === 'string' ? body.message : '';
    const query = inputMessage
      .replace(/\[assistant_hint\][\s\S]*?\[\/assistant_hint\]/g, '')
      .trim();
    const tokens = extractSearchTerms(query);
    const searchesAutomatically = context.automatic && tokens.length > 0;
    if (!selectedIds.size && !searchesAutomatically) return body;
    const params = { ...this.params(actor), ...context, tokens };
    const projection = `RETURN d.id AS id, d.name AS name, s.content AS content, s.label AS label, s.index AS index`;
    const results = await this.graph.runQuery(
      `MATCH (d:HubDocument)-[:HAS_DOCUMENT_SECTION]->(s:HubDocumentSection)
       WHERE ${ACCESS} AND d.status = 'ready' AND NOT d.id IN $excludedIds
         AND (d.id IN $selectedIds OR ($automatic AND d.availableToAi))
       WITH d, s, size([token IN $tokens WHERE toLower(s.content) CONTAINS token OR toLower(d.name) CONTAINS token]) AS score
       WHERE d.id IN $selectedIds OR score > 0
       WITH d, s, score ORDER BY score DESC, s.index
       WITH d, collect(s)[..4] AS matches UNWIND matches AS s
       ${projection}
       ORDER BY CASE WHEN d.id IN $selectedIds THEN 0 ELSE 1 END, s.index LIMIT 24`,
      params,
    );
    // Cypher CONTAINS is a substring prefilter ("hey" hits "they"); keep only whole-word matches.
    const minimumMatches = requiredKeywordMatches(tokens);
    let records = results.records.filter(
      (record) =>
        selectedIds.has(record.get('id')) ||
        countWholeWordMatches(`${record.get('name')} ${record.get('content')}`, tokens) >=
          minimumMatches,
    );
    if (searchesAutomatically && this.embeddings?.isAvailable()) {
      try {
        const embedding = await this.embeddings.embed(query.slice(0, 8000));
        const semantic = await this.graph.runQuery(
          `CALL vector_search.search('hub_document_embedding', $limit, $embedding) YIELD node AS s, similarity AS score
           MATCH (d:HubDocument)-[:HAS_DOCUMENT_SECTION]->(s)
           WHERE ${ACCESS} AND d.status = 'ready' AND d.availableToAi AND NOT d.id IN $excludedIds AND score > 0.35
           ${projection} ORDER BY score DESC LIMIT 8`,
          { ...params, embedding, limit: graphInt(100) },
        );
        records = [...records, ...semantic.records];
      } catch {
        this.logger.warn('Document semantic retrieval unavailable; using keyword matches.');
      }
    }
    const unique = new Map<
      string,
      { id: string; name: string; label: string; index: number; content: string }
    >();
    for (const record of records) {
      const key = `${record.get('id')}:${record.get('index')}`;
      if (!unique.has(key))
        unique.set(key, {
          id: record.get('id'),
          name: record.get('name'),
          label: record.get('label'),
          index: Number(record.get('index')),
          content: record.get('content'),
        });
    }
    const sections = [...unique.values()].slice(0, 32);
    const parts: ChatTextPart[] = Array.isArray(body.parts) ? body.parts : [];
    let remainingBudget =
      CHAT_TEXT_BUDGET -
      parts.reduce(
        (total, part) => total + (part.type === 'text' ? (part.text?.length ?? 0) : 0),
        0,
      );
    const documents: DocumentExcerpt[] = [];
    for (const section of sections) {
      if (section.content.length > remainingBudget) break;
      remainingBudget -= section.content.length;
      documents.push({
        ...section,
        citationUrl: `https://documents.collabute.com/${section.id}?section=${section.index}`,
        origin: selectedIds.has(section.id) ? 'attached' : 'retrieved',
      });
    }
    const includedIds = new Set(documents.map((document) => document.id));
    if ([...selectedIds].some((id) => !includedIds.has(id)))
      throw new BadRequestException(
        'Too much attached text to include the selected documents. Remove some attachments and retry.',
      );
    return documents.length ? { ...body, documents } : body;
  }
}
