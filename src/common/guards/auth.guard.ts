import {
  Injectable,
  CanActivate,
  ExecutionContext,
  UnauthorizedException,
  Inject,
  Logger,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import { SessionExtractionService } from '@/session/services/session-extraction.service';
import {
  SESSION_VALIDATOR,
  SESSION_ENRICHER,
  type ISessionValidator,
  type ISessionEnricher,
} from '@/session/interfaces/session-validator.interface';
import { ROUTE_REGISTRY, type IRouteRegistry } from '@/routing/interfaces/route-registry.interface';
import { PUBLIC_KEY } from '../decorators/public.decorator';
import { ConfigService } from '@/config/config.service';
import type { RequestUser } from '@/session/types';

@Injectable()
export class AuthGuard implements CanActivate {
  private readonly logger = new Logger(AuthGuard.name);

  constructor(
    private readonly reflector: Reflector,
    private readonly sessionExtraction: SessionExtractionService,
    private readonly configService: ConfigService,
    @Inject(SESSION_VALIDATOR)
    private readonly sessionValidator: ISessionValidator,
    @Inject(SESSION_ENRICHER)
    private readonly sessionEnricher: ISessionEnricher,
    @Inject(ROUTE_REGISTRY)
    private readonly routeRegistry: IRouteRegistry,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);

    const request = context.switchToHttp().getRequest<Request>();
    const isPublicRoute = this.routeRegistry.isPublicRoute(request.path);

    this.logger.debug(
      `AuthGuard check: path=${request.path}, isPublicDecorator=${isPublic}, isPublicRoute=${isPublicRoute}`,
    );

    if (isPublic || isPublicRoute) {
      return true;
    }

    // Check for internal service-to-service authentication
    // This allows other microservices to call gateway endpoints without a session token
    const internalKey = request.headers['x-internal-key'] as string | undefined;
    const expectedKey = this.configService.get('INTERNAL_SERVICE_KEY');

    if (internalKey && expectedKey && internalKey === expectedKey) {
      const userId = request.headers['x-user-id'] as string | undefined;
      const organizationId = request.headers['x-organization-id'] as string | undefined;

      if (userId && organizationId) {
        this.logger.debug(`Internal service auth for user ${userId}, org ${organizationId}`);

        // Build minimal user context from headers (trusted internal service call)
        const email = (request.headers['x-user-email'] as string | undefined) ?? '';
        const name = (request.headers['x-user-name'] as string | undefined) ?? null;
        request.user = {
          id: userId,
          activeOrganizationId: organizationId,
          email,
          name,
        } as RequestUser;
        return true;
      }
    }

    const extraction = this.sessionExtraction.extractSessionTokenWithSource(request);

    if (!extraction) {
      throw new UnauthorizedException('No session provided');
    }

    const sessionToken = extraction.token;
    this.logger.debug(`Session token source: ${extraction.source} for path=${request.path}`);

    const sessionUser = await this.sessionValidator.validateSession(sessionToken);

    if (!sessionUser) {
      throw new UnauthorizedException('Invalid or expired session');
    }

    const enrichedUser = await this.sessionEnricher.enrichUser(sessionUser);

    if (!enrichedUser) {
      throw new UnauthorizedException('User not found');
    }

    request.user = enrichedUser;

    return true;
  }
}
