import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  NotFoundException,
  Param,
  Post,
  UnauthorizedException,
} from '@nestjs/common';
import { z } from 'zod';
import { Public } from '@/core/common/decorators/public.decorator';
import { ConfigService } from '@/core/config/config.service';
import { isValidInternalKey } from '@/edge/gateway/integration-access';
import {
  INTERNAL_CONTEXT_HEADER,
  verifyInternalContext,
  type VerifiedInternalContext,
} from '@/edge/proxy/internal-context';
import { ExternalTasksService, type ExternalTaskSummary } from './external-tasks.service';

const createTaskSchema = z.object({
  title: z.string().trim().min(1).max(500),
  description: z.string().max(100_000).optional(),
});

/**
 * Task rows for Flow's implement feature, called by meeting-service.
 *
 * Callers send `x-internal-key` and a signed `x-collabute-internal-context`
 * header; the organization always comes from the signed context.
 */
@Controller('internal/external-tasks')
@Public()
export class InternalExternalTasksController {
  constructor(
    private readonly configService: ConfigService,
    private readonly externalTasks: ExternalTasksService,
  ) {}

  @Get(':identifier')
  async getTask(
    @Headers() headers: Record<string, string | string[] | undefined>,
    @Param('identifier') identifier: string,
  ): Promise<{ task: ExternalTaskSummary }> {
    const caller = this.authenticate(headers);
    const task = await this.externalTasks.findTask(caller.organizationId, identifier);
    if (!task) {
      throw new NotFoundException('Task not found');
    }
    return { task };
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  async createTask(
    @Headers() headers: Record<string, string | string[] | undefined>,
    @Body() body: unknown,
  ): Promise<{ task: ExternalTaskSummary }> {
    const caller = this.authenticate(headers);
    const parsed = createTaskSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.issues);
    }
    const description = parsed.data.description?.trim() || undefined;
    const task = await this.externalTasks.createCollabuteTask(caller.organizationId, {
      title: parsed.data.title,
      description,
    });
    return { task };
  }

  private authenticate(
    headers: Record<string, string | string[] | undefined>,
  ): VerifiedInternalContext {
    const secret = this.configService.get('INTERNAL_SERVICE_KEY');
    if (!isValidInternalKey(headers['x-internal-key'], secret)) {
      throw new UnauthorizedException('Unauthorized');
    }

    const context = verifyInternalContext(headers[INTERNAL_CONTEXT_HEADER], secret);
    if (!context) {
      throw new UnauthorizedException('Invalid internal context');
    }

    // The plain header must not name a different organization than the signed one.
    const headerOrg = headers['x-organization-id'];
    if (typeof headerOrg === 'string' && headerOrg && headerOrg !== context.organizationId) {
      throw new UnauthorizedException('Invalid internal context');
    }
    return context;
  }
}
