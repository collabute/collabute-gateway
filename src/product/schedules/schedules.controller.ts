import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@/core/config/config.service';
import { CurrentUser } from '@/core/common/decorators/current-user.decorator';
import { Public } from '@/core/common/decorators/public.decorator';
import type { RequestUser } from '@/identity/session/types';
import { SchedulesService } from './schedules.service';
import {
  completeScheduleRunSchema,
  createScheduleSchema,
  deliverScheduleEmailSchema,
  updateScheduleIconSchema,
  updateScheduleSchema,
  type CompleteScheduleRunDto,
  type CreateScheduleDto,
  type DeliverScheduleEmailDto,
  type UpdateScheduleDto,
  type UpdateScheduleIconDto,
} from './schedules.types';

@Controller('api/schedules')
export class SchedulesController {
  constructor(
    private readonly schedulesService: SchedulesService,
    private readonly configService: ConfigService,
  ) {}

  // ─── Internal routes (declared before :id to avoid param capture) ───

  @Post('internal/dispatch-due')
  @Public()
  async dispatchDue(
    @Headers('x-internal-key') internalKey: string | undefined,
    @Body() body: { batchSize?: number } | undefined,
  ) {
    this.assertInternalKey(internalKey);
    return this.schedulesService.dispatchDueSchedules({
      batchSize: body?.batchSize,
    });
  }

  @Post('internal/create')
  @Public()
  @HttpCode(HttpStatus.CREATED)
  async createInternal(
    @Headers('x-internal-key') internalKey: string | undefined,
    @Body() body: CreateScheduleDto & { userId: string; organizationId: string },
  ) {
    this.assertInternalKey(internalKey);
    const { userId, organizationId, ...rest } = body;
    if (!userId || !organizationId) {
      throw new BadRequestException('userId and organizationId are required');
    }
    const parsed = createScheduleSchema.safeParse(rest);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.errors);
    }
    return this.schedulesService.createSchedule(userId, organizationId, parsed.data);
  }

  @Get('internal/runs/:runId')
  @Public()
  async getRunInternal(
    @Headers('x-internal-key') internalKey: string | undefined,
    @Param('runId') runId: string,
  ) {
    this.assertInternalKey(internalKey);
    return this.schedulesService.getRunInternal(runId);
  }

  @Post('internal/runs/:runId/start')
  @Public()
  async startRun(
    @Headers('x-internal-key') internalKey: string | undefined,
    @Param('runId') runId: string,
  ) {
    this.assertInternalKey(internalKey);
    return this.schedulesService.markRunRunning(runId);
  }

  @Post('internal/runs/:runId/complete')
  @Public()
  async completeRun(
    @Headers('x-internal-key') internalKey: string | undefined,
    @Param('runId') runId: string,
    @Body() body: CompleteScheduleRunDto,
  ) {
    this.assertInternalKey(internalKey);
    const parsed = completeScheduleRunSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.errors);
    }
    return this.schedulesService.completeRun(runId, parsed.data);
  }

  @Patch('internal/:id/icon')
  @Public()
  async updateIconInternal(
    @Headers('x-internal-key') internalKey: string | undefined,
    @Param('id') scheduleId: string,
    @Body() body: UpdateScheduleIconDto,
  ) {
    this.assertInternalKey(internalKey);
    const parsed = updateScheduleIconSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.errors);
    }
    return this.schedulesService.updateScheduleIcon(scheduleId, parsed.data.iconUrl);
  }

  @Post('internal/deliver-email')
  @Public()
  @HttpCode(HttpStatus.ACCEPTED)
  async deliverEmailInternal(
    @Headers('x-internal-key') internalKey: string | undefined,
    @Body() body: DeliverScheduleEmailDto,
  ) {
    this.assertInternalKey(internalKey);
    const parsed = deliverScheduleEmailSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.errors);
    }
    await this.schedulesService.deliverRunEmail(parsed.data);
    return { queued: true };
  }

  // ─── User-facing CRUD ───

  @Post()
  async create(@CurrentUser() user: RequestUser, @Body() body: CreateScheduleDto) {
    const parsed = createScheduleSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.errors);
    }

    const organizationId = user.activeOrganizationId;
    if (!organizationId) {
      throw new BadRequestException('Organization required to create schedules');
    }

    return this.schedulesService.createSchedule(user.id, organizationId, parsed.data);
  }

  @Get()
  async list(@CurrentUser() user: RequestUser) {
    const items = await this.schedulesService.listSchedules(user.id);
    return { schedules: items };
  }

  @Get(':id/runs')
  async listRuns(@CurrentUser() user: RequestUser, @Param('id') scheduleId: string) {
    const runs = await this.schedulesService.listRuns(scheduleId, user.id);
    return { runs };
  }

  @Post(':id/run')
  async runNow(@CurrentUser() user: RequestUser, @Param('id') scheduleId: string) {
    return this.schedulesService.triggerRunNow(scheduleId, user.id);
  }

  @Delete(':id/runs/:runId')
  @HttpCode(HttpStatus.NO_CONTENT)
  async cancelRun(
    @CurrentUser() user: RequestUser,
    @Param('id') scheduleId: string,
    @Param('runId') runId: string,
  ) {
    await this.schedulesService.cancelRun(scheduleId, runId, user.id);
  }

  @Get(':id')
  async get(@CurrentUser() user: RequestUser, @Param('id') scheduleId: string) {
    return this.schedulesService.getSchedule(scheduleId, user.id);
  }

  @Patch(':id')
  async update(
    @CurrentUser() user: RequestUser,
    @Param('id') scheduleId: string,
    @Body() body: UpdateScheduleDto,
  ) {
    const parsed = updateScheduleSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.errors);
    }

    return this.schedulesService.updateSchedule(scheduleId, user.id, parsed.data);
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  async remove(@CurrentUser() user: RequestUser, @Param('id') scheduleId: string) {
    await this.schedulesService.deleteSchedule(scheduleId, user.id);
  }

  private assertInternalKey(internalKey: string | undefined): void {
    const expectedKey = this.configService.get('INTERNAL_SERVICE_KEY');
    if (!expectedKey || !internalKey || internalKey !== expectedKey) {
      throw new UnauthorizedException('Invalid internal service key');
    }
  }
}
