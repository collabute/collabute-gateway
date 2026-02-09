import {
  Injectable,
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  SetMetadata,
  applyDecorators,
  UseGuards,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { AuthGuard } from '../common/guards/auth.guard';
import {
  PermissionValue,
  RoleValue,
  roleHasPermission,
  isRoleAtLeast,
  Role,
} from './permissions.constants';

// Metadata keys
export const PERMISSIONS_KEY = 'required_permissions';
export const ROLES_KEY = 'required_roles';

/**
 * Guard that checks if user has required permissions.
 * Must be used after AuthGuard.
 */
@Injectable()
export class PermissionsGuard implements CanActivate {
  constructor(private reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    // Get required permissions from metadata
    const requiredPermissions = this.reflector.getAllAndOverride<PermissionValue[]>(
      PERMISSIONS_KEY,
      [context.getHandler(), context.getClass()],
    );

    // Get required roles from metadata
    const requiredRoles = this.reflector.getAllAndOverride<RoleValue[]>(ROLES_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);

    // If no permissions or roles required, allow
    if (!requiredPermissions?.length && !requiredRoles?.length) {
      return true;
    }

    const request = context.switchToHttp().getRequest();
    const user = request.user;

    if (!user) {
      throw new ForbiddenException('User not authenticated');
    }

    const userRole = user.membership?.role as RoleValue | undefined;
    if (!userRole) {
      throw new ForbiddenException('User has no organization membership');
    }

    // Check role requirements
    if (requiredRoles?.length) {
      const hasRequiredRole = requiredRoles.some((role) => isRoleAtLeast(userRole, role));
      if (!hasRequiredRole) {
        throw new ForbiddenException(`Requires one of these roles: ${requiredRoles.join(', ')}`);
      }
    }

    // Check permission requirements
    if (requiredPermissions?.length) {
      const hasAllPermissions = requiredPermissions.every((permission) =>
        roleHasPermission(userRole, permission),
      );
      if (!hasAllPermissions) {
        throw new ForbiddenException(
          `Missing required permissions: ${requiredPermissions.join(', ')}`,
        );
      }
    }

    return true;
  }
}

/**
 * Decorator to require specific permissions.
 * Combines AuthGuard and PermissionsGuard.
 *
 * @example
 * @RequirePermissions(Permission.MEMBER_INVITE)
 * inviteMember() { ... }
 */
export function RequirePermissions(...permissions: PermissionValue[]) {
  return applyDecorators(
    SetMetadata(PERMISSIONS_KEY, permissions),
    UseGuards(AuthGuard, PermissionsGuard),
  );
}

/**
 * Decorator to require specific roles.
 * Combines AuthGuard and PermissionsGuard.
 *
 * @example
 * @RequireRoles(Role.ADMIN, Role.OWNER)
 * adminAction() { ... }
 */
export function RequireRoles(...roles: RoleValue[]) {
  return applyDecorators(SetMetadata(ROLES_KEY, roles), UseGuards(AuthGuard, PermissionsGuard));
}

/**
 * Decorator to require admin or owner role.
 * Convenience wrapper for RequireRoles.
 *
 * @example
 * @RequireAdminOrOwner()
 * manageSettings() { ... }
 */
export function RequireAdminOrOwner() {
  return RequireRoles(Role.ADMIN, Role.OWNER);
}

/**
 * Decorator to require owner role only.
 *
 * @example
 * @RequireOwner()
 * deleteOrganization() { ... }
 */
export function RequireOwner() {
  return RequireRoles(Role.OWNER);
}
