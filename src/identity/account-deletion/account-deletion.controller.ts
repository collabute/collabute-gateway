import { Controller, Delete, HttpCode, HttpStatus, Req } from '@nestjs/common';
import type { Request } from 'express';
import { CurrentUser } from '@/core/common/decorators/current-user.decorator';
import type { RequestUser } from '@/identity/session/types';
import { SessionExtractionService } from '@/identity/session/services/session-extraction.service';
import { SessionResolverService } from '@/identity/session/services/session-resolver.service';
import { AccountDeletionService } from './account-deletion.service';

@Controller('api/users/me')
export class AccountDeletionController {
  constructor(
    private readonly service: AccountDeletionService,
    private readonly sessionExtraction: SessionExtractionService,
    private readonly sessionResolver: SessionResolverService,
  ) {}

  /** `DELETE /api/users/me` — permanently deletes the signed-in account. */
  @Delete()
  @HttpCode(HttpStatus.OK)
  async deleteAccount(@CurrentUser() user: RequestUser, @Req() request: Request) {
    await this.service.deleteAccount(user.id);
    const token = this.sessionExtraction.extractSessionToken(request);
    if (token) this.sessionResolver.invalidate(token);
    return { success: true };
  }
}
