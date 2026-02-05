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
import { CurrentUser } from '@/common/decorators/current-user.decorator';
import type { RequestUser } from '@/session/types';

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
  @UseInterceptors(FileFieldsInterceptor([{ name: 'files', maxCount: 10 }]))
  async uploadFeedback(
    @CurrentUser() user: RequestUser,
    @Body() dto: UploadFeedbackDto,
    @UploadedFiles() files: { files?: MulterFile[] },
  ) {
    const organizationId = user.activeOrganizationId;
    if (!organizationId) {
      throw new BadRequestException('Organization required');
    }
    return this.feedbackService.uploadFeedback({
      userId: user.id,
      organizationId,
      sourceType: dto.sourceType,
      title: dto.title,
      content: dto.content,
      files: files?.files?.map((f) => ({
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
