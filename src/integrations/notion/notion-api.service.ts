import { Injectable, Logger } from '@nestjs/common';
import { NotionMarkdownService, type NotionBlock } from './notion-markdown.service';
import { NotionOauthService } from './notion-oauth.service';
import {
  NotionNotConnectedError,
  NotionObjectNotFoundError,
  type NotionDataSourceSchema,
  type NotionPageContent,
  type NotionQueryResult,
  type NotionSearchResult,
  type NotionWriteResult,
} from './notion.types';

const NOTION_API_BASE = 'https://api.notion.com/v1';
const NOTION_VERSION = '2025-09-03';
/** Notion allows ~3 requests/second average per token. */
const MIN_REQUEST_INTERVAL_MS = 350;
const MAX_RETRY_AFTER_MS = 10_000;
const DEFAULT_MAX_BLOCKS = 300;
const CHILD_BLOCK_TYPES_TO_EXPAND = new Set([
  'bulleted_list_item',
  'numbered_list_item',
  'to_do',
  'toggle',
  'callout',
  'quote',
  'table',
]);
const SUPPORTED_WRITE_PROPERTY_TYPES = new Set([
  'title',
  'rich_text',
  'select',
  'status',
  'multi_select',
  'number',
  'checkbox',
  'date',
  'url',
  'email',
  'phone_number',
]);

interface NotionRequestOptions {
  method: 'GET' | 'POST' | 'PATCH';
  path: string;
  body?: Record<string, unknown>;
  query?: Record<string, string>;
}

type NotionObject = Record<string, unknown>;

@Injectable()
export class NotionApiService {
  private readonly logger = new Logger(NotionApiService.name);
  private readonly lastRequestAt = new Map<string, number>();

  constructor(
    private readonly oauth: NotionOauthService,
    private readonly markdown: NotionMarkdownService,
  ) {}

  async search(
    userId: string,
    input: { query: string; limit?: number; objectType?: 'page' | 'data_source' },
  ): Promise<NotionSearchResult> {
    const body: Record<string, unknown> = {
      query: input.query,
      page_size: Math.min(input.limit ?? 10, 25),
    };
    if (input.objectType) {
      body.filter = { property: 'object', value: input.objectType };
    }

    const response = await this.request<{ results?: NotionObject[]; next_cursor?: string | null }>(
      userId,
      { method: 'POST', path: '/search', body },
    );

    return {
      results: (response.results ?? []).map((item) => ({
        id: String(item.id ?? ''),
        objectType: item.object === 'data_source' ? 'data_source' : 'page',
        title: this.extractObjectTitle(item),
        url: typeof item.url === 'string' ? item.url : undefined,
        parentType: this.describeParent(item.parent as NotionObject | undefined),
        lastEditedTime:
          typeof item.last_edited_time === 'string' ? item.last_edited_time : undefined,
      })),
      nextCursor: response.next_cursor ?? null,
    };
  }

  async getPage(
    userId: string,
    input: { pageId: string; maxBlocks?: number },
  ): Promise<NotionPageContent> {
    const pageId = this.normalizeId(input.pageId);
    const maxBlocks = Math.max(1, input.maxBlocks ?? DEFAULT_MAX_BLOCKS);

    const page = await this.request<NotionObject>(userId, {
      method: 'GET',
      path: `/pages/${pageId}`,
    });

    const { blocks, truncated } = await this.fetchBlockTree(userId, pageId, maxBlocks);

    return {
      id: String(page.id ?? pageId),
      title: this.extractObjectTitle(page),
      url: typeof page.url === 'string' ? page.url : '',
      properties: this.flattenProperties((page.properties as NotionObject) ?? {}),
      markdown: this.markdown.blocksToMarkdown(blocks),
      truncated,
      lastEditedTime:
        typeof page.last_edited_time === 'string' ? page.last_edited_time : undefined,
    };
  }

  async getDataSource(
    userId: string,
    input: { dataSourceId?: string; databaseId?: string },
  ): Promise<NotionDataSourceSchema> {
    const dataSourceId = await this.resolveDataSourceId(userId, input);

    const dataSource = await this.request<NotionObject>(userId, {
      method: 'GET',
      path: `/data_sources/${dataSourceId}`,
    });

    const properties = Object.entries((dataSource.properties as NotionObject) ?? {}).map(
      ([name, definition]) => {
        const def = definition as NotionObject;
        const type = String(def.type ?? 'unknown');
        const typeConfig = def[type] as NotionObject | undefined;
        const rawOptions = (typeConfig?.options as Array<{ name?: string }> | undefined) ?? [];
        return {
          name,
          type,
          ...(rawOptions.length
            ? { options: rawOptions.map((option) => String(option.name ?? '')) }
            : {}),
        };
      },
    );

    const parent = dataSource.parent as NotionObject | undefined;

    return {
      dataSourceId: String(dataSource.id ?? dataSourceId),
      databaseId:
        parent?.type === 'database_id' && typeof parent.database_id === 'string'
          ? parent.database_id
          : undefined,
      title: this.extractObjectTitle(dataSource),
      url: typeof dataSource.url === 'string' ? dataSource.url : undefined,
      properties,
    };
  }

