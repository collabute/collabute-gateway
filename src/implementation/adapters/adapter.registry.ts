import { Injectable } from '@nestjs/common';
import type { CodingAgentProvider } from '@/database/schema';
import type { CodingAgentAdapter } from './adapter.types';
import { CursorAdapter } from './cursor.adapter';
import { DevinAdapter } from './devin.adapter';
import { TemboAdapter } from './tembo.adapter';

@Injectable()
export class CodingAgentAdapterRegistry {
  private readonly adapters: Record<CodingAgentProvider, CodingAgentAdapter>;

  constructor(cursor: CursorAdapter, tembo: TemboAdapter, devin: DevinAdapter) {
    this.adapters = { cursor, tembo, devin };
  }

  get(provider: CodingAgentProvider): CodingAgentAdapter {
    const adapter = this.adapters[provider];
    // Rows store the provider as text, so an unknown value must not fall through to another vendor.
    if (!adapter) throw new Error(`Unsupported coding agent provider: ${String(provider)}`);
    return adapter;
  }
}
