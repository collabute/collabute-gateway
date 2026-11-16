import { Controller, Delete, HttpCode, HttpStatus } from '@nestjs/common';
import { CurrentUser } from '@/core/common/decorators/current-user.decorator';
import type { RequestUser } from '@/identity/session/types';
import { SessionResolverService } from '@/identity/session/services/session-resolver.service';
import { AccountDeletionService } from './account-deletion.service';

@Controller('api/users/me')
export class AccountDeletionController {
  constructor(
    private readonly service: AccountDeletionService,
    private readonly sessionResolver: SessionResolverService,
  ) {}

  /** `DELETE /api/users/me` — permanently deletes the signed-in account. */
  @Delete()
  @HttpCode(HttpStatus.OK)
  async deleteAccount(@CurrentUser() user: RequestUser) {
    await this.service.deleteAccount(user.id);
    this.sessionResolver.invalidate(user.session.token);
    return { success: true };
  }
}
