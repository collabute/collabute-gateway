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
  PayloadTooLargeException,
  Post,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { CurrentUser } from '@/core/common/decorators/current-user.decorator';
import { Public } from '@/core/common/decorators/public.decorator';
import type { RequestUser } from '@/identity/session/types';
import { createObveeShareSchema } from './obvee-shares';
import { ObveeSharesService } from './obvee-shares.service';
import { PlatformAdminGuard } from '@/product/platform-admin/platform-admin.guard';
import { PerksService } from './perks.service';
import {
  SWITCH_RECEIPT_MAX_BYTES,
  checkReceipt,
  createSwitchRequestSchema,
  switchDecisionSchema,
  type SwitchReceipt,
} from './switch-requests';
import { SwitchRequestsService } from './switch-requests.service';

@Controller('api/switch-requests')
export class SwitchRequestsController {
  constructor(private readonly switchRequests: SwitchRequestsService) {}

  /** JSON, or multipart with the fields plus one `receipt` file (PNG, JPEG, WebP, HEIC or PDF). */
  @Post()
  @Public()
  @HttpCode(HttpStatus.CREATED)
  @UseInterceptors(FileInterceptor('receipt', { limits: { fileSize: SWITCH_RECEIPT_MAX_BYTES, files: 1, fields: 10 } }))
  async create(@Body() body: unknown, @UploadedFile() file?: SwitchReceipt) {
    const parsed = createSwitchRequestSchema.safeParse(body ?? {});
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.issues);
    }
    let receipt = null;
    if (file) {
      if (file.buffer.length > SWITCH_RECEIPT_MAX_BYTES) throw new PayloadTooLargeException('That receipt is too big.');
      receipt = checkReceipt(file);
      if (!receipt) throw new BadRequestException('Add your receipt as a PNG, JPEG, WebP, HEIC or PDF.');
    }
    await this.switchRequests.create(parsed.data, receipt);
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

  @Get(':id/receipt')
  @Header('Cache-Control', 'no-store')
  receipt(@Param('id') id: string) {
    return this.switchRequests.receiptUrl(id);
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
