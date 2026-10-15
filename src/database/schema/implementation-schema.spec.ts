import { AGENT_WRITE_PROPOSAL_ACTION, AGENT_WRITE_PROPOSAL_PROVIDERS } from './agent-write-proposals';
import { CODING_AGENT_PROVIDERS, codingAgentConnections } from './coding-agent-connections';
import { githubInstallations } from './github-installations';
import { IMPLEMENTATION_RUN_STATUSES, implementationRuns } from './implementation-runs';
import { repoBindings } from './repo-bindings';

describe('task-to-pr schema', () => {
  it('github_installations has expected columns', () => {
    expect(Object.keys(githubInstallations)).toEqual(
      expect.arrayContaining([
        'id',
        'organizationId',
        'installationId',
        'encryptedToken',
        'accountLogin',
        'allowedRepoIds',
        'installerUserId',
        'createdAt',
        'updatedAt',
      ]),
    );
  });

  it('coding_agent_connections has expected columns', () => {
    expect(Object.keys(codingAgentConnections)).toEqual(
      expect.arrayContaining([
        'id',
        'organizationId',
        'provider',
        'encryptedApiKey',
        'displayName',
        'validatedAt',
        'lastError',
        'isDefault',
        'createdAt',
        'updatedAt',
      ]),
    );
    expect(CODING_AGENT_PROVIDERS).toEqual(['cursor', 'tembo', 'devin']);
  });

  it('repo_bindings has expected columns', () => {
    expect(Object.keys(repoBindings)).toEqual(
      expect.arrayContaining([
        'id',
        'organizationId',
        'linearTeamId',
        'jiraProjectId',
        'folderId',
        'repoFullName',
        'baseBranch',
        'preferredProvider',
        'createdAt',
        'updatedAt',
      ]),
    );
  });

  it('implementation_runs has expected columns and statuses', () => {
    expect(Object.keys(implementationRuns)).toEqual(
      expect.arrayContaining([
        'id',
        'organizationId',
        'taskId',
        'proposalId',
        'provider',
        'externalRunId',
        'agentUrl',
        'repoFullName',
        'promptSnapshot',
        'status',
        'branch',
        'prUrl',
        'error',
        'createdAt',
        'updatedAt',
      ]),
    );
    expect(IMPLEMENTATION_RUN_STATUSES).toEqual([
      'queued',
      'running',
      'awaiting_pr',
      'pr_ready',
      'in_review',
      'changes_requested',
      'delivered',
      'failed',
      'cancelled',
    ]);
  });

  it('extends write-proposal providers and launch_implementation action', () => {
    expect(AGENT_WRITE_PROPOSAL_PROVIDERS).toEqual(
      expect.arrayContaining(['github', 'coding_agent']),
    );
    expect(AGENT_WRITE_PROPOSAL_ACTION.LAUNCH_IMPLEMENTATION).toBe('launch_implementation');
  });
});
