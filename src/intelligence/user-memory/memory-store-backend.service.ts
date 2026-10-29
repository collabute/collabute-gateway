import { Injectable } from '@nestjs/common';
import { ConfigService } from '@/core/config/config.service';

export type MemoryStoreBackend = 'postgres' | 'memgraph';

/**
 * Which store holds Flow's per-user memories (MEMORY_STORE_BACKEND). Postgres
 * is the default; `memgraph` switches the internal memory endpoints back to
 * the AgentMemory nodes without a code change, until Memgraph is retired.
 */
@Injectable()
export class MemoryStoreBackendService {
  constructor(private readonly config: ConfigService) {}

  get backend(): MemoryStoreBackend {
    return this.config.get('MEMORY_STORE_BACKEND') ?? 'postgres';
  }

  usesPostgres(): boolean {
    return this.backend === 'postgres';
  }
}
