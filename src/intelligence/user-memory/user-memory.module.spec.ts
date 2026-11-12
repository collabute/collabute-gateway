import 'reflect-metadata';
import { Global, Module } from '@nestjs/common';
import { GLOBAL_MODULE_METADATA, MODULE_METADATA } from '@nestjs/common/constants';
import { Test } from '@nestjs/testing';
import { ConfigService } from '@/core/config/config.service';
import { DrizzleService } from '@/database/drizzle.service';
import { ContextGraphModule } from '@/intelligence/context-graph/context-graph.module';
import { EmbeddingService } from '@/intelligence/context-graph/services/embedding.service';
import { UserMemoryModule } from './user-memory.module';
import { UserMemoryService } from './user-memory.service';

const embeddings = { isAvailable: () => true, embedBatch: async () => [] };

@Global()
@Module({
  providers: [
    { provide: EmbeddingService, useValue: embeddings },
    { provide: DrizzleService, useValue: { db: {} } },
    { provide: ConfigService, useValue: { get: () => undefined } },
  ],
  exports: [EmbeddingService, DrizzleService, ConfigService],
})
class WithEmbeddings {}

@Global()
@Module({
  providers: [
    { provide: DrizzleService, useValue: { db: {} } },
    { provide: ConfigService, useValue: { get: () => undefined } },
  ],
  exports: [DrizzleService, ConfigService],
})
class WithoutEmbeddings {}

describe('UserMemoryModule wiring', () => {
  it('injects the EmbeddingService a global module provides', async () => {
    const module = await Test.createTestingModule({
      imports: [WithEmbeddings, UserMemoryModule],
    }).compile();

    const service = module.get(UserMemoryService) as unknown as { embedder: unknown };
    expect(service.embedder).toBe(embeddings);
  });

  it('fails to start without an EmbeddingService instead of turning embeddings off', async () => {
    await expect(
      Test.createTestingModule({ imports: [WithoutEmbeddings, UserMemoryModule] }).compile(),
    ).rejects.toThrow(/EmbeddingService/);
  });

  it('gets it from ContextGraphModule, which is global and exports it', () => {
    expect(Reflect.getMetadata(GLOBAL_MODULE_METADATA, ContextGraphModule)).toBe(true);
    expect(Reflect.getMetadata(MODULE_METADATA.EXPORTS, ContextGraphModule)).toContain(
      EmbeddingService,
    );
  });
});
