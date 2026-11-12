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
import {
  and,
  asc,
  desc,
  eq,
  inArray,
  isNull,
  lt,
  ne,
  notInArray,
  or,
  sql,
  type SQL,
} from 'drizzle-orm';
import { z } from 'zod';
import { DrizzleService } from '@/database/drizzle.service';
import {
  documentChatContexts,
  hubDocumentSections,
  hubDocuments,
  type HubDocument,
} from '@/database/schema/context-memory';
import { vectorParam } from '@/intelligence/context-graph/context-sql';
import { EmbeddingService } from '@/intelligence/context-graph/services/embedding.service';
import { FileStorageService } from '@/core/storage/file-storage.service';
import { DOCUMENT_CAPABILITIES, documentType, parseDocument } from './documents.parser';

export interface DocumentActor {
  userId: string;
  organizationId: string;
  name?: string;
  role?: string;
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
    private readonly drizzle: DrizzleService,
    private readonly storage: FileStorageService,
    @Optional() private readonly embeddings?: EmbeddingService,
  ) {}
  capabilities() {
    return {
      ...DOCUMENT_CAPABILITIES,
      enabled: this.storage.isDocumentStorageEnabled(),
    };
  }
  private isAdmin(actor: DocumentActor) {
    return actor.role === 'admin' || actor.role === 'owner';
  }
  /** Documents the actor can read: their own, or shared with the workspace. */
  private canRead(actor: DocumentActor): SQL {
    return and(
      eq(hubDocuments.organizationId, actor.organizationId),
      or(eq(hubDocuments.ownerId, actor.userId), eq(hubDocuments.access, 'workspace')),
    )!;
  }
  /** Documents the actor can change: their own, or workspace documents when admin. */
  private canManage(actor: DocumentActor): SQL {
    return and(
      eq(hubDocuments.organizationId, actor.organizationId),
      this.isAdmin(actor)
        ? or(eq(hubDocuments.ownerId, actor.userId), eq(hubDocuments.access, 'workspace'))
        : eq(hubDocuments.ownerId, actor.userId),
    )!;
  }
  private present(d: HubDocument, actor: DocumentActor) {
    return {
      id: d.id,
      name: d.name,
      mediaType: d.mediaType,
      ownerId: d.ownerId,
      ownerName: d.ownerName,
      access: d.access,
      availableToAi: d.availableToAi,
      status: d.status,
      error: d.error ?? undefined,
      warning: d.warning ?? undefined,
      origin: d.origin,
      createdAt: d.createdAt.toISOString(),
      updatedAt: d.updatedAt.toISOString(),
      size: d.size,
      canManage:
        d.ownerId === actor.userId ||
        (d.access === 'workspace' && ['owner', 'admin'].includes(actor.role ?? '')),
      canShare: d.ownerId === actor.userId,
    };
  }
  async list(actor: DocumentActor) {
    const rows = await this.drizzle.db
      .select()
      .from(hubDocuments)
      .where(this.canRead(actor))
      .orderBy(desc(hubDocuments.createdAt));
    return rows.map((d) => this.present(d, actor));
  }
  private async read(actor: DocumentActor, id: string, manage = false) {
    const [d] = await this.drizzle.db
      .select()
      .from(hubDocuments)
      .where(and(eq(hubDocuments.id, id), manage ? this.canManage(actor) : this.canRead(actor)))
      .limit(1);
    if (!d) throw new NotFoundException('Document is unavailable or you no longer have access.');
    return d;
  }
  async get(actor: DocumentActor, id: string) {
    const d = await this.read(actor, id);
    const sections = await this.drizzle.db
      .select({
        index: hubDocumentSections.index,
        label: hubDocumentSections.label,
        content: hubDocumentSections.content,
      })
      .from(hubDocumentSections)
      .where(eq(hubDocumentSections.documentId, d.id))
      .orderBy(asc(hubDocumentSections.index));
    return { ...this.present(d, actor), sections };
  }
  async upload(actor: DocumentActor, name: string, bytes: Buffer, origin: string) {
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
    const now = new Date();
    await this.drizzle.db
      .insert(hubDocuments)
      .values({
        id,
        organizationId: actor.organizationId,
        ownerId: actor.userId,
        ownerName: actor.name || 'You',
        name: name.slice(0, 255),
        mediaType,
        size: bytes.length,
        access: 'private',
        availableToAi: true,
        status: 'processing',
        origin: origin === 'chat' ? 'chat' : 'hub',
        createdAt: now,
        updatedAt: now,
      })
      .onConflictDoNothing({ target: hubDocuments.id });
    const [d] = await this.drizzle.db.select().from(hubDocuments).where(eq(hubDocuments.id, id));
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
    const leased = and(eq(hubDocuments.id, id), eq(hubDocuments.lease, lease));
    const claim = await this.drizzle.db
      .update(hubDocuments)
      .set({
        lease,
        leaseUntil: Date.now() + 120000,
        status: 'processing',
        error: '',
      })
      .where(
        and(
          eq(hubDocuments.id, id),
          this.canManage(actor),
          ne(hubDocuments.status, 'deleting'),
          or(isNull(hubDocuments.lease), lt(hubDocuments.leaseUntil, Date.now())),
        ),
      )
      .returning({ id: hubDocuments.id });
    if (!claim.length) return;
    let stage: 'saving' | 'reading' | 'indexing' = 'saving';
    try {
      const stored = await this.storage.uploadDocument(actor.organizationId, id, {
        buffer: bytes,
        originalname: name,
        mimetype: mediaType,
      });
      await this.drizzle.db
        .update(hubDocuments)
        .set({ storageUrl: stored.storageUrl })
        .where(leased);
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
      await this.drizzle.db.transaction(async (tx) => {
        const [current] = await tx
          .select({ id: hubDocuments.id })
          .from(hubDocuments)
          .where(and(leased, eq(hubDocuments.status, 'processing')))
          .for('update');
        if (!current) return;
        await tx.delete(hubDocumentSections).where(eq(hubDocumentSections.documentId, id));
        if (parsed.sections.length > 0) {
          await tx.insert(hubDocumentSections).values(
            parsed.sections.map((section) => ({
              id: `${id}:${section.index}`,
              documentId: id,
              index: section.index,
              label: section.label,
              content: section.content,
              embedding: vectors[section.index] ?? null,
            })),
          );
        }
        await tx
          .update(hubDocuments)
          .set({
            status: 'ready',
            warning: parsed.warning ?? null,
            error: '',
            lease: null,
            updatedAt: new Date(),
          })
          .where(eq(hubDocuments.id, id));
      });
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
      await this.drizzle.db
        .update(hubDocuments)
        .set({
          status: 'failed',
          error: detail,
          lease: null,
          updatedAt: new Date(),
        })
        .where(and(leased, ne(hubDocuments.status, 'deleting')));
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
    const [d] = await this.drizzle.db
      .update(hubDocuments)
      .set({ ...parsed.data, updatedAt: new Date() })
      .where(
        and(eq(hubDocuments.id, id), this.canManage(actor), ne(hubDocuments.status, 'deleting')),
      )
      .returning();
    if (!d) throw new NotFoundException('Document is unavailable.');
    return this.present(d, actor);
  }
  async delete(actor: DocumentActor, id: string) {
    const d = await this.read(actor, id, true);
    if (d.lease && Number(d.leaseUntil) > Date.now())
      throw new ConflictException(
        'This document is still processing. Wait for processing to finish before deleting.',
      );
    // Block retrieval first. Keep a retryable tombstone until original storage is removed.
    const marked = await this.drizzle.db
      .update(hubDocuments)
      .set({ status: 'deleting', availableToAi: false, lease: null })
      .where(
        and(
          eq(hubDocuments.id, id),
          this.canManage(actor),
          or(isNull(hubDocuments.lease), lt(hubDocuments.leaseUntil, Date.now())),
        ),
      )
      .returning({ id: hubDocuments.id });
    if (!marked.length)
      throw new ConflictException('This document is processing or no longer available.');
    if (d.storageUrl) await this.storage.deleteFile(d.storageUrl);
    await this.drizzle.db
      .delete(hubDocuments)
      .where(and(eq(hubDocuments.id, id), this.canManage(actor)));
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
    const [c] = await this.drizzle.db
      .select()
      .from(documentChatContexts)
      .where(
        eq(documentChatContexts.id, `${actor.organizationId}:${actor.userId}:${conversationId}`),
      )
      .limit(1);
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
    try {
      return await this.augmentWithDocuments(actor, body, parsed.success ? parsed.data : undefined);
    } catch (error) {
      // Validation errors are the caller's; anything else means the database failed.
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
    if (body.conversationId && requested) {
      const id = `${actor.organizationId}:${actor.userId}:${body.conversationId}`;
      const values = {
        selectedIds: context.selectedIds,
        excludedIds: context.excludedIds,
        automatic: context.automatic,
      };
      await this.drizzle.db
        .insert(documentChatContexts)
        .values({ id, ...values })
        .onConflictDoUpdate({ target: documentChatContexts.id, set: values });
    }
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
    const selected = [...selectedIds];
    const notExcluded =
      context.excludedIds.length > 0 ? notInArray(hubDocuments.id, context.excludedIds) : undefined;
    const isSelected =
      selected.length > 0 ? inArray(hubDocuments.id, selected) : sql<boolean>`false`;
    const projection = {
      id: hubDocuments.id,
      name: hubDocuments.name,
      content: hubDocumentSections.content,
      label: hubDocumentSections.label,
      index: hubDocumentSections.index,
    };
    const tokenHits = tokens.length
      ? sql<number>`(${sql.join(
          tokens.map(
            (token) =>
              sql`(case when strpos(lower(${hubDocumentSections.content}), ${token}) > 0 or strpos(lower(${hubDocuments.name}), ${token}) > 0 then 1 else 0 end)`,
          ),
          sql` + `,
        )})`
      : sql<number>`0`;
    const candidates = this.drizzle.db
      .select({
        ...projection,
        selected: sql<boolean>`${isSelected}`.as('selected'),
        rank: sql<number>`row_number() over (partition by ${hubDocuments.id} order by ${tokenHits} desc, ${hubDocumentSections.index})`.as(
          'rank',
        ),
      })
      .from(hubDocumentSections)
      .innerJoin(hubDocuments, eq(hubDocuments.id, hubDocumentSections.documentId))
      .where(
        and(
          this.canRead(actor),
          eq(hubDocuments.status, 'ready'),
          notExcluded,
          or(isSelected, context.automatic ? eq(hubDocuments.availableToAi, true) : sql`false`),
          or(isSelected, sql`${tokenHits} > 0`),
        ),
      )
      .as('candidates');
    const keyword = await this.drizzle.db
      .select({
        id: candidates.id,
        name: candidates.name,
        content: candidates.content,
        label: candidates.label,
        index: candidates.index,
      })
      .from(candidates)
      .where(sql`${candidates.rank} <= 4`)
      .orderBy(sql`case when ${candidates.selected} then 0 else 1 end`, candidates.index)
      .limit(24);
    // strpos is a substring prefilter ("hey" hits "they"); keep only whole-word matches.
    const minimumMatches = requiredKeywordMatches(tokens);
    let records = keyword.filter(
      (record) =>
        selectedIds.has(record.id) ||
        countWholeWordMatches(`${record.name} ${record.content}`, tokens) >= minimumMatches,
    );
    if (searchesAutomatically && this.embeddings?.isAvailable()) {
      try {
        const embedding = await this.embeddings.embed(query.slice(0, 8000));
        const distance = sql`${hubDocumentSections.embedding} <=> ${vectorParam(embedding)}`;
        const semantic = await this.drizzle.db
          .select(projection)
          .from(hubDocumentSections)
          .innerJoin(hubDocuments, eq(hubDocuments.id, hubDocumentSections.documentId))
          .where(
            and(
              this.canRead(actor),
              eq(hubDocuments.status, 'ready'),
              eq(hubDocuments.availableToAi, true),
              notExcluded,
              sql`${hubDocumentSections.embedding} is not null`,
              sql`1 - (${distance}) > 0.35`,
            ),
          )
          .orderBy(distance)
          .limit(8);
        records = [...records, ...semantic];
      } catch {
        this.logger.warn('Document semantic retrieval unavailable; using keyword matches.');
      }
    }
    const unique = new Map<
      string,
      { id: string; name: string; label: string; index: number; content: string }
    >();
    for (const record of records) {
      const key = `${record.id}:${record.index}`;
      if (!unique.has(key)) unique.set(key, record);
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
