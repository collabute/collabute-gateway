import { Injectable } from '@nestjs/common';
import type { CodingAgentProvider } from '@/database/schema';
import type { CodingAgentAdapter } from './adapter.types';
import { CursorAdapter } from './cursor.adapter';
import { TemboAdapter } from './tembo.adapter';

@Injectable()
export class CodingAgentAdapterRegistry {
  constructor(
    private readonly cursor: CursorAdapter,
    private readonly tembo: TemboAdapter,
  ) {}

  get(provider: CodingAgentProvider): CodingAgentAdapter {
    if (provider === 'cursor') return this.cursor;
    return this.tembo;
  }
}
