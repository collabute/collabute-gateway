import { Injectable } from '@nestjs/common';
import { inngest } from './inngest.client';
import type { InngestEvent } from './inngest.types';

@Injectable()
export class InngestService {
  async send<TData extends Record<string, unknown> = Record<string, unknown>>(
    event: InngestEvent<TData>,
  ): Promise<void> {
    // Inngest SDK accepts events with name and data
    // The type assertion is safe because we're ensuring the structure matches
    await inngest.send({
      name: event.name,
      data: event.data,
    } as Parameters<typeof inngest.send>[0]);
  }
}
