import { Injectable, Logger } from '@nestjs/common';
import {
  GRANOLA_API_BASE,
  type GranolaApiFolder,
  type GranolaApiNote,
  type GranolaApiNoteSummary,
  type GranolaApiPage,
} from './granola.types';

/** Granola allows 5 req/s sustained; pace slightly under it. */
const MIN_REQUEST_INTERVAL_MS = 220;
const MAX_RETRIES = 3;
const LIST_PAGE_SIZE = 30;

export class GranolaApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code?: string,
  ) {
    super(message);
    this.name = 'GranolaApiError';
  }
}

@Injectable()
export class GranolaApiClient {
  private readonly logger = new Logger(GranolaApiClient.name);
  private nextAllowedAt = 0;

  async validateKey(apiKey: string): Promise<void> {
    await this.request<{ notes: unknown[] }>(apiKey, '/v1/notes?page_size=1');
  }

  async listNotes(
    apiKey: string,
    cursor: string | null,
  ): Promise<GranolaApiPage<GranolaApiNoteSummary>> {
    const params = new URLSearchParams({ page_size: String(LIST_PAGE_SIZE) });
    if (cursor) params.set('cursor', cursor);
    const body = await this.request<{
      notes: GranolaApiNoteSummary[];
      hasMore: boolean;
      cursor: string | null;
    }>(apiKey, `/v1/notes?${params.toString()}`);
    return { items: body.notes ?? [], hasMore: body.hasMore === true, cursor: body.cursor ?? null };
  }

  async getNote(apiKey: string, noteId: string): Promise<GranolaApiNote> {
    return this.request<GranolaApiNote>(apiKey, `/v1/notes/${encodeURIComponent(noteId)}`);
  }

  async listAllFolders(apiKey: string): Promise<GranolaApiFolder[]> {
    const folders: GranolaApiFolder[] = [];
    let cursor: string | null = null;
    do {
      const params = new URLSearchParams({ page_size: '30' });
      if (cursor) params.set('cursor', cursor);
      const body: { folders?: GranolaApiFolder[]; hasMore?: boolean; cursor?: string | null } =
        await this.request(apiKey, `/v1/folders?${params.toString()}`);
      folders.push(...(body.folders ?? []));
      cursor = body.hasMore ? (body.cursor ?? null) : null;
    } while (cursor);
    return folders;
  }

  private async request<T>(apiKey: string, path: string, attempt = 0): Promise<T> {
    await this.pace();
    const response = await fetch(`${GRANOLA_API_BASE}${path}`, {
      headers: { Authorization: `Bearer ${apiKey}`, Accept: 'application/json' },
    });

    if (response.status === 429 && attempt < MAX_RETRIES) {
      const retryAfterMs = Number(response.headers.get('Retry-After') ?? 1) * 1000;
      this.logger.warn(`Granola rate limited; retrying in ${retryAfterMs}ms`);
      await sleep(retryAfterMs);
      return this.request(apiKey, path, attempt + 1);
    }

    if (!response.ok) {
      const payload = (await response.json().catch(() => ({}))) as {
        error?: { code?: string; message?: string };
        message?: string;
      };
      throw new GranolaApiError(
        payload.error?.message ?? payload.message ?? describeStatus(response.status),
        response.status,
        payload.error?.code,
      );
    }
    return (await response.json()) as T;
  }

  private async pace(): Promise<void> {
    const now = Date.now();
    const waitMs = this.nextAllowedAt - now;
    this.nextAllowedAt = Math.max(now, this.nextAllowedAt) + MIN_REQUEST_INTERVAL_MS;
    if (waitMs > 0) await sleep(waitMs);
  }
}

function describeStatus(status: number): string {
  if (status === 401) return 'Granola rejected this API key.';
  if (status === 403) return 'This Granola key lacks access. Check its scopes or plan.';
  if (status === 404) return 'Granola note not found or not yet summarized.';
  return `Granola API request failed (${status}).`;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
