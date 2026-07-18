import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { PERMISSIONS_KEY } from '@/identity/permissions/permissions.guard';
import { Permission } from '@/identity/permissions/permissions.constants';
import type { RequestUser } from '@/identity/session/types';
import { BillingController } from './billing.controller';

describe('BillingController upgrade requests', () => {
  const upgradeRequestService = { requestUpgrade: jest.fn() };
  const controller = new BillingController(
    {} as never,
    {} as never,
    upgradeRequestService as never,
    {} as never,
  );
  const user = {
    id: 'user-1',
    email: 'mup@example.com',
    activeOrganizationId: 'org-1',
  } as RequestUser;

  beforeEach(() => {
    jest.clearAllMocks();
    upgradeRequestService.requestUpgrade.mockResolvedValue({
      requested: true,
      alreadyRequested: false,
      notifiedAdmins: 1,
    });
  });

  it('requires member-level organization access', () => {
    expect(
      Reflect.getMetadata(PERMISSIONS_KEY, BillingController.prototype.requestUpgrade),
    ).toEqual([Permission.ORG_VIEW]);
  });

  it('normalizes a public tier and forwards the authenticated tenant identity', async () => {
    await controller.requestUpgrade(user, {
      targetTier: 'teams',
      feature: 'Meeting bot',
    } as never);

    expect(upgradeRequestService.requestUpgrade).toHaveBeenCalledWith('user-1', 'org-1', {
      targetTier: 'small_teams',
      feature: 'Meeting bot',
    });
  });

  it('rejects requests without an active organization', async () => {
    await expect(
      controller.requestUpgrade({ ...user, activeOrganizationId: null }, {
        targetTier: 'teams',
      } as never),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(upgradeRequestService.requestUpgrade).not.toHaveBeenCalled();
  });

  it.each([
    { targetTier: 'starter' },
    { targetTier: 'invalid' },
    { targetTier: 'teams', feature: 'x'.repeat(201) },
  ])('rejects invalid input %#', async (body) => {
    await expect(controller.requestUpgrade(user, body as never)).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(upgradeRequestService.requestUpgrade).not.toHaveBeenCalled();
  });

  it('propagates service validation errors', async () => {
    upgradeRequestService.requestUpgrade.mockRejectedValue(
      new BadRequestException('Not an upgrade'),
    );

    await expect(controller.requestUpgrade(user, { targetTier: 'teams' } as never)).rejects.toThrow(
      'Not an upgrade',
    );
  });
});
