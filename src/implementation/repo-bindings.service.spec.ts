import { BadRequestException } from '@nestjs/common';
import { RepoBindingsService } from './repo-bindings.service';
import { createRepoBindingBodySchema } from './repo-bindings.types';

describe('RepoBindingsService.resolveForTask', () => {
  const task = {
    id: 'task_1',
    title: 'Add logout',
    description: null,
    externalKey: 'ENG-1',
    externalUrl: null,
    providerType: 'LINEAR',
    projectId: 'team_eng',
    meetingId: null,
  };

  const orgWide = {
    id: 'bind_org',
    organizationId: 'org_1',
    linearTeamId: null,
    jiraProjectId: null,
    folderId: null,
    repoFullName: 'acme/web',
    baseBranch: 'develop',
    preferredProvider: 'cursor',
    createdAt: new Date(),
    updatedAt: new Date(),
  };

  it('returns the selected binding repo, branch, and provider', async () => {
    const service = new RepoBindingsService(
      {
        db: {
          select: jest.fn().mockReturnValue({
            from: jest.fn().mockReturnValue({
              where: jest.fn().mockResolvedValue([orgWide]),
            }),
          }),
        },
      } as never,
      { loadTask: jest.fn().mockResolvedValue(task) } as never,
    );

    await expect(service.resolveForTask('org_1', 'ENG-1')).resolves.toEqual({
      repoFullName: 'acme/web',
      baseBranch: 'develop',
      preferredProvider: 'cursor',
    });
  });

  it('uses a binding-derived branch only when the requested repo matches', async () => {
    const service = new RepoBindingsService(
      {
        db: {
          select: jest.fn().mockReturnValue({
            from: jest.fn().mockReturnValue({
              where: jest.fn().mockResolvedValue([orgWide]),
            }),
          }),
        },
      } as never,
      { loadTask: jest.fn().mockResolvedValue(task) } as never,
    );

    await expect(service.resolveForTask('org_1', 'ENG-1', 'acme/web')).resolves.toEqual({
      repoFullName: 'acme/web',
      baseBranch: 'develop',
      preferredProvider: 'cursor',
    });
    await expect(service.resolveForTask('org_1', 'ENG-1', 'acme/other')).resolves.toEqual({
      repoFullName: 'acme/other',
      baseBranch: null,
      preferredProvider: null,
    });
  });

  it('returns nulls when no binding can be selected', async () => {
    const service = new RepoBindingsService(
      {
        db: {
          select: jest.fn().mockReturnValue({
            from: jest.fn().mockReturnValue({
              where: jest.fn().mockResolvedValue([
                { ...orgWide, id: 'a', repoFullName: 'acme/web' },
                { ...orgWide, id: 'b', repoFullName: 'acme/api' },
              ]),
            }),
          }),
        },
      } as never,
      { loadTask: jest.fn().mockResolvedValue({ ...task, providerType: null, projectId: null }) } as never,
    );

    await expect(service.resolveForTask('org_1', 'task_1')).resolves.toEqual({
      repoFullName: null,
      baseBranch: null,
      preferredProvider: null,
    });
  });
});

describe('RepoBindingsService.create', () => {
  it('rejects two scopes at once', async () => {
    const service = new RepoBindingsService({ db: {} } as never, { loadTask: jest.fn() } as never);

    await expect(
      service.create('org_1', {
        repoFullName: 'acme/web',
        baseBranch: 'main',
        preferredProvider: null,
        linearTeamId: 'team_eng',
        jiraProjectId: '10000',
        folderId: null,
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('returns a clear error when the scope already has a default', async () => {
    const uniqueViolation = Object.assign(new Error('duplicate'), { code: '23505' });
    const service = new RepoBindingsService(
      {
        db: {
          insert: jest.fn().mockReturnValue({
            values: jest.fn().mockReturnValue({
              returning: jest.fn().mockRejectedValue(uniqueViolation),
            }),
          }),
        },
      } as never,
      { loadTask: jest.fn() } as never,
    );

    await expect(
      service.create('org_1', {
        repoFullName: 'acme/web',
        baseBranch: 'main',
        preferredProvider: null,
        linearTeamId: null,
        jiraProjectId: null,
        folderId: null,
      }),
    ).rejects.toThrow('already exists for this scope');
  });
});

describe('createRepoBindingBodySchema', () => {
  it('normalizes owner/name and allows a single Linear scope', () => {
    expect(
      createRepoBindingBodySchema.parse({
        repoFullName: 'https://github.com/acme/web.git',
        baseBranch: 'main',
        preferredProvider: 'cursor',
        linearTeamId: 'team_eng',
      }),
    ).toEqual({
      repoFullName: 'acme/web',
      baseBranch: 'main',
      preferredProvider: 'cursor',
      linearTeamId: 'team_eng',
      jiraProjectId: null,
      folderId: null,
    });
  });

  it('rejects two scopes and invalid repos', () => {
    expect(
      createRepoBindingBodySchema.safeParse({
        repoFullName: 'acme/web',
        baseBranch: 'main',
        linearTeamId: 'team_eng',
        folderId: 'folder_1',
      }).success,
    ).toBe(false);
    expect(
      createRepoBindingBodySchema.safeParse({
        repoFullName: 'not a repo',
        baseBranch: 'main',
      }).success,
    ).toBe(false);
  });
});
