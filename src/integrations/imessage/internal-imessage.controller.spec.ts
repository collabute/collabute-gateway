import { BadRequestException, HttpException } from '@nestjs/common';
import { PUBLIC_KEY } from '@/core/common/decorators/public.decorator';
import type { ConfigService } from '@/core/config/config.service';
import type { ImessageService } from './imessage.service';
import { InternalImessageController } from './internal-imessage.controller';

const KEY = 'internal-service-key-at-least-32-chars';

function createController(internalServiceKey: string | undefined = KEY) {
  const configService = {
    get: jest.fn((key: string) =>
      key === 'INTERNAL_SERVICE_KEY' ? internalServiceKey : undefined,
    ),
  } as unknown as ConfigService;
  const imessageService = {
    getInternalStatus: jest.fn().mockResolvedValue({ configured: false }),
    sendDirectMessageToUser: jest.fn().mockResolvedValue({
      delivered: false,
      reason: 'integration_not_configured',
    }),
  };
  const controller = new InternalImessageController(
    configService,
    imessageService as unknown as ImessageService,
  );
  return { controller, imessageService };
}

function expectUnauthorized(promise: Promise<unknown>) {
  return expect(promise).rejects.toMatchObject({
    constructor: HttpException,
    status: 401,
  });
}

describe('InternalImessageController', () => {
  it('is public to the session guard and checks the internal key itself', () => {
    expect(Reflect.getMetadata(PUBLIC_KEY, InternalImessageController)).toBe(true);
  });

  describe('authentication', () => {
    it('accepts the gateway x-internal-key header', async () => {
      const { controller, imessageService } = createController();

      await controller.getStatus(KEY, undefined, 'org_1', 'user_1');

      expect(imessageService.getInternalStatus).toHaveBeenCalledWith('org_1', 'user_1');
    });

    it('accepts the communication service x-internal-service-key header', async () => {
      const { controller, imessageService } = createController();

      await controller.getStatus(undefined, KEY, 'org_1', 'user_1');

      expect(imessageService.getInternalStatus).toHaveBeenCalledWith('org_1', 'user_1');
    });

    it('rejects a wrong key', async () => {
      const { controller, imessageService } = createController();

      await expectUnauthorized(controller.getStatus('wrong', undefined, 'org_1'));
      await expectUnauthorized(
        controller.sendDirectMessage(undefined, 'wrong', 'org_1', { text: 'hi', userId: 'u' }),
      );
      expect(imessageService.getInternalStatus).not.toHaveBeenCalled();
      expect(imessageService.sendDirectMessageToUser).not.toHaveBeenCalled();
    });

    it.each([
      ['shorter', KEY.slice(0, -1)],
      ['longer', `${KEY}x`],
      ['same-length', 'x'.repeat(KEY.length)],
    ])('rejects a %s wrong key on either header', async (_label, key) => {
      const { controller, imessageService } = createController();

      await expectUnauthorized(controller.getStatus(key, undefined, 'org_1'));
      await expectUnauthorized(controller.getStatus(undefined, key, 'org_1'));
      expect(imessageService.getInternalStatus).not.toHaveBeenCalled();
    });

    describe('when both headers are sent with different values', () => {
      it('rejects a wrong x-internal-key even if x-internal-service-key is right', async () => {
        const { controller, imessageService } = createController();

        await expectUnauthorized(controller.getStatus('wrong', KEY, 'org_1'));
        await expectUnauthorized(
          controller.sendDirectMessage('wrong', KEY, 'org_1', { text: 'hi', userId: 'u' }),
        );
        expect(imessageService.getInternalStatus).not.toHaveBeenCalled();
        expect(imessageService.sendDirectMessageToUser).not.toHaveBeenCalled();
      });

      it('accepts a right x-internal-key even if x-internal-service-key is wrong', async () => {
        const { controller, imessageService } = createController();

        await controller.getStatus(KEY, 'wrong', 'org_1');
        await controller.sendDirectMessage(KEY, 'wrong', 'org_1', { text: 'hi', userId: 'u' });

        expect(imessageService.getInternalStatus).toHaveBeenCalledWith('org_1', undefined);
        expect(imessageService.sendDirectMessageToUser).toHaveBeenCalledWith(
          'org_1',
          'u',
          'hi',
          'manual',
        );
      });
    });

    it('rejects a missing key', async () => {
      const { controller } = createController();

      await expectUnauthorized(controller.getStatus(undefined, undefined, 'org_1'));
    });

    it('rejects every call when INTERNAL_SERVICE_KEY is not configured', async () => {
      const { controller } = createController(undefined);

      await expectUnauthorized(controller.getStatus(undefined, undefined, 'org_1'));
      await expectUnauthorized(controller.getStatus('', '', 'org_1'));
    });
  });

  describe('GET status', () => {
    it('requires the organization header', async () => {
      const { controller } = createController();

      await expect(controller.getStatus(KEY, undefined, undefined, 'user_1')).rejects.toThrow(
        new BadRequestException('x-organization-id header is required'),
      );
    });

    it('returns the organization summary when no user is given', async () => {
      const { controller, imessageService } = createController();

      await expect(controller.getStatus(KEY, undefined, 'org_1')).resolves.toEqual({
        configured: false,
      });
      expect(imessageService.getInternalStatus).toHaveBeenCalledWith('org_1', undefined);
    });
  });

  describe('POST dm', () => {
    it('trims the text and defaults the reason to manual', async () => {
      const { controller, imessageService } = createController();

      await expect(
        controller.sendDirectMessage(undefined, KEY, 'org_1', {
          text: '  Your prep notes  ',
          userId: 'user_1',
        }),
      ).resolves.toEqual({ delivered: false, reason: 'integration_not_configured' });

      expect(imessageService.sendDirectMessageToUser).toHaveBeenCalledWith(
        'org_1',
        'user_1',
        'Your prep notes',
        'manual',
      );
    });

    it('passes the schedule_run reason through', async () => {
      const { controller, imessageService } = createController();

      await controller.sendDirectMessage(undefined, KEY, 'org_1', {
        reason: 'schedule_run',
        text: 'Your schedule ran',
        userId: 'user_1',
      });

      expect(imessageService.sendDirectMessageToUser).toHaveBeenCalledWith(
        'org_1',
        'user_1',
        'Your schedule ran',
        'schedule_run',
      );
    });

    it.each([
      [{ text: 'hi' }, 'userId is required'],
      [{ text: 'hi', userId: 42 }, 'userId is required'],
      [{ userId: 'user_1' }, 'text is required'],
      [{ text: '   ', userId: 'user_1' }, 'text is required'],
    ])('rejects %j', async (body, message) => {
      const { controller, imessageService } = createController();

      await expect(
        controller.sendDirectMessage(KEY, undefined, 'org_1', body as never),
      ).rejects.toThrow(new BadRequestException(message));
      expect(imessageService.sendDirectMessageToUser).not.toHaveBeenCalled();
    });

    it('requires the organization header', async () => {
      const { controller } = createController();

      await expect(
        controller.sendDirectMessage(KEY, undefined, undefined, { text: 'hi', userId: 'user_1' }),
      ).rejects.toThrow(new BadRequestException('x-organization-id header is required'));
    });
  });
});