  async queryDataSource(
    userId: string,
    input: {
      dataSourceId?: string;
      databaseId?: string;
      filter?: Record<string, unknown>;
      sorts?: unknown[];
      limit?: number;
      cursor?: string;
    },
  ): Promise<NotionQueryResult> {
    const dataSourceId = await this.resolveDataSourceId(userId, input);

    const body: Record<string, unknown> = {
      page_size: Math.min(input.limit ?? 25, 100),
    };
    if (input.filter) body.filter = input.filter;
    if (input.sorts?.length) body.sorts = input.sorts;
    if (input.cursor) body.start_cursor = input.cursor;

    const response = await this.request<{ results?: NotionObject[]; next_cursor?: string | null }>(
      userId,
      { method: 'POST', path: `/data_sources/${dataSourceId}/query`, body },
    );

    return {
      rows: (response.results ?? []).map((row) => ({
        pageId: String(row.id ?? ''),
        url: typeof row.url === 'string' ? row.url : '',
        properties: this.flattenProperties((row.properties as NotionObject) ?? {}),
      })),
      nextCursor: response.next_cursor ?? null,
    };
  }

  async createPage(
    userId: string,
    input: {
      parentPageId?: string;
      parentDataSourceId?: string;
      title: string;
      markdown?: string;
      properties?: Record<string, unknown>;
    },
  ): Promise<NotionWriteResult> {
    if (!input.parentPageId === !input.parentDataSourceId) {
      throw new Error('Provide exactly one of parentPageId or parentDataSourceId');
    }

    let parent: Record<string, unknown>;
    let properties: Record<string, unknown>;

    if (input.parentPageId) {
      parent = { type: 'page_id', page_id: this.normalizeId(input.parentPageId) };
      properties = { title: this.buildTitleValue(input.title) };
    } else {
      const dataSourceId = this.normalizeId(input.parentDataSourceId!);
      parent = { type: 'data_source_id', data_source_id: dataSourceId };
      const schema = await this.getDataSource(userId, { dataSourceId });
      properties = this.buildPropertyValues(schema, input.properties ?? {}, input.title);
    }

    const chunks = input.markdown ? this.markdown.markdownToBlockChunks(input.markdown) : [];

    const page = await this.request<NotionObject>(userId, {
      method: 'POST',
      path: '/pages',
      body: {
        parent,
        properties,
        ...(chunks.length ? { children: chunks[0] } : {}),
      },
    });

    const pageId = String(page.id ?? '');
    for (const chunk of chunks.slice(1)) {
      await this.request(userId, {
        method: 'PATCH',
        path: `/blocks/${pageId}/children`,
        body: { children: chunk },
      });
    }

    return {
      pageId,
      url: typeof page.url === 'string' ? page.url : '',
      title: input.title,
    };
  }

  async appendToPage(
    userId: string,
    input: { pageId: string; markdown: string },
  ): Promise<NotionWriteResult> {
    const pageId = this.normalizeId(input.pageId);
    const chunks = this.markdown.markdownToBlockChunks(input.markdown);
    if (!chunks.length) {
      throw new Error('Markdown content produced no Notion blocks');
    }

    for (const chunk of chunks) {
      await this.request(userId, {
        method: 'PATCH',
        path: `/blocks/${pageId}/children`,
        body: { children: chunk },
      });
    }

    const page = await this.request<NotionObject>(userId, {
      method: 'GET',
      path: `/pages/${pageId}`,
    });

    return {
      pageId,
      url: typeof page.url === 'string' ? page.url : '',
      title: this.extractObjectTitle(page),
    };
  }

