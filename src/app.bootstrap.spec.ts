jest.mock('@ai-sdk/gateway', () => ({
  createGateway: () => ({}),
}));

import { MODULE_METADATA } from '@nestjs/common/constants';
import { EmailModule } from './core/email/email.module';
import { SchedulesModule } from './product/schedules/schedules.module';

function resolveModuleImport(entry: unknown): unknown {
  if (entry && typeof entry === 'object' && 'forwardRef' in entry) {
    return (entry as { forwardRef: () => unknown }).forwardRef();
  }
  return entry;
}

describe('SchedulesModule circular imports', () => {
  it('resolves EmailModule when loaded through Email → Inngest → Schedules', () => {
    expect(EmailModule).toBeDefined();

    const imports = Reflect.getMetadata(MODULE_METADATA.IMPORTS, SchedulesModule) as unknown[];
    const resolved = imports.map(resolveModuleImport);

    expect(resolved.every((mod) => typeof mod === 'function')).toBe(true);
    expect(resolved).toContain(EmailModule);
  });
});
