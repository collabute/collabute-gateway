import { ImplementationPreflightService } from './implementation-preflight.service';

describe('ImplementationPreflightService.preflight', () => {
  it('collects every check instead of failing on the first error', async () => {
    const service = new ImplementationPreflightService(
      {
        db: {
          select: jest.fn().mockReturnValue({
            from: jest.fn().mockReturnValue({
              where: jest.fn().mockResolvedValue([]),
            }),
          }),
        },
      } as never,
      {
        getConnection: jest.fn().mockResolvedValue(null),
        validateStoredKey: jest.fn(),
      } as never,
      {
        getStatus: jest.fn().mockResolvedValue({ connected: false }),
        listRepos: jest.fn(),
        listBranches: jest.fn(),
      } as never,
    );

    await expect(
      service.preflight('org_1', { provider: 'cursor', repo: 'acme/web', branch: 'develop' }),
    ).resolves.toEqual({
      ok: false,
      provider: 'cursor',
      repoFullName: 'acme/web',
      branch: 'develop',
      errors: ['No cursor connection for this organization', 'GitHub App is not connected'],
    });
  });

  it('reports an invalid Cursor API key after decrypt + /v1/me', async () => {
    const service = new ImplementationPreflightService(
      { db: {} } as never,
      {
        getConnection: jest.fn().mockResolvedValue({ id: 'conn_1' }),
        validateStoredKey: jest.fn().mockResolvedValue({ valid: false }),
      } as never,
      {
        getStatus: jest.fn().mockResolvedValue({ connected: true }),
        listRepos: jest.fn().mockResolvedValue([{ fullName: 'acme/web' }]),
        listBranches: jest.fn().mockResolvedValue([{ name: 'develop' }]),
      } as never,
    );

    await expect(
      service.preflight('org_1', { provider: 'cursor', repo: 'acme/web', branch: 'develop' }),
    ).resolves.toEqual({
      ok: false,
      provider: 'cursor',
      repoFullName: 'acme/web',
      branch: 'develop',
      errors: ['Cursor API key is invalid'],
    });
  });

  it('returns ok when connection, repo, branch, and Cursor key all pass', async () => {
    const service = new ImplementationPreflightService(
      { db: {} } as never,
      {
        getConnection: jest.fn().mockResolvedValue({ id: 'conn_1' }),
        validateStoredKey: jest.fn().mockResolvedValue({ valid: true }),
      } as never,
      {
        getStatus: jest.fn().mockResolvedValue({ connected: true }),
        listRepos: jest.fn().mockResolvedValue([{ fullName: 'acme/web' }]),
        listBranches: jest.fn().mockResolvedValue([{ name: 'main' }]),
      } as never,
    );

    await expect(
      service.preflight('org_1', {
        provider: 'cursor',
        repo: 'https://github.com/acme/web.git',
        branch: 'main',
      }),
    ).resolves.toEqual({
      ok: true,
      provider: 'cursor',
      repoFullName: 'acme/web',
      branch: 'main',
      errors: [],
    });
  });
});
