import { Module } from '@nestjs/common';
import { UserMemoryRepository } from './user-memory.repository';
import { UserMemoryService } from './user-memory.service';

@Module({
  providers: [UserMemoryRepository, UserMemoryService],
  exports: [UserMemoryService],
})
export class UserMemoryModule {}
