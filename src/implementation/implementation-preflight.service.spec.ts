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
        validateStoredKey: jest.fn().mockResolvedValue({ valid: false, rejected: true }),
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

  it('checks the stored key for Devin too', async () => {
    const validateStoredKey = jest.fn().mockResolvedValue({ valid: false, rejected: true });
    const service = new ImplementationPreflightService(
      { db: {} } as never,
      {
        getConnection: jest.fn().mockResolvedValue({ id: 'conn_1' }),
        validateStoredKey,
      } as never,
      {
        getStatus: jest.fn().mockResolvedValue({ connected: true }),
        listRepos: jest.fn().mockResolvedValue([{ fullName: 'acme/web' }]),
        listBranches: jest.fn().mockResolvedValue([{ name: 'develop' }]),
      } as never,
    );

    await expect(
      service.preflight('org_1', { provider: 'devin', repo: 'acme/web', branch: 'develop' }),
    ).resolves.toEqual(
      expect.objectContaining({ ok: false, provider: 'devin', errors: ['Devin API key is invalid'] }),
    );
    expect(validateStoredKey).toHaveBeenCalledWith('org_1', 'devin');
  });

  it('defaults to a healthy connection over a rejected default', async () => {
    const service = new ImplementationPreflightService(
      {
        db: {
          select: jest.fn().mockReturnValue({
            from: jest.fn().mockReturnValue({
              where: jest.fn().mockResolvedValue([
                {
                  provider: 'devin',
                  isDefault: true,
                  validatedAt: new Date(),
                  lastError: 'Devin rejected this API key (401). Replace it in Integrations.',
                },
                { provider: 'tembo', isDefault: false, validatedAt: new Date(), lastError: null },
              ]),
            }),
          }),
        },
      } as never,
      {
        getConnection: jest.fn().mockResolvedValue({ id: 'conn_1' }),
        validateStoredKey: jest.fn().mockResolvedValue({ valid: true }),
      } as never,
      {
        getStatus: jest.fn().mockResolvedValue({ connected: true }),
        listRepos: jest.fn().mockResolvedValue([{ fullName: 'acme/web' }]),
        listBranches: jest.fn().mockResolvedValue([{ name: 'develop' }]),
      } as never,
    );

    await expect(
      service.preflight('org_1', { repo: 'acme/web', branch: 'develop' }),
    ).resolves.toEqual(expect.objectContaining({ ok: true, provider: 'tembo' }));
  });

  it('does not call a key invalid when the vendor is down or rate limiting', async () => {
    const service = new ImplementationPreflightService(
      { db: {} } as never,
      {
        getConnection: jest.fn().mockResolvedValue({ id: 'conn_1' }),
        validateStoredKey: jest.fn().mockResolvedValue({
          valid: false,
          rejected: false,
          error: 'Could not verify the Tembo API key: Tembo returned 503. Try again shortly.',
        }),
      } as never,
      {
        getStatus: jest.fn().mockResolvedValue({ connected: true }),
        listRepos: jest.fn().mockResolvedValue([{ fullName: 'acme/web' }]),
        listBranches: jest.fn().mockResolvedValue([{ name: 'develop' }]),
      } as never,
    );

    await expect(
      service.preflight('org_1', { provider: 'tembo', repo: 'acme/web', branch: 'develop' }),
    ).resolves.toEqual(
      expect.objectContaining({
        errors: ['Could not verify the Tembo API key. Try again shortly.'],
      }),
    );
  });

  it('only defaults to agents the caller may use', async () => {
    const service = new ImplementationPreflightService(
      {
        db: {
          select: jest.fn().mockReturnValue({
            from: jest.fn().mockReturnValue({
              where: jest.fn().mockResolvedValue([
                { provider: 'cursor', isDefault: true, validatedAt: new Date(), lastError: null },
                { provider: 'devin', isDefault: false, validatedAt: new Date(), lastError: null },
              ]),
            }),
          }),
        },
      } as never,
      {
        getConnection: jest.fn().mockResolvedValue({ id: 'conn_1' }),
        validateStoredKey: jest.fn().mockResolvedValue({ valid: true }),
      } as never,
      {
        getStatus: jest.fn().mockResolvedValue({ connected: true }),
        listRepos: jest.fn().mockResolvedValue([{ fullName: 'acme/web' }]),
        listBranches: jest.fn().mockResolvedValue([{ name: 'develop' }]),
      } as never,
    );

    await expect(
      service.preflight('org_1', { repo: 'acme/web', branch: 'develop' }, ['devin']),
    ).resolves.toEqual(expect.objectContaining({ ok: true, provider: 'devin' }));
  });
});