  async updatePageProperties(
    userId: string,
    input: { pageId: string; properties?: Record<string, unknown>; archived?: boolean },
  ): Promise<NotionWriteResult> {
    const pageId = this.normalizeId(input.pageId);
    const body: Record<string, unknown> = {};

    if (input.properties && Object.keys(input.properties).length) {
      const page = await this.request<NotionObject>(userId, {
        method: 'GET',
        path: `/pages/${pageId}`,
      });
      const parent = page.parent as NotionObject | undefined;

      if (parent?.type === 'data_source_id' && typeof parent.data_source_id === 'string') {
        const schema = await this.getDataSource(userId, { dataSourceId: parent.data_source_id });
        body.properties = this.buildPropertyValues(schema, input.properties);
      } else {
        // Plain pages only carry a title property.
        const title = input.properties.title ?? input.properties.Title;
        if (title === undefined) {
          throw new Error(
            'This page is not a database row; only the "title" property can be updated',
          );
        }
        body.properties = { title: this.buildTitleValue(String(title)) };
      }
    }

    if (input.archived !== undefined) body.archived = input.archived;

    if (!Object.keys(body).length) {
      throw new Error('Nothing to update: provide properties and/or archived');
    }

    const page = await this.request<NotionObject>(userId, {
      method: 'PATCH',
      path: `/pages/${pageId}`,
      body,
    });

    return {
      pageId: String(page.id ?? pageId),
      url: typeof page.url === 'string' ? page.url : '',
      title: this.extractObjectTitle(page),
    };
  }

  // --- request plumbing ---

  private async request<T = NotionObject>(
    userId: string,
    options: NotionRequestOptions,
    isRetry = false,
  ): Promise<T> {
    const token = await this.oauth.getDecryptedToken(userId);
    if (!token) throw new NotionNotConnectedError();

    await this.throttle(userId);

    const url = new URL(`${NOTION_API_BASE}${options.path}`);
    for (const [key, value] of Object.entries(options.query ?? {})) {
      url.searchParams.set(key, value);
    }

    const response = await fetch(url, {
      method: options.method,
      headers: {
        Authorization: `Bearer ${token}`,
        'Notion-Version': NOTION_VERSION,
        'Content-Type': 'application/json',
      },
      ...(options.body ? { body: JSON.stringify(options.body) } : {}),
    });

    if (response.status === 401) {
      await this.oauth.handleRevokedToken(userId);
      throw new NotionNotConnectedError('Notion rejected the stored token');
    }

    if (response.status === 429 && !isRetry) {
      const retryAfterSeconds = Number(response.headers.get('Retry-After') ?? '1');
      const waitMs = Math.min(
        Number.isFinite(retryAfterSeconds) ? retryAfterSeconds * 1000 : 1000,
        MAX_RETRY_AFTER_MS,
      );
      await new Promise((resolve) => setTimeout(resolve, waitMs));
      return this.request(userId, options, true);
    }

    if (!response.ok) {
      const payload = (await response.json().catch(() => ({}))) as {
        message?: string;
        code?: string;
      };
      this.logger.warn(
        `Notion API ${options.method} ${options.path} failed: ${response.status} ${payload.code ?? ''} ${payload.message ?? ''}`,
      );
      // A 404 object_not_found is an expected, user-recoverable condition: the
      // page/database usually just isn't shared with the integration. Surface
      // it as a typed error so callers can return a graceful, actionable tool
      // result rather than letting it escalate into error tracking noise.
      if (response.status === 404 || payload.code === 'object_not_found') {
        throw new NotionObjectNotFoundError(
          payload.message ?? 'Notion could not find the requested object',
        );
      }
      throw new Error(payload.message ?? `Notion API request failed with ${response.status}`);
    }

    return response.json() as Promise<T>;
  }

