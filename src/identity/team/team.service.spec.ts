import { Test, TestingModule } from '@nestjs/testing';
import { TeamService } from './team.service';
import { DrizzleService } from '@/database/drizzle.service';
import { ConfigService } from '@/core/config/config.service';
import { BillingService } from '@/commerce/billing/billing.service';
import { EmailService } from '@/core/email/email.service';
import { AgentAccessService } from '@/agent/agent-access/agent-access.service';

// Minimal chainable query-builder mocks. Each helper returns a *fresh* object
// per select() call so a test can queue up distinct results (via
// mockReturnValueOnce) for each call the service makes, in call order.
function selectWithLimit(rows: unknown[]) {
  const builder: Record<string, jest.Mock> = {};
  builder.from = jest.fn(() => builder);
  builder.innerJoin = jest.fn(() => builder);
  builder.where = jest.fn(() => builder);
  builder.limit = jest.fn(() => Promise.resolve(rows));
  return builder;
}

function selectWithoutLimit(rows: unknown[]) {
  const builder: Record<string, jest.Mock> = {};
  builder.from = jest.fn(() => builder);
  builder.innerJoin = jest.fn(() => builder);
  builder.where = jest.fn(() => Promise.resolve(rows));
  return builder;
}

describe('TeamService — role change & removal notifications', () => {
  let service: TeamService;

  const selectMock = jest.fn();
  const insertValuesMock = jest.fn().mockResolvedValue(undefined);
  const insertMock = jest.fn(() => ({ values: insertValuesMock }));
  const updateWhereMock = jest.fn().mockResolvedValue(undefined);
  const updateSetMock = jest.fn(() => ({ where: updateWhereMock }));
  const updateMock = jest.fn(() => ({ set: updateSetMock }));
  const deleteWhereMock = jest.fn().mockResolvedValue(undefined);
  const deleteMock = jest.fn(() => ({ where: deleteWhereMock }));

  const drizzleServiceMock = {
    db: {
      select: selectMock,
      insert: insertMock,
      update: updateMock,
      delete: deleteMock,
    },
  };

  const billingServiceMock = {
    scheduleSeatQuantitySync: jest.fn(),
  };

  const emailServiceMock = {
    sendTransactional: jest.fn().mockResolvedValue(undefined),
  };

  const agentAccessMock = {
    revokeAllForMember: jest.fn().mockResolvedValue(undefined),
  };

  const workosMembershipPage = (rows: Array<{ id: string; organizationId: string }>) => ({
    autoPagination: jest.fn().mockResolvedValue(rows),
  });

  const workosMock = {
    userManagement: {
      listOrganizationMemberships: jest.fn(),
      updateOrganizationMembership: jest.fn().mockResolvedValue(undefined),
      deleteOrganizationMembership: jest.fn().mockResolvedValue(undefined),
      revokeInvitation: jest.fn().mockResolvedValue(undefined),
    },
  };

  beforeEach(async () => {
    jest.clearAllMocks();
    emailServiceMock.sendTransactional.mockResolvedValue(undefined);
    workosMock.userManagement.listOrganizationMemberships.mockResolvedValue(
      workosMembershipPage([{ id: 'om_target', organizationId: 'org_1' }]),
    );
    workosMock.userManagement.updateOrganizationMembership.mockResolvedValue(undefined);
    workosMock.userManagement.deleteOrganizationMembership.mockResolvedValue(undefined);
    workosMock.userManagement.revokeInvitation.mockResolvedValue(undefined);

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        TeamService,
        { provide: DrizzleService, useValue: drizzleServiceMock },
        {
          provide: ConfigService,
          useValue: { get: jest.fn(() => 'test-value') },
        },
        { provide: BillingService, useValue: billingServiceMock },
        { provide: EmailService, useValue: emailServiceMock },
        { provide: AgentAccessService, useValue: agentAccessMock },
      ],
    }).compile();

    service = module.get<TeamService>(TeamService);
    (service as unknown as { workos: typeof workosMock }).workos = workosMock;
  });

  describe('updateMemberRole', () => {
    it('sends a ROLE_CHANGED transactional email to the target member (not the actor)', async () => {
      const targetMemberRow = {
        id: 'member_1',
        userId: 'target-user',
        role: 'member',
        organizationId: 'org_1',
      };
      const actorRow = { role: 'owner' };
      const listMembersRows = [
        {
          id: 'member_1',
          userId: 'target-user',
          role: 'admin',
          joinedAt: new Date(),
          name: 'Target User',
          email: 'target@example.com',
          jobTitle: null,
          image: null,
        },
      ];

      selectMock
        .mockReturnValueOnce(selectWithLimit([targetMemberRow]))
        .mockReturnValueOnce(selectWithLimit([actorRow]))
        .mockReturnValueOnce(selectWithoutLimit(listMembersRows));

      await service.updateMemberRole('actor-user', 'org_1', 'member_1', 'admin');

      expect(emailServiceMock.sendTransactional).toHaveBeenCalledTimes(1);
      const call = emailServiceMock.sendTransactional.mock.calls[0][0];
      expect(call.transactionalKind).toBe('ROLE_CHANGED');
      expect(call.userId).toBe('target-user');
      expect(call.organizationId).toBe('org_1');
      expect(call.dedupeKey).toMatch(/^transactional:role-changed:member_1:/);
      expect(call.dedupeKey).toContain(':admin:');
      expect(call.title).toContain('admin');
      expect(workosMock.userManagement.updateOrganizationMembership).toHaveBeenCalledWith(
        'om_target',
        { roleSlug: 'admin' },
      );
    });

    it('gives a promote-then-revert within the same minute distinct dedupe keys (includes the new role)', async () => {
      const actorRow = { role: 'owner' };
      const listMembersRows = [
        {
          id: 'member_1',
          userId: 'target-user',
          role: 'admin',
          joinedAt: new Date(),
          name: 'Target User',
          email: 'target@example.com',
          jobTitle: null,
          image: null,
        },
      ];

      selectMock
        .mockReturnValueOnce(selectWithLimit([{ id: 'member_1', userId: 'target-user', role: 'member', organizationId: 'org_1' }]))
        .mockReturnValueOnce(selectWithLimit([actorRow]))
        .mockReturnValueOnce(selectWithoutLimit(listMembersRows));
      await service.updateMemberRole('actor-user', 'org_1', 'member_1', 'admin');

      selectMock
        .mockReturnValueOnce(selectWithLimit([{ id: 'member_1', userId: 'target-user', role: 'admin', organizationId: 'org_1' }]))
        .mockReturnValueOnce(selectWithLimit([actorRow]))
        .mockReturnValueOnce(selectWithoutLimit(listMembersRows));
      await service.updateMemberRole('actor-user', 'org_1', 'member_1', 'member');

      const dedupeKeys = emailServiceMock.sendTransactional.mock.calls.map((call) => call[0].dedupeKey);
      expect(dedupeKeys).toHaveLength(2);
      expect(dedupeKeys[0]).not.toBe(dedupeKeys[1]);
    });

    it('does not fail the role change when the email send rejects', async () => {
      const targetMemberRow = {
        id: 'member_1',
        userId: 'target-user',
        role: 'member',
        organizationId: 'org_1',
      };
      const actorRow = { role: 'owner' };
      const listMembersRows = [
        {
          id: 'member_1',
          userId: 'target-user',
          role: 'admin',
          joinedAt: new Date(),
          name: 'Target User',
          email: 'target@example.com',
          jobTitle: null,
          image: null,
        },
      ];

      selectMock
        .mockReturnValueOnce(selectWithLimit([targetMemberRow]))
        .mockReturnValueOnce(selectWithLimit([actorRow]))
        .mockReturnValueOnce(selectWithoutLimit(listMembersRows));
      emailServiceMock.sendTransactional.mockRejectedValueOnce(new Error('resend down'));

      await expect(
        service.updateMemberRole('actor-user', 'org_1', 'member_1', 'admin'),
      ).resolves.toBeDefined();
    });
  });

  describe('removeMember', () => {
    it('sends a MEMBER_REMOVED transactional email to the target member (not the actor)', async () => {
      const targetMemberRow = {
        id: 'member_1',
        userId: 'target-user',
        role: 'member',
      };
      const actorRow = { role: 'owner' };

      selectMock
        .mockReturnValueOnce(selectWithLimit([targetMemberRow]))
        .mockReturnValueOnce(selectWithLimit([actorRow]));

      await service.removeMember('actor-user', 'org_1', 'member_1');

      expect(emailServiceMock.sendTransactional).toHaveBeenCalledTimes(1);
      const call = emailServiceMock.sendTransactional.mock.calls[0][0];
      expect(call.transactionalKind).toBe('MEMBER_REMOVED');
      expect(call.userId).toBe('target-user');
      expect(call.organizationId).toBe('org_1');
      expect(call.dedupeKey).toMatch(/^transactional:member-removed:member_1:/);
      expect(billingServiceMock.scheduleSeatQuantitySync).toHaveBeenCalledWith('org_1');
      expect(agentAccessMock.revokeAllForMember).toHaveBeenCalledWith('target-user', 'org_1');
      expect(workosMock.userManagement.deleteOrganizationMembership).toHaveBeenCalledWith(
        'om_target',
      );
      expect(workosMock.userManagement.deleteOrganizationMembership).not.toHaveBeenCalledWith(
        'member_1',
      );
    });

    it('keeps the local member when WorkOS deletion fails', async () => {
      const targetMemberRow = {
        id: 'member_1',
        userId: 'target-user',
        role: 'member',
      };
      const actorRow = { role: 'owner' };

      selectMock
        .mockReturnValueOnce(selectWithLimit([targetMemberRow]))
        .mockReturnValueOnce(selectWithLimit([actorRow]));
      workosMock.userManagement.deleteOrganizationMembership.mockRejectedValueOnce(
        new Error('workos unavailable'),
      );

      await expect(service.removeMember('actor-user', 'org_1', 'member_1')).rejects.toThrow(
        'workos unavailable',
      );

      expect(deleteMock).not.toHaveBeenCalled();
      expect(agentAccessMock.revokeAllForMember).not.toHaveBeenCalled();
      expect(billingServiceMock.scheduleSeatQuantitySync).not.toHaveBeenCalled();
    });

    it('deletes the linked WorkOS membership when the local user id is not the WorkOS user id', async () => {
      const targetMemberRow = {
        id: 'member_1',
        userId: 'local-user',
        role: 'member',
      };
      const actorRow = { role: 'owner' };

      selectMock
        .mockReturnValueOnce(selectWithLimit([targetMemberRow]))
        .mockReturnValueOnce(selectWithLimit([actorRow]))
        .mockReturnValueOnce(selectWithoutLimit([{ accountId: 'user_workos' }]));
      workosMock.userManagement.listOrganizationMemberships
        .mockResolvedValueOnce(workosMembershipPage([]))
        .mockResolvedValueOnce(
          workosMembershipPage([{ id: 'om_linked', organizationId: 'org_1' }]),
        );

      await service.removeMember('actor-user', 'org_1', 'member_1');

      expect(workosMock.userManagement.listOrganizationMemberships).toHaveBeenNthCalledWith(1, {
        userId: 'local-user',
        organizationId: 'org_1',
        statuses: ['active', 'inactive', 'pending'],
      });
      expect(workosMock.userManagement.listOrganizationMemberships).toHaveBeenNthCalledWith(2, {
        userId: 'user_workos',
        organizationId: 'org_1',
        statuses: ['active', 'inactive', 'pending'],
      });
      expect(workosMock.userManagement.deleteOrganizationMembership).toHaveBeenCalledWith(
        'om_linked',
      );
    });

    it('does not fail the removal when the email send rejects', async () => {
      const targetMemberRow = {
        id: 'member_1',
        userId: 'target-user',
        role: 'member',
      };
      const actorRow = { role: 'owner' };

      selectMock
        .mockReturnValueOnce(selectWithLimit([targetMemberRow]))
        .mockReturnValueOnce(selectWithLimit([actorRow]));
      emailServiceMock.sendTransactional.mockRejectedValueOnce(new Error('resend down'));

      await expect(
        service.removeMember('actor-user', 'org_1', 'member_1'),
      ).resolves.toBeUndefined();

      expect(deleteMock).toHaveBeenCalled();
    });
  });

  describe('listInvitations', () => {
    it('hides pending invites whose email is already a member', async () => {
      selectMock
        .mockReturnValueOnce(
          selectWithoutLimit([
            {
              id: 'inv_member',
              email: 'zara@example.com',
              role: 'member',
              status: 'pending',
              expiresAt: new Date(),
              createdAt: new Date(),
              inviterName: 'Astha',
            },
            {
              id: 'inv_open',
              email: 'james@example.com',
              role: 'member',
              status: 'pending',
              expiresAt: new Date(),
              createdAt: new Date(),
              inviterName: 'Astha',
            },
          ]),
        )
        .mockReturnValueOnce(selectWithoutLimit([{ email: 'zara@example.com' }]));

      const result = await service.listInvitations('org_1');

      expect(result).toHaveLength(1);
      expect(result[0]?.email).toBe('james@example.com');
    });
  });

  describe('revokeInvitation', () => {
    const pendingInvite = {
      id: 'invitation_1',
      organizationId: 'org_1',
      email: 'mostafa@example.com',
      status: 'pending',
    };

    it('marks the local invitation revoked when WorkOS revoke succeeds', async () => {
      selectMock.mockReturnValueOnce(selectWithLimit([pendingInvite]));

      await service.revokeInvitation('actor-user', 'invitation_1', 'org_1');

      expect(workosMock.userManagement.revokeInvitation).toHaveBeenCalledWith('invitation_1');
      expect(updateSetMock).toHaveBeenCalledWith({ status: 'revoked' });
      expect(billingServiceMock.scheduleSeatQuantitySync).toHaveBeenCalledWith('org_1');
    });

    it('marks the local invitation revoked when WorkOS says the invite is not pending', async () => {
      selectMock.mockReturnValueOnce(selectWithLimit([pendingInvite]));
      workosMock.userManagement.revokeInvitation.mockRejectedValueOnce(
        new Error('Invite is not pending.'),
      );

      await service.revokeInvitation('actor-user', 'invitation_1', 'org_1');

      expect(updateSetMock).toHaveBeenCalledWith({ status: 'revoked' });
      expect(insertMock).toHaveBeenCalled();
    });

    it('does not update local status when WorkOS revoke fails for another reason', async () => {
      selectMock.mockReturnValueOnce(selectWithLimit([pendingInvite]));
      workosMock.userManagement.revokeInvitation.mockRejectedValueOnce(new Error('rate limited'));

      await expect(
        service.revokeInvitation('actor-user', 'invitation_1', 'org_1'),
      ).rejects.toThrow('rate limited');

      expect(updateMock).not.toHaveBeenCalled();
    });
  });
});
