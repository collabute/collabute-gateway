import {
  AGENT_TOKEN_SCOPES,
  AgentTokensService,
  DEFAULT_AGENT_TOKEN_SCOPES,
  EXPLICIT_ONLY_AGENT_TOKEN_SCOPES,
} from './agent-tokens.service';

function createService() {
  const inserted: Array<Record<string, unknown>> = [];
  const drizzle = {
    db: {
      insert: () => ({
        values: (values: Record<string, unknown>) => {
          inserted.push(values);
          return {
            returning: async () => [
              {
                id: 'tok_1',
                createdAt: new Date(),
                lastUsedAt: null,
                revokedAt: null,
                ...values,
              },
            ],
          };
        },
      }),
    },
  };
  return { service: new AgentTokensService(drizzle as never), inserted };
}

describe('AgentTokensService default scopes', () => {
  it('never grants connector write scopes by default', () => {
    expect(EXPLICIT_ONLY_AGENT_TOKEN_SCOPES).toContain('linear:write');
    expect(EXPLICIT_ONLY_AGENT_TOKEN_SCOPES).toContain('memory:write');
    expect(DEFAULT_AGENT_TOKEN_SCOPES).not.toContain('memory:write');
    expect(DEFAULT_AGENT_TOKEN_SCOPES).toContain('memory:read');
    expect(DEFAULT_AGENT_TOKEN_SCOPES).not.toContain('linear:write');
    expect(DEFAULT_AGENT_TOKEN_SCOPES).toContain('linear:read');
    // Everything else stays a default.
    expect([...DEFAULT_AGENT_TOKEN_SCOPES, ...EXPLICIT_ONLY_AGENT_TOKEN_SCOPES].sort()).toEqual(
      [...AGENT_TOKEN_SCOPES].sort(),
    );
  });

  it('creates a PAT without scopes with the default scopes only', async () => {
    const { service, inserted } = createService();

    const created = await service.createToken('usr_1', 'org_1', { name: 'Cursor' });

    expect(inserted[0].scopes).toEqual([...DEFAULT_AGENT_TOKEN_SCOPES]);
    expect(created.metadata.scopes).not.toContain('linear:write');
  });

  it('grants linear:write when it is asked for by name', async () => {
    const { service, inserted } = createService();

    await service.createToken('usr_1', 'org_1', {
      name: 'Flow',
      scopes: ['linear:read', 'linear:write'],
    });

    expect(inserted[0].scopes).toEqual(['linear:read', 'linear:write']);
  });
});