  private async throttle(userId: string): Promise<void> {
    // Bound the map: entries older than a minute carry no throttle state.
    if (this.lastRequestAt.size > 10_000) {
      const staleBefore = Date.now() - 60_000;
      for (const [key, timestamp] of this.lastRequestAt) {
        if (timestamp < staleBefore) this.lastRequestAt.delete(key);
      }
    }

    const last = this.lastRequestAt.get(userId) ?? 0;
    const waitMs = last + MIN_REQUEST_INTERVAL_MS - Date.now();
    this.lastRequestAt.set(userId, Math.max(Date.now(), last + MIN_REQUEST_INTERVAL_MS));
    if (waitMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, waitMs));
    }
  }

  private async fetchBlockTree(
    userId: string,
    blockId: string,
    maxBlocks: number,
  ): Promise<{ blocks: Array<NotionBlock & { children?: NotionBlock[] }>; truncated: boolean }> {
    const blocks: Array<NotionBlock & { children?: NotionBlock[] }> = [];
    let cursor: string | undefined;
    let truncated = false;
    let budget = maxBlocks;
    // Hard cap on pagination rounds so a has_more/empty-results API edge
    // case can never loop indefinitely.
    let remainingPages = Math.ceil(maxBlocks / 100) + 5;

    do {
      const response = await this.request<{
        results?: NotionBlock[];
        has_more?: boolean;
        next_cursor?: string | null;
      }>(userId, {
        method: 'GET',
        path: `/blocks/${blockId}/children`,
        query: {
          page_size: String(Math.min(budget, 100)),
          ...(cursor ? { start_cursor: cursor } : {}),
        },
      });

      const results = response.results ?? [];
      blocks.push(...results);
      budget -= results.length;
      cursor = response.has_more && response.next_cursor ? response.next_cursor : undefined;

      remainingPages -= 1;
      if ((budget <= 0 || remainingPages <= 0) && cursor) {
        truncated = true;
        cursor = undefined;
      }
    } while (cursor);

    // Expand one level of children for list/table-style blocks within budget.
    for (const block of blocks) {
      if (budget <= 0) {
        if (block.has_children) truncated = true;
        continue;
      }
      if (block.has_children && CHILD_BLOCK_TYPES_TO_EXPAND.has(block.type)) {
        const child = await this.fetchBlockTree(userId, block.id, Math.min(budget, 100));
        block.children = child.blocks;
        budget -= child.blocks.length;
        truncated = truncated || child.truncated;
      } else if (block.has_children) {
        truncated = true;
      }
    }

    return { blocks, truncated };
  }

  private async resolveDataSourceId(
    userId: string,
    input: { dataSourceId?: string; databaseId?: string },
  ): Promise<string> {
    if (input.dataSourceId) return this.normalizeId(input.dataSourceId);
    if (!input.databaseId) {
      throw new Error('Provide dataSourceId or databaseId');
    }

    const database = await this.request<{ data_sources?: Array<{ id: string; name?: string }> }>(
      userId,
      { method: 'GET', path: `/databases/${this.normalizeId(input.databaseId)}` },
    );

    const dataSources = database.data_sources ?? [];
    if (!dataSources.length) {
      throw new Error('This database has no data sources');
    }
    if (dataSources.length > 1) {
      const names = dataSources.map((source) => `${source.name ?? 'unnamed'} (${source.id})`);
      throw new Error(
        `This database has multiple data sources; pass dataSourceId explicitly. Options: ${names.join(', ')}`,
      );
    }
    return dataSources[0].id;
  }

  // --- property helpers ---

  private flattenProperties(properties: NotionObject): Record<string, unknown> {
    const flattened: Record<string, unknown> = {};
    for (const [name, rawValue] of Object.entries(properties)) {
      const value = rawValue as NotionObject;
      const type = String(value.type ?? '');
      const data = value[type];

      switch (type) {
        case 'title':
        case 'rich_text':
          flattened[name] = ((data as Array<{ plain_text?: string }>) ?? [])
            .map((item) => item.plain_text ?? '')
            .join('');
          break;
        case 'select':
        case 'status':
          flattened[name] = (data as { name?: string } | null)?.name ?? null;
          break;
        case 'multi_select':
          flattened[name] = ((data as Array<{ name?: string }>) ?? []).map(
            (item) => item.name ?? '',
          );
          break;
        case 'date': {
          const date = data as { start?: string; end?: string | null } | null;
          flattened[name] = date?.end ? `${date.start} → ${date.end}` : (date?.start ?? null);
          break;
        }
        case 'people':
          flattened[name] = ((data as Array<{ name?: string; id?: string }>) ?? []).map(
            (person) => person.name ?? person.id ?? '',
          );
          break;
        case 'number':
        case 'checkbox':
        case 'url':
        case 'email':
        case 'phone_number':
          flattened[name] = data ?? null;
          break;
        case 'formula':
        case 'rollup': {
          const computed = data as NotionObject | null;
          const computedType = String(computed?.type ?? '');
          flattened[name] = computed?.[computedType] ?? null;
          break;
        }
        case 'created_time':
        case 'last_edited_time':
          flattened[name] = data ?? null;
          break;
        case 'relation':
          flattened[name] = ((data as Array<{ id?: string }>) ?? []).map((item) => item.id ?? '');
          break;
        default:
          // Unsupported types (files, unique_id, etc.) are omitted rather than
          // dumped as raw JSON to keep tool output compact.
          break;
      }
    }
    return flattened;
  }

  private buildPropertyValues(
    schema: NotionDataSourceSchema,
    flattened: Record<string, unknown>,
    title?: string,
  ): Record<string, unknown> {
    const byName = new Map(schema.properties.map((property) => [property.name, property]));
    const byLowerName = new Map(
      schema.properties.map((property) => [property.name.toLowerCase(), property]),
    );
    const values: Record<string, unknown> = {};

    if (title !== undefined) {
      const titleProperty = schema.properties.find((property) => property.type === 'title');
      if (!titleProperty) {
        throw new Error('This data source has no title property');
      }
      values[titleProperty.name] = this.buildTitleValue(title);
    }

    for (const [name, value] of Object.entries(flattened)) {
      const property = byName.get(name) ?? byLowerName.get(name.toLowerCase());
      if (!property) {
        const available = schema.properties.map((item) => item.name).join(', ');
        throw new Error(`Unknown property "${name}". Available properties: ${available}`);
      }
      if (!SUPPORTED_WRITE_PROPERTY_TYPES.has(property.type)) {
        throw new Error(
          `Property "${property.name}" has type "${property.type}", which cannot be set by the agent`,
        );
      }
      if (value === null) {
        values[property.name] = this.buildEmptyValue(property.type);
        continue;
      }

      switch (property.type) {
        case 'title':
          values[property.name] = this.buildTitleValue(String(value));
          break;
        case 'rich_text':
          values[property.name] = {
            rich_text: [{ type: 'text', text: { content: String(value) } }],
          };
          break;
        case 'select':
          values[property.name] = { select: { name: String(value) } };
          break;
        case 'status':
          values[property.name] = { status: { name: String(value) } };
          break;
        case 'multi_select': {
          const options = Array.isArray(value)
            ? value.map(String)
            : String(value)
                .split(',')
                .map((item) => item.trim())
                .filter(Boolean);
          values[property.name] = { multi_select: options.map((name) => ({ name })) };
          break;
        }
        case 'number': {
          const numeric = Number(value);
          if (!Number.isFinite(numeric)) {
            throw new Error(
              `Property "${property.name}" expects a number; got "${String(value)}"`,
            );
          }
          values[property.name] = { number: numeric };
          break;
        }
        case 'checkbox':
          values[property.name] = { checkbox: Boolean(value) };
          break;
        case 'date':
          values[property.name] = { date: { start: String(value) } };
          break;
        case 'url':
          values[property.name] = { url: String(value) };
          break;
        case 'email':
          values[property.name] = { email: String(value) };
          break;
        case 'phone_number':
          values[property.name] = { phone_number: String(value) };
          break;
      }
    }

    return values;
  }

  private buildEmptyValue(type: string): Record<string, unknown> {
    switch (type) {
      case 'rich_text':
        return { rich_text: [] };
      case 'multi_select':
        return { multi_select: [] };
      case 'select':
        return { select: null };
      case 'status':
        return { status: null };
      case 'date':
        return { date: null };
      case 'number':
        return { number: null };
      case 'checkbox':
        return { checkbox: false };
      default:
        return { [type]: null };
    }
  }

  private buildTitleValue(title: string): Record<string, unknown> {
    return { title: [{ type: 'text', text: { content: title } }] };
  }

  private extractObjectTitle(item: NotionObject): string {
    // data_source / database objects carry a top-level title array.
    if (Array.isArray(item.title)) {
      const text = (item.title as Array<{ plain_text?: string }>)
        .map((part) => part.plain_text ?? '')
        .join('');
      if (text) return text;
    }

    // Page objects carry the title inside the properties map.
    const properties = (item.properties as NotionObject) ?? {};
    for (const value of Object.values(properties)) {
      const property = value as NotionObject;
      if (property.type === 'title' && Array.isArray(property.title)) {
        const text = (property.title as Array<{ plain_text?: string }>)
          .map((part) => part.plain_text ?? '')
          .join('');
        if (text) return text;
      }
    }

    return 'Untitled';
  }

  private describeParent(parent: NotionObject | undefined): string | undefined {
    if (!parent) return undefined;
    const type = String(parent.type ?? '');
    switch (type) {
      case 'workspace':
        return 'workspace';
      case 'page_id':
        return 'page';
      case 'data_source_id':
      case 'database_id':
        return 'database';
      case 'block_id':
        return 'block';
      default:
        return type || undefined;
    }
  }

  /** Accepts a raw UUID, a dashless 32-char hex ID, or a Notion URL. */
  private normalizeId(idOrUrl: string): string {
    const withoutQuery = idOrUrl.trim().split('?')[0];
    const matches = withoutQuery.replace(/-/g, '').match(/[0-9a-f]{32}/gi);
    if (!matches?.length) return idOrUrl.trim();
    // Notion URLs end with the page ID; the last hex run is the ID.
    const hex = matches[matches.length - 1].toLowerCase();
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  }
}
