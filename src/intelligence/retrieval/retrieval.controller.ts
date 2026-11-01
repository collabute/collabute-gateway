import {
  BadRequestException,
  Body,
  Controller,
  Get,
  NotFoundException,
  Param,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import type { Request } from 'express';
import { CurrentUser } from '@/core/common/decorators/current-user.decorator';
import type { RequestUser } from '@/identity/session/types';
import { RetrievalService } from './retrieval.service';
import {
  RETRIEVAL_DEFAULTS,
  RETRIEVAL_ERROR_CODES,
  type RetrievalSearchRequest,
} from './retrieval.types';
import { retrievalConnectionsQuerySchema, retrievalSearchRequestSchema } from './retrieval.schemas';
import { AuthScopeService } from './auth-scope.service';

@Controller('api/insights/memory')
export class RetrievalController {
  constructor(
    private readonly retrievalService: RetrievalService,
    private readonly authScope: AuthScopeService,
  ) {}

  @Post('search')
  async search(
    @Req() req: Request,
    @CurrentUser() user: RequestUser,
    @Body() body: RetrievalSearchRequest,
  ) {
    const requestId = this.authScope.getRequestId(req);
    const organizationId = this.authScope.requireOrganization(user, requestId);

    const parsed = retrievalSearchRequestSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException({
        message: 'Invalid retrieval search payload',
        details: {
          code: RETRIEVAL_ERROR_CODES.INVALID_RETRIEVAL_CONTRACT,
          requestId,
          issues: parsed.error.issues,
        },
      });
    }

    const request = {
      ...parsed.data,
      topK: parsed.data.topK ?? RETRIEVAL_DEFAULTS.memoryTopK,
      includeGraph: parsed.data.includeGraph ?? true,
    };

    return this.retrievalService.search({
      requestId,
      user,
      organizationId,
      request,
    });
  }

  @Get('meetings/:id/connections')
  async getMeetingConnections(
    @Req() req: Request,
    @CurrentUser() user: RequestUser,
    @Param('id') meetingId: string,
    @Query() query: { limit?: string },
  ) {
    const requestId = this.authScope.getRequestId(req);
    const organizationId = this.authScope.requireOrganization(user, requestId);

    const parsed = retrievalConnectionsQuerySchema.safeParse({
      limit: query.limit ? Number(query.limit) : undefined,
    });

    if (!parsed.success) {
      throw new BadRequestException({
        message: 'Invalid meeting connections query',
        details: {
          code: RETRIEVAL_ERROR_CODES.RETRIEVAL_VALIDATION_FAILED,
          requestId,
          issues: parsed.error.issues,
        },
      });
    }

    const result = await this.retrievalService.getMeetingConnections({
      requestId,
      user,
      organizationId,
      meetingId,
      limit: parsed.data.limit,
    });

    if (!result) {
      throw new NotFoundException({
        message: 'Meeting not found',
        details: {
          code: RETRIEVAL_ERROR_CODES.RETRIEVAL_MEETING_NOT_FOUND,
          requestId,
          meetingId,
        },
      });
    }

    return result;
  }
}
