import {
  BadRequestException,
  Controller,
  Headers,
  HttpCode,
  HttpStatus,
  Logger,
  Post,
  Req,
} from '@nestjs/common';
import type { Request } from 'express';
import { WorkOS } from '@workos-inc/node';
import { PosthogAnalyticsService } from '@/intelligence/ai';
import {
  GATEWAY_ANALYTICS_EVENTS,
  trackGatewayEvent,
} from '@/intelligence/analytics/collabute-analytics';
import { Public } from '@/core/common/decorators/public.decorator';
import { ConfigService } from '@/core/config/config.service';
import { EmailDomainService } from './email-domain.service';

interface RawBodyRequest extends Request {
  rawBody?: Buffer;
}

type ActionType = 'authentication' | 'user_registration';

@Controller('api/auth/actions')
export class AuthActionsController {
  private readonly logger = new Logger(AuthActionsController.name);
  private readonly workos: WorkOS;
  private readonly actionsSecret: string;

  constructor(
    private readonly configService: ConfigService,
    private readonly emailDomainService: EmailDomainService,
    private readonly analytics: PosthogAnalyticsService,
  ) {
    this.workos = new WorkOS(this.configService.get('WORKOS_API_KEY'));
    this.actionsSecret = this.configService.get('WORKOS_ACTIONS_SECRET');
  }

  @Post()
  @Public()
  @HttpCode(HttpStatus.OK)
  async handleAction(
    @Req() request: RawBodyRequest,
    @Headers('workos-signature') signatureHeader?: string,
  ) {
    const rawPayload = request.rawBody?.toString('utf8');
    if (!rawPayload) {
      throw new BadRequestException('Missing raw action body');
    }
    if (!signatureHeader) {
      throw new BadRequestException('Missing WorkOS signature header');
    }

    let parsedPayload: unknown;
    try {
      parsedPayload = JSON.parse(rawPayload) as unknown;
    } catch {
      throw new BadRequestException('Invalid action payload');
    }

    const action = await this.workos.actions.constructAction({
      payload: parsedPayload,
      sigHeader: signatureHeader,
      secret: this.actionsSecret,
    });

    const { type, email } = this.resolveActionSubject(action);
    const blocked = this.emailDomainService.isBlockedDomain(email);
    const normalizedEmail = email.trim().toLowerCase();
    const emailDomain = normalizedEmail.includes('@') ? normalizedEmail.split('@').pop() : undefined;

    this.logger.log(`[AuthActions] ${type} for ${email} => ${blocked ? 'DENY' : 'ALLOW'}`);

    if (type === 'user_registration') {
      trackGatewayEvent(this.analytics, {
        event: GATEWAY_ANALYTICS_EVENTS.SIGNUP_STARTED_EMAIL,
        distinctId: normalizedEmail,
        properties: {
          email: normalizedEmail,
          emailDomain,
          source: 'workos_auth_action',
        },
      });
    }

    if (blocked) {
      if (type === 'user_registration') {
        trackGatewayEvent(this.analytics, {
          event: GATEWAY_ANALYTICS_EVENTS.SIGNUP_FAILED_INVALID_EMAIL,
          distinctId: normalizedEmail,
          properties: {
            email: normalizedEmail,
            emailDomain,
            source: 'workos_auth_action',
            reason: this.isMalformedEmail(normalizedEmail) ? 'invalid_email_format' : 'blocked_domain',
          },
        });
      }

      return this.workos.actions.signResponse(
        {
          type,
          verdict: 'Deny',
          errorMessage: 'Please use your work email address.',
        },
        this.actionsSecret,
      );
    }

    return this.workos.actions.signResponse(
      {
        type,
        verdict: 'Allow',
      },
      this.actionsSecret,
    );
  }

  private resolveActionSubject(action: {
    object: string;
    user?: { email: string };
    userData?: { email: string };
  }): { type: ActionType; email: string } {
    if (action.object === 'authentication_action_context' && action.user?.email) {
      return { type: 'authentication', email: action.user.email };
    }
    if (action.object === 'user_registration_action_context' && action.userData?.email) {
      return { type: 'user_registration', email: action.userData.email };
    }

    throw new BadRequestException('Unsupported action context payload');
  }

  private isMalformedEmail(email: string): boolean {
    const atIndex = email.lastIndexOf('@');
    return atIndex <= 0 || atIndex === email.length - 1;
  }
}
