import {
  applyDecorators,
  createParamDecorator,
  ExecutionContext,
  ForbiddenException,
  UseGuards,
} from '@nestjs/common';
import { AuthGuard } from '../guards/auth.guard';

/**
 * Guard that checks if the user has admin or owner role.
 * Must be used after authentication.
 */
class AdminGuard {
  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest();
    const user = request.user;

    if (!user) {
      throw new ForbiddenException('User not authenticated');
    }

    const role = user.membership?.role;
    if (role !== 'admin' && role !== 'owner') {
      throw new ForbiddenException('Admin or owner role required');
    }

    return true;
  }
}

/**
 * Decorator that requires the authenticated user to have admin or owner role.
 * Combines authentication and admin role check.
 *
 * @example
 * @Get('settings')
 * @RequireAdmin()
 * getSettings() { ... }
 */
export function RequireAdmin() {
  return applyDecorators(UseGuards(AuthGuard, AdminGuard));
}

/**
 * Standalone param decorator to check admin role in method body.
 * Use when you need more control over the error handling.
 *
 * @example
 * @Get('settings')
 * getSettings(@CurrentAdmin() user: RequestUser) {
 *   // user is guaranteed to be admin
 * }
 */
export const CurrentAdmin = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext) => {
    const request = ctx.switchToHttp().getRequest();
    const user = request.user;

    if (!user) {
      throw new ForbiddenException('User not authenticated');
    }

    const role = user.membership?.role;
    if (role !== 'admin' && role !== 'owner') {
      throw new ForbiddenException('Admin or owner role required');
    }

    return user;
  },
);
