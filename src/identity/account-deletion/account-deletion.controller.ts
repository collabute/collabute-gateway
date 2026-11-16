import { Controller, Delete, HttpCode, HttpStatus } from '@nestjs/common';
import { CurrentUser } from '@/core/common/decorators/current-user.decorator';
import type { RequestUser } from '@/identity/session/types';
import { AccountDeletionService } from './account-deletion.service';

@Controller('api/users/me')
export class AccountDeletionController {
  constructor(private readonly service: AccountDeletionService) {}

  /** `DELETE /api/users/me` — permanently deletes the signed-in account. */
  @Delete()
  @HttpCode(HttpStatus.OK)
  async deleteAccount(@CurrentUser() user: RequestUser) {
    await this.service.deleteAccount(user.id);
    return { success: true };
  }
}
