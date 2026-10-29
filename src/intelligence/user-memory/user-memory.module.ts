import { Module } from '@nestjs/common';
import { MemoryStoreBackendService } from './memory-store-backend.service';
import { UserMemoryRepository } from './user-memory.repository';
import { UserMemoryService } from './user-memory.service';

@Module({
  providers: [UserMemoryRepository, UserMemoryService, MemoryStoreBackendService],
  exports: [UserMemoryService, MemoryStoreBackendService],
})
export class UserMemoryModule {}
