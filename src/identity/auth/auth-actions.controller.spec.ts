import { Test, TestingModule } from '@nestjs/testing';
import { AuthActionsController } from './auth-actions.controller';
import { ConfigService } from '@/core/config/config.service';
import { EmailDomainService } from './email-domain.service';
import { PosthogAnalyticsService } from '@/intelligence/ai';
import { GATEWAY_ANALYTICS_EVENTS } from '@/intelligence/analytics/collabute-analytics';

describe('AuthActionsController', () => {
  let controller: AuthActionsController;

  const configServiceMock = {
    get: jest.fn((key: string) => {
      if (key === 'WORKOS_API_KEY') return 'test-api-key';
      if (key === 'WORKOS_ACTIONS_SECRET') return 'test-actions-secret';
      return '';
    }),
  };

  const emailDomainServiceMock = {
    isBlockedDomain: jest.fn(),
  };

  const analyticsMock = {
    isEnabled: jest.fn().mockReturnValue(true),
    capture: jest.fn(),
  };

  beforeEach(async () => {
    jest.clearAllMocks();

    const module: TestingModule = await Test.createTestingModule({
      controllers: [AuthActionsController],
      providers: [
        { provide: ConfigService, useValue: configServiceMock },
        { provide: EmailDomainService, useValue: emailDomainServiceMock },
        { provide: PosthogAnalyticsService, useValue: analyticsMock },
      ],
    }).compile();

    controller = module.get<AuthActionsController>(AuthActionsController);
    (controller as unknown as { workos: unknown }).workos = {
      actions: {
        constructAction: jest.fn(),
        signResponse: jest.fn().mockImplementation((payload: unknown) => payload),
      },
    };
  });

  it('tracks signup started for allowed user registrations', async () => {
    const constructActionMock = (
      controller as unknown as {
        workos: { actions: { constructAction: jest.Mock } };
      }
    ).workos.actions.constructAction;
    constructActionMock.mockResolvedValue({
      object: 'user_registration_action_context',
      userData: { email: 'teammate@acme.com' },
    });
    emailDomainServiceMock.isBlockedDomain.mockReturnValue(false);

    const result = await controller.handleAction(
      {
        rawBody: Buffer.from(JSON.stringify({ some: 'payload' })),
      } as never,
      'signature',
    );

    expect(result).toEqual({
      type: 'user_registration',
      verdict: 'Allow',
    });
    expect(analyticsMock.capture).toHaveBeenCalledWith(
      expect.objectContaining({
        event: GATEWAY_ANALYTICS_EVENTS.SIGNUP_STARTED_EMAIL,
        distinctId: 'teammate@acme.com',
        properties: expect.objectContaining({
          email: 'teammate@acme.com',
          emailDomain: 'acme.com',
        }),
      }),
    );
    expect(analyticsMock.capture).toHaveBeenCalledTimes(1);
  });

  it('tracks signup invalid email failure for denied user registrations', async () => {
    const constructActionMock = (
      controller as unknown as {
        workos: { actions: { constructAction: jest.Mock } };
      }
    ).workos.actions.constructAction;
    constructActionMock.mockResolvedValue({
      object: 'user_registration_action_context',
      userData: { email: 'person@gmail.com' },
    });
    emailDomainServiceMock.isBlockedDomain.mockReturnValue(true);

    const result = await controller.handleAction(
      {
        rawBody: Buffer.from(JSON.stringify({ some: 'payload' })),
      } as never,
      'signature',
    );

    expect(result).toEqual({
      type: 'user_registration',
      verdict: 'Deny',
      errorMessage: 'Please use your work email address.',
    });
    expect(analyticsMock.capture).toHaveBeenCalledWith(
      expect.objectContaining({
        event: GATEWAY_ANALYTICS_EVENTS.SIGNUP_STARTED_EMAIL,
      }),
    );
    expect(analyticsMock.capture).toHaveBeenCalledWith(
      expect.objectContaining({
        event: GATEWAY_ANALYTICS_EVENTS.SIGNUP_FAILED_INVALID_EMAIL,
        distinctId: 'person@gmail.com',
        properties: expect.objectContaining({
          email: 'person@gmail.com',
          emailDomain: 'gmail.com',
          reason: 'blocked_domain',
        }),
      }),
    );
    expect(analyticsMock.capture).toHaveBeenCalledTimes(2);
  });

  it('does not emit signup analytics for authentication actions', async () => {
    const constructActionMock = (
      controller as unknown as {
        workos: { actions: { constructAction: jest.Mock } };
      }
    ).workos.actions.constructAction;
    constructActionMock.mockResolvedValue({
      object: 'authentication_action_context',
      user: { email: 'existing@acme.com' },
    });
    emailDomainServiceMock.isBlockedDomain.mockReturnValue(false);

    const result = await controller.handleAction(
      {
        rawBody: Buffer.from(JSON.stringify({ some: 'payload' })),
      } as never,
      'signature',
    );

    expect(result).toEqual({
      type: 'authentication',
      verdict: 'Allow',
    });
    expect(analyticsMock.capture).not.toHaveBeenCalled();
  });
});
