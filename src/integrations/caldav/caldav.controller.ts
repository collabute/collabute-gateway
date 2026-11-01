import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  HttpCode,
  HttpException,
  HttpStatus,
  Param,
  Patch,
  Post,
} from '@nestjs/common';
import type { z } from 'zod';
import { CurrentUser } from '@/core/common/decorators/current-user.decorator';
import { Public } from '@/core/common/decorators/public.decorator';
import { ConfigService } from '@/core/config/config.service';
import type { RequestUser } from '@/identity/session/types';
import { CaldavService } from './caldav.service';
import {
  caldavCredentialsRequestSchema,
  createCaldavAccountSchema,
  reauthCaldavAccountSchema,
  updateCaldavCalendarsSchema,
} from './caldav.types';

function organizationIdOf(user: RequestUser): string | null {
  return user.activeOrganizationId ?? user.membership?.organizationId ?? null;
}

function parseBody<T extends z.ZodTypeAny>(schema: T, body: unknown): z.infer<T> {
  const result = schema.safeParse(body ?? {});
  if (!result.success) throw new BadRequestException(result.error.issues);
  return result.data;
}

@Controller('api/caldav')
export class CaldavController {
  constructor(
    private readonly caldav: CaldavService,
    private readonly config: ConfigService,
  ) {}

  @Post('accounts')
  @HttpCode(HttpStatus.CREATED)
  async createAccount(@CurrentUser() user: RequestUser, @Body() body: unknown) {
    const input = parseBody(createCaldavAccountSchema, body);
    return this.caldav.createAccount({
      userId: user.id,
      organizationId: organizationIdOf(user),
      preset: input.preset,
      username: input.username,
      password: input.password,
      serverUrl: input.serverUrl,
    });
  }

  @Get('accounts')
  async listAccounts(@CurrentUser() user: RequestUser) {
    return this.caldav.listAccounts(user.id);
  }

  @Patch('accounts/:accountId/calendars')
  async updateCalendars(
    @CurrentUser() user: RequestUser,
    @Param('accountId') accountId: string,
    @Body() body: unknown,
  ) {
    const input = parseBody(updateCaldavCalendarsSchema, body);
    return this.caldav.updateCalendars({
      userId: user.id,
      organizationId: organizationIdOf(user),
      accountId,
      calendars: input.calendars,
    });
  }

  @Post('accounts/:accountId/reauth')
  @HttpCode(HttpStatus.OK)
  async reauthAccount(
    @CurrentUser() user: RequestUser,
    @Param('accountId') accountId: string,
    @Body() body: unknown,
  ) {
    const input = parseBody(reauthCaldavAccountSchema, body);
    return this.caldav.reauthAccount({ userId: user.id, accountId, password: input.password });
  }

  @Delete('accounts/:accountId')
  async deleteAccount(@CurrentUser() user: RequestUser, @Param('accountId') accountId: string) {
    return this.caldav.deleteAccount(user.id, accountId);
  }

  @Get('status')
  async getStatus(@CurrentUser() user: RequestUser) {
    return this.caldav.getStatus(user.id);
  }

  @Post('credentials')
  @Public()
  @HttpCode(HttpStatus.OK)
  async getCredentials(
    @Headers('x-internal-key') internalKey: string | undefined,
    @Body() body: unknown,
  ) {
    const expectedKey = this.config.get('INTERNAL_SERVICE_KEY');
    if (!expectedKey || internalKey !== expectedKey) {
      throw new HttpException('Unauthorized', HttpStatus.UNAUTHORIZED);
    }

    const input = parseBody(caldavCredentialsRequestSchema, body);
    return this.caldav.getCredentials(input.userId, input.accountId);
  }
}
