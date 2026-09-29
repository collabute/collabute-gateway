import { Injectable, Module } from '@nestjs/common';
import { MODULE_METADATA } from '@nestjs/common/constants';
import { ModuleRef } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { SessionModule } from './session.module';
import { CodingAgentsModule } from '@/integrations/coding-agents/coding-agents.module';

describe('SessionModule circular imports', () => {
  it('keeps SessionModule defined when CodingAgentsModule imports it', () => {
    const imports = Reflect.getMetadata(MODULE_METADATA.IMPORTS, CodingAgentsModule) as unknown[];

    expect(imports.every((entry) => typeof entry === 'function')).toBe(true);
    expect(imports).toContain(SessionModule);
  });
});

class Marker {}

@Injectable()
class Lookup {
  constructor(private readonly moduleRef: ModuleRef) {}

  find(): Marker {
    return this.moduleRef.get(Marker, { strict: false });
  }
}

@Module({ providers: [Marker], exports: [Marker] })
class OtherModule {}

@Module({ providers: [Lookup] })
class HostModule {}

describe('ModuleRef across modules', () => {
  it('resolves a provider that lives in another module', async () => {
    const testingModule = await Test.createTestingModule({
      imports: [OtherModule, HostModule],
    }).compile();

    expect(testingModule.get(Lookup).find()).toBeInstanceOf(Marker);
  });
});
