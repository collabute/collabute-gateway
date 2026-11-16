import { AccountDeletionService } from './account-deletion.service';

function selectResolvingAt(method: 'where' | 'limit', rows: unknown[]) {
  const builder: Record<string, jest.Mock> = {};
  builder.from = jest.fn(() => builder);
  builder.where = jest.fn(() => (method === 'where' ? Promise.resolve(rows) : builder));
  builder.limit = jest.fn(() => Promise.resolve(rows));
  return builder;
}

describe('AccountDeletionService', () => {
  const order: string[] = [];
  const txExecute = jest.fn().mockResolvedValue({ rows: [] });
  const txDeleteWhere = jest.fn().mockResolvedValue(undefined);
  const tx = { execute: txExecute, delete: jest.fn(() => ({ where: txDeleteWhere })) };
  const db = {
    select: jest.fn(),
    transaction: jest.fn(async (cb: (t: typeof tx) => Promise<void>) => {
      await cb(tx);
      order.push('commit');
    }),
  };
  const billing = { cancelSubscriptionsForAccountDeletion: jest.fn().mockResolvedValue(undefined) };
  const team = { transferOwnershipFromDeletedOwner: jest.fn().mockResolvedValue(undefined) };
  const workos = {
    organizations: { deleteOrganization: jest.fn(async () => void order.push('workos:org')) },
    userManagement: { deleteUser: jest.fn(async () => void order.push('workos:user')) },
  };
  let service: AccountDeletionService;

  beforeEach(() => {
    jest.clearAllMocks();
    order.length = 0;
    service = new AccountDeletionService(
      { db } as never,
      { get: () => 'sk_test' } as never,
      billing as never,
      team as never,
    );
    (service as unknown as { workos: typeof workos }).workos = workos;
    db.select
      .mockReturnValueOnce(
        selectResolvingAt('where', [{ organizationId: 'org_solo' }, { organizationId: 'org_team' }]),
      )
      .mockReturnValueOnce(selectResolvingAt('limit', []))
      .mockReturnValueOnce(selectResolvingAt('limit', [{ id: 'member_teammate' }]))
      .mockReturnValueOnce(selectResolvingAt('where', [{ id: 'user_linked' }]));
  });

  it('deletes solo organizations, hands shared ones over, then removes the WorkOS identities', async () => {
    await service.deleteAccount('user_me');

    expect(team.transferOwnershipFromDeletedOwner).toHaveBeenCalledTimes(1);
    expect(team.transferOwnershipFromDeletedOwner).toHaveBeenCalledWith('org_team', 'user_me');
    expect(billing.cancelSubscriptionsForAccountDeletion).toHaveBeenCalledWith('user_me', ['org_solo']);
    expect(workos.organizations.deleteOrganization).toHaveBeenCalledWith('org_solo');
    expect(workos.userManagement.deleteUser.mock.calls.map(([id]) => id).sort()).toEqual([
      'user_linked',
      'user_me',
    ]);
    expect(order).toEqual(['commit', 'workos:org', 'workos:user', 'workos:user']);
  });

  it('leaves WorkOS alone when the database delete fails', async () => {
    txExecute.mockRejectedValueOnce(new Error('fk violation'));

    await expect(service.deleteAccount('user_me')).rejects.toThrow('fk violation');
    expect(workos.organizations.deleteOrganization).not.toHaveBeenCalled();
    expect(workos.userManagement.deleteUser).not.toHaveBeenCalled();
  });
});
