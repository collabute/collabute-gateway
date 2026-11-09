import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Header,
  HttpCode,
  HttpStatus,
  NotFoundException,
  Param,
  Post,
  UseGuards,
} from '@nestjs/common';
import { CurrentUser } from '@/core/common/decorators/current-user.decorator';
import { Public } from '@/core/common/decorators/public.decorator';
import type { RequestUser } from '@/identity/session/types';
import { createObveeShareSchema } from './obvee-shares';
import { ObveeSharesService } from './obvee-shares.service';
import { PlatformAdminGuard } from '@/product/platform-admin/platform-admin.guard';
import { PerksService } from './perks.service';
import { createSwitchRequestSchema, switchDecisionSchema } from './switch-requests';
import { SwitchRequestsService } from './switch-requests.service';

@Controller('api/switch-requests')
export class SwitchRequestsController {
  constructor(private readonly switchRequests: SwitchRequestsService) {}

  @Post()
  @Public()
  @HttpCode(HttpStatus.CREATED)
  async create(@Body() body: unknown) {
    const parsed = createSwitchRequestSchema.safeParse(body ?? {});
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.issues);
    }
    await this.switchRequests.create(parsed.data);
    return { success: true };
  }
}

@Controller('api/platform-admin/switch-requests')
@UseGuards(PlatformAdminGuard)
export class SwitchRequestsAdminController {
  constructor(private readonly switchRequests: SwitchRequestsService) {}

  @Get()
  overview() {
    return this.switchRequests.overview();
  }

  @Post(':id/decision')
  @HttpCode(HttpStatus.OK)
  decide(@Param('id') id: string, @Body() body: unknown) {
    const parsed = switchDecisionSchema.safeParse(body ?? {});
    if (!parsed.success) {
      throw new BadRequestException('Choose approved or rejected.');
    }
    return this.switchRequests.decide(id, parsed.data.decision);
  }
}

@Controller('api/perks')
export class PerksController {
  constructor(private readonly perks: PerksService) {}

  @Get(':code')
  @Public()
  @Header('Cache-Control', 'public, max-age=60')
  async remaining(@Param('code') code: string) {
    const result = await this.perks.remaining(code);
    if (!result) throw new NotFoundException();
    return result;
  }
}

@Controller('api/obvee-shares')
export class ObveeSharesController {
  constructor(private readonly shares: ObveeSharesService) {}

  @Post()
  @HttpCode(HttpStatus.CREATED)
  create(@CurrentUser() user: RequestUser, @Body() body: unknown) {
    const parsed = createObveeShareSchema.safeParse(body ?? {});
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.issues);
    }
    return this.shares.create(user.id, parsed.data);
  }

  @Delete(':token')
  revoke(@CurrentUser() user: RequestUser, @Param('token') token: string) {
    return this.shares.revoke(user.id, token);
  }

  /** collabute.ai/s/<token> reads this with no login. */
  @Get('public/:token')
  @Public()
  @Header('Cache-Control', 'public, max-age=60')
  read(@Param('token') token: string) {
    return this.shares.getPublic(token);
  }
}
