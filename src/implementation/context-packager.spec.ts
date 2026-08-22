import type { RepoBinding } from '@/database/schema';
import {
  bindingHintsForTask,
  buildImplementationPrompt,
  githubRepoUrl,
  normalizeRepoFullName,
  resolveImplementationBaseBranch,
  selectRepoBinding,
} from './context-packager';

function binding(overrides: Partial<RepoBinding>): RepoBinding {
  return {
    id: 'bind_1',
    organizationId: 'org_1',
    linearTeamId: null,
    jiraProjectId: null,
    folderId: null,
    repoFullName: 'acme/web',
    baseBranch: 'main',
    preferredProvider: 'cursor',
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  };
}

describe('context packager helpers', () => {
  it('normalizes GitHub URLs and owner/name', () => {
    expect(normalizeRepoFullName('acme/web')).toBe('acme/web');
    expect(normalizeRepoFullName('https://github.com/acme/web.git')).toBe('acme/web');
    expect(normalizeRepoFullName('not a repo')).toBeNull();
  });

  it('never uses a team-scoped binding as an org-wide guess', () => {
    const teamOnly = binding({ linearTeamId: 'team_eng', repoFullName: 'acme/eng' });
    expect(selectRepoBinding([teamOnly], {})).toBeNull();
    expect(selectRepoBinding([teamOnly], { linearTeamId: 'team_eng' })?.repoFullName).toBe(
      'acme/eng',
    );
  });

  it('does not guess when multiple unscoped org bindings exist', () => {
    const first = binding({ id: 'a', repoFullName: 'acme/web' });
    const second = binding({ id: 'b', repoFullName: 'acme/api' });
    expect(selectRepoBinding([first, second], {})).toBeNull();
  });

  it('does not guess main when branch and binding are missing', () => {
    expect(
      resolveImplementationBaseBranch({
        selectedBinding: null,
        bindings: [],
      }),
    ).toBeNull();
  });

  it('uses the single matching repo binding branch when request omits branch', () => {
    expect(
      resolveImplementationBaseBranch({
        requestedRepo: 'acme/web',
        selectedBinding: null,
        bindings: [binding({ repoFullName: 'acme/web', baseBranch: 'develop' })],
      }),
    ).toBe('develop');
  });

  it('uses the unscoped org binding when no team hint matches', () => {
    const scoped = binding({ id: 's', linearTeamId: 'other', repoFullName: 'acme/other' });
    const orgWide = binding({ id: 'o', repoFullName: 'acme/platform' });
    expect(selectRepoBinding([scoped, orgWide], { linearTeamId: 'team_eng' })?.repoFullName).toBe(
      'acme/platform',
    );
  });

  it('maps Linear projectId to a team hint', () => {
    expect(
      bindingHintsForTask({
        id: 't1',
        title: 'Ship it',
        description: null,
        externalKey: 'ENG-1',
        externalUrl: null,
        providerType: 'LINEAR',
        projectId: 'team_eng',
        meetingId: null,
      }),
    ).toEqual({ linearTeamId: 'team_eng' });
  });

  it('builds a prompt from title-only context and forbids merge', () => {
    const prompt = buildImplementationPrompt({
      task: {
        id: 't1',
        title: 'Add logout',
        description: null,
        externalKey: null,
        externalUrl: null,
        providerType: null,
        projectId: null,
        meetingId: null,
      },
      repoFullName: 'acme/web',
      baseBranch: 'main',
    });

    expect(prompt).toContain('Add logout');
    expect(prompt).toContain('No additional task description');
    expect(prompt).toContain('Do not merge');
    expect(githubRepoUrl('acme/web')).toBe('https://github.com/acme/web');
  });

  it('instructs follow-up runs to update the existing PR', () => {
    const prompt = buildImplementationPrompt({
      task: {
        id: 't1',
        title: 'Add logout',
        description: null,
        externalKey: 'ENG-1',
        externalUrl: null,
        providerType: 'LINEAR',
        projectId: null,
        meetingId: null,
      },
      repoFullName: 'acme/web',
      baseBranch: 'cursor/logout',
      prUrl: 'https://github.com/acme/web/pull/4',
    });

    expect(prompt).toContain('https://github.com/acme/web/pull/4');
    expect(prompt).toContain('do not open a second');
    expect(prompt).toContain('Update the existing pull request');
  });
});
