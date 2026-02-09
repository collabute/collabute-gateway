import { Controller, All, Req, Res, Inject, Logger } from '@nestjs/common';
import type { Request, Response } from 'express';
import { v4 as uuidv4 } from 'uuid';
import { BACKEND_PROXY, type IBackendProxy } from '@/proxy/interfaces/backend-proxy.interface';
import type { RequestUser } from '@/session/types';

@Controller()
export class GatewayController {
  private readonly logger = new Logger(GatewayController.name);

  constructor(
    @Inject(BACKEND_PROXY)
    private readonly backendProxy: IBackendProxy,
  ) {}

  @All('*')
  async handleRequest(@Req() request: Request, @Res() response: Response): Promise<void> {
    const requestId = (request.headers['x-request-id'] as string) || uuidv4();
    const user = request.user as RequestUser | undefined;

    await this.backendProxy.proxyRequest({
      request,
      response,
      requestId,
      userId: user?.id,
      organizationId: user?.activeOrganizationId ?? undefined,
      userEmail: user?.email,
      userName: user?.name ?? undefined,
      userRole: user?.membership?.role,
      userPermissions: user?.permissions ? [...user.permissions].join(',') : undefined,
    });
  }
}
