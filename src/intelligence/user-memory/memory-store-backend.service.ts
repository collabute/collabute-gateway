import { Injectable } from '@nestjs/common';
import { ConfigService } from '@/core/config/config.service';

export type MemoryStoreBackend = 'postgres' | 'memgraph';

/** Until a follow-up flips it, so deploying this release changes nothing by itself. */
export const DEFAULT_MEMORY_STORE_BACKEND: MemoryStoreBackend = 'memgraph';

/**
 * Which store serves Flow's per-user memories (MEMORY_STORE_BACKEND). This
 * release defaults to `memgraph` (the AgentMemory nodes): the copy into
 * Postgres runs first, then `postgres` is set in SSM (see
 * docs/memgraph-memory-copy.md). Either way, forgetting a chat deletes its
 * memories from both stores.
 */
@Injectable()
export class MemoryStoreBackendService {
  constructor(private readonly config: ConfigService) {}

  get backend(): MemoryStoreBackend {
    return this.config.get('MEMORY_STORE_BACKEND') ?? DEFAULT_MEMORY_STORE_BACKEND;
  }

  usesPostgres(): boolean {
    return this.backend === 'postgres';
  }
}
