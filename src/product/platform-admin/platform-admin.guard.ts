import { CanActivate, ExecutionContext, ForbiddenException, Injectable } from '@nestjs/common';
import type { RequestUser } from '@/identity/session/types';
import { isPlatformAdmin } from './platform-admin.constants';

@Injectable()
export class PlatformAdminGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<{ user?: RequestUser }>();
    if (!isPlatformAdmin(request.user?.email)) {
      throw new ForbiddenException('Not available.');
    }

    return true;
  }
}
