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

@Injectable()
export class AuthGuard implements CanActivate {
  private readonly logger = new Logger(AuthGuard.name);

  constructor(
    private readonly reflector: Reflector,
    private readonly sessionExtraction: SessionExtractionService,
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

    const sessionToken = this.sessionExtraction.extractSessionToken(request);

    if (!sessionToken) {
      throw new UnauthorizedException('No session provided');
    }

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
