import { DOCUMENT_CONTEXT_SERVICE } from './documents.tokens';
import { Module } from '@nestjs/common';
import { StorageModule } from '@/core/storage/storage.module';
import { DocumentsController } from './documents.controller';
import { DocumentsService } from './documents.service';
@Module({
  imports: [StorageModule],
  controllers: [DocumentsController],
  providers: [
    DocumentsService,
    { provide: DOCUMENT_CONTEXT_SERVICE, useExisting: DocumentsService },
  ],
  exports: [DocumentsService, DOCUMENT_CONTEXT_SERVICE],
})
export class DocumentsModule {}
