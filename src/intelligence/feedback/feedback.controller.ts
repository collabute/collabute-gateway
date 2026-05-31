import {
  Controller,
  Get,
  Post,
  Param,
  Body,
  Query,
  UseInterceptors,
  UploadedFiles,
  BadRequestException,
} from '@nestjs/common';
import { FileFieldsInterceptor } from '@nestjs/platform-express';
import { CurrentUser } from '@/core/common/decorators/current-user.decorator';
import type { RequestUser } from '@/identity/session/types';

// Type for uploaded files - using the type from NestJS platform-express
interface MulterFile {
  fieldname: string;
  originalname: string;
  encoding: string;
  mimetype: string;
  size: number;
  buffer: Buffer;
  destination?: string;
  filename?: string;
  path?: string;
}
import { FeedbackService } from './feedback.service';
import type { FeedbackSourceType, FeedbackProcessingStatus } from '@/database/schema/feedback';

const MAX_FEEDBACK_FILE_SIZE = 10 * 1024 * 1024;
const MAX_FEEDBACK_TOTAL_SIZE = 25 * 1024 * 1024;
const ALLOWED_FEEDBACK_MIME_TYPES = new Set([
  'application/json',
  'application/pdf',
  'text/csv',
  'text/markdown',
  'text/plain',
  'image/gif',
  'image/jpeg',
  'image/png',
  'image/webp',
]);

function feedbackFileFilter(
  _req: unknown,
  file: { mimetype?: string },
  callback: (error: Error | null, acceptFile: boolean) => void,
) {
  if (!file.mimetype || !ALLOWED_FEEDBACK_MIME_TYPES.has(file.mimetype)) {
    callback(new BadRequestException('Unsupported feedback attachment type'), false);
    return;
  }
  callback(null, true);
}

class UploadFeedbackDto {
  sourceType!: FeedbackSourceType;
  title!: string;
  content!: string;
  sourceId?: string;
  sourceUrl?: string;
  submittedByEmail?: string;
  submittedByName?: string;
}

class SyncFeedbackDto {
  sourceType!: FeedbackSourceType;
  sourceId!: string;
  title!: string;
  content!: string;
  sourceUrl?: string;
  voteCount?: number;
  submittedByEmail?: string;
  submittedByName?: string;
  externalMetadata?: Record<string, unknown>;
}

class ListFeedbackQueryDto {
  sourceType?: FeedbackSourceType;
  status?: FeedbackProcessingStatus;
  limit?: number;
  offset?: number;
  search?: string;
}

class SearchFeedbackQueryDto {
  query!: string;
  sourceType?: string;
  limit?: number;
}

@Controller('api/feedback')
export class FeedbackController {
  constructor(private readonly feedbackService: FeedbackService) {}

  @Post('upload')
  @UseInterceptors(
    FileFieldsInterceptor([{ name: 'files', maxCount: 10 }], {
      limits: {
        fileSize: MAX_FEEDBACK_FILE_SIZE,
        files: 10,
      },
      fileFilter: feedbackFileFilter,
    }),
  )
  async uploadFeedback(
    @CurrentUser() user: RequestUser,
    @Body() dto: UploadFeedbackDto,
    @UploadedFiles() files: { files?: MulterFile[] },
  ) {
    const organizationId = user.activeOrganizationId;
    if (!organizationId) {
      throw new BadRequestException('Organization required');
    }
    const uploadedFiles = files?.files ?? [];
    const totalSize = uploadedFiles.reduce((sum, file) => sum + file.size, 0);
    if (totalSize > MAX_FEEDBACK_TOTAL_SIZE) {
      throw new BadRequestException('Feedback attachments exceed total size limit');
    }
    return this.feedbackService.uploadFeedback({
      userId: user.id,
      organizationId,
      sourceType: dto.sourceType,
      title: dto.title,
      content: dto.content,
      files: uploadedFiles.map((f) => ({
        buffer: f.buffer,
        originalname: f.originalname,
        mimetype: f.mimetype,
      })),
      metadata: {
        sourceId: dto.sourceId,
        sourceUrl: dto.sourceUrl,
        submittedByEmail: dto.submittedByEmail,
        submittedByName: dto.submittedByName,
      },
    });
  }

  @Post('sync')
  async syncFeedback(@CurrentUser() user: RequestUser, @Body() dto: SyncFeedbackDto) {
    const organizationId = user.activeOrganizationId;
    if (!organizationId) {
      throw new BadRequestException('Organization required');
    }
    return this.feedbackService.syncFeedback({
      organizationId,
      sourceType: dto.sourceType,
      sourceId: dto.sourceId,
      title: dto.title,
      content: dto.content,
      sourceUrl: dto.sourceUrl,
      voteCount: dto.voteCount,
      submittedByEmail: dto.submittedByEmail,
      submittedByName: dto.submittedByName,
      externalMetadata: dto.externalMetadata,
    });
  }

  @Get()
  async listFeedback(@CurrentUser() user: RequestUser, @Query() query: ListFeedbackQueryDto) {
    const organizationId = user.activeOrganizationId;
    if (!organizationId) {
      throw new BadRequestException('Organization required');
    }
    return this.feedbackService.listFeedback({
      organizationId,
      sourceType: query.sourceType,
      status: query.status,
      limit: query.limit ? Number(query.limit) : undefined,
      offset: query.offset ? Number(query.offset) : undefined,
      search: query.search,
    });
  }

  @Get('search')
  async searchFeedback(@CurrentUser() user: RequestUser, @Query() query: SearchFeedbackQueryDto) {
    const organizationId = user.activeOrganizationId;
    if (!organizationId) {
      throw new BadRequestException('Organization required');
    }
    return this.feedbackService.searchFeedback(organizationId, query.query, {
      sourceType: query.sourceType,
      limit: query.limit ? Number(query.limit) : undefined,
    });
  }

  @Get(':id')
  async getFeedback(@CurrentUser() user: RequestUser, @Param('id') id: string) {
    const organizationId = user.activeOrganizationId;
    if (!organizationId) {
      throw new BadRequestException('Organization required');
    }
    return this.feedbackService.getFeedback(id, organizationId);
  }

  @Post(':id/process')
  async reprocessFeedback(@CurrentUser() user: RequestUser, @Param('id') id: string) {
    const organizationId = user.activeOrganizationId;
    if (!organizationId) {
      throw new BadRequestException('Organization required');
    }
    return this.feedbackService.reprocessFeedback(id, organizationId);
  }
}
