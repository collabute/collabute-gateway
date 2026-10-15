import { NotFoundException } from '@nestjs/common';
import {
  agentAccessTokens,
  mcpOauthAccessTokens,
  mcpOauthGrants,
  mcpOauthRefreshTokens,
} from '@/database/schema';
import { AgentAccessService } from './agent-access.service';

interface SelectChain extends PromiseLike<unknown[]> {
  from: () => SelectChain;
  where: () => SelectChain;
  orderBy: () => Promise<unknown[]>;
  limit: () => Promise<unknown[]>;
}

function createDb(selectRows: unknown[][] = []) {
  const updatedTables: unknown[] = [];
  const updateWhere = jest.fn().mockResolvedValue(undefined);
  const db = {
    update: jest.fn((table: unknown) => {
      updatedTables.push(table);
      return { set: jest.fn(() => ({ where: updateWhere })) };
    }),
    select: jest.fn(() => {
      const rows = selectRows.shift() ?? [];
      const chain: SelectChain = {
        from: () => chain,
        where: () => chain,
        orderBy: () => Promise.resolve(rows),
        limit: () => Promise.resolve(rows),
        then: (onFulfilled, onRejected) => Promise.resolve(rows).then(onFulfilled, onRejected),
      };
      return chain;
    }),
  };
  return { db, updatedTables, updateWhere };
}

describe('AgentAccessService', () => {
  it('revokes API keys, MCP grants, access tokens and refresh tokens for a removed member', async () => {
    const { db, updatedTables } = createDb();
    const service = new AgentAccessService({ db } as never);

    await service.revokeAllForMember('user-1', 'org-1');

    expect(updatedTables).toEqual([
      agentAccessTokens,
      mcpOauthGrants,
      mcpOauthAccessTokens,
      mcpOauthRefreshTokens,
    ]);
  });

  it("refuses to revoke a connection that isn't the caller's", async () => {
    const { db, updatedTables } = createDb([[]]);
    const service = new AgentAccessService({ db } as never);

    await expect(service.revokeMcpConnection('grant-1', 'user-1', 'org-1')).rejects.toThrow(
      NotFoundException,
    );
    expect(updatedTables).toEqual([]);
  });

  it('revokes the grant and every token issued under it', async () => {
    const { db, updatedTables } = createDb([[{ id: 'grant-1', clientId: 'cursor' }]]);
    const service = new AgentAccessService({ db } as never);

    await service.revokeMcpConnection('grant-1', 'user-1', 'org-1');

    expect(updatedTables).toEqual([
      mcpOauthGrants,
      mcpOauthAccessTokens,
      mcpOauthRefreshTokens,
      mcpOauthRefreshTokens,
    ]);
  });

  it('lists only grants that can still get an access token', async () => {
    const grants = [
      {
        id: 'grant-live',
        clientId: 'cursor',
        clientName: 'Cursor',
        scopes: [],
        grantedAt: new Date(),
        lastUsedAt: null,
      },
      {
        id: 'grant-dead',
        clientId: 'claude',
        clientName: 'Claude',
        scopes: [],
        grantedAt: new Date(),
        lastUsedAt: null,
      },
    ];
    const { db } = createDb([grants, [{ grantId: 'grant-live' }], []]);
    const service = new AgentAccessService({ db } as never);

    const connections = await service.listMcpConnections('user-1', 'org-1');

    expect(connections.map((connection) => connection.id)).toEqual(['grant-live']);
  });
});
