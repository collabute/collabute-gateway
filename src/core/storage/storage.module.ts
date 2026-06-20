import { Module } from '@nestjs/common';
import { FileStorageService } from './file-storage.service';
import { ConfigModule } from '@/core/config/config.module';

@Module({
  imports: [ConfigModule],
  providers: [FileStorageService],
  exports: [FileStorageService],
})
export class StorageModule {}
