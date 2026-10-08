import { mapTemboStatus, TemboAdapter } from './tembo.adapter';

function jsonResponse(body: unknown, status = 200) {
  return { ok: status >= 200 && status < 300, status, text: async () => JSON.stringify(body) };
}

describe('TemboAdapter', () => {
  const originalFetch = global.fetch;

  afterEach(() => {
    global.fetch = originalFetch;
  });

  it('maps Tembo session state onto implementation run statuses', () => {
    expect(mapTemboStatus({ current: 'queued' })).toBe('queued');
    expect(mapTemboStatus({ current: 'inProgress' })).toBe('running');
    expect(mapTemboStatus({ current: 'completed' })).toBe('awaiting_pr');
    expect(mapTemboStatus({ current: 'failed' })).toBe('failed');
    expect(mapTemboStatus({ current: 'cancelled' })).toBe('cancelled');
    expect(mapTemboStatus({ isCompleted: true })).toBe('awaiting_pr');
    expect(mapTemboStatus(undefined)).toBe('running');
  });

  it('resolves the Tembo repository id and creates a v1 session', async () => {
    const fetchMock = jest
      .fn()
      .mockResolvedValueOnce(
        jsonResponse({
          items: [
            { id: 'repo_other', name: 'api', owner: 'acme', url: 'https://github.com/acme/api' },
            { id: 'repo_web', name: 'web', owner: 'acme', url: 'https://github.com/acme/web' },
          ],
          nextCursor: null,
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({ id: 'sess_1', htmlUrl: 'https://app.tembo.io/sessions/sess_1' }, 201),
      );
    global.fetch = fetchMock as unknown as typeof fetch;

    const adapter = new TemboAdapter();
    const result = await adapter.launch('tembo_key', {
      prompt: 'Implement logout',
      repoUrl: 'https://github.com/acme/web',
      baseBranch: 'main',
      issueUrl: 'https://linear.app/acme/issue/ENG-1',
    });

    expect(result).toEqual({
      externalRunId: 'sess_1',
      agentUrl: 'https://app.tembo.io/sessions/sess_1',
    });
    expect(fetchMock.mock.calls[0][0]).toBe('https://api.tembo.io/v1/repositories?limit=100');
    expect(fetchMock.mock.calls[1][0]).toBe('https://api.tembo.io/v1/sessions');
    const body = JSON.parse(fetchMock.mock.calls[1][1].body as string) as {
      description: string;
      codeRepositoryIds: string[];
      baseBranch: string;
      queueRightAway: boolean;
    };
    expect(body.codeRepositoryIds).toEqual(['repo_web']);
    expect(body.baseBranch).toBe('main');
    expect(body.queueRightAway).toBe(true);
    expect(body.description).toContain('Implement logout');
    expect(body.description).toContain('https://linear.app/acme/issue/ENG-1');
  });

  it('explains when Tembo cannot see the repository', async () => {
    global.fetch = jest
      .fn()
      .mockResolvedValue(jsonResponse({ items: [], nextCursor: null })) as unknown as typeof fetch;

    await expect(
      new TemboAdapter().launch('tembo_key', {
        prompt: 'Implement logout',
        repoUrl: 'https://github.com/acme/web',
        baseBranch: 'main',
      }),
    ).rejects.toThrow('Tembo does not have access to acme/web');
  });

  it('reads the PR and branch from session artifacts', async () => {
    global.fetch = jest.fn().mockResolvedValue(
      jsonResponse({
        id: 'sess_1',
        branchName: 'tembo/logout',
        state: { current: 'completed' },
        artifacts: [
          {
            type: 'PullRequest',
            pullRequests: [
              {
                url: 'https://github.com/acme/web/pull/7',
                status: 'open',
                sourceBranch: 'tembo/logout',
                createdAt: '2026-10-07T10:00:00.000Z',
              },
            ],
          },
        ],
      }),
    ) as unknown as typeof fetch;

    await expect(new TemboAdapter().getStatus('tembo_key', 'sess_1')).resolves.toEqual({
      status: 'awaiting_pr',
      prUrl: 'https://github.com/acme/web/pull/7',
      branch: 'tembo/logout',
      error: undefined,
    });
  });

  it('continues the same session for follow-ups', async () => {
    const fetchMock = jest.fn().mockResolvedValue(jsonResponse({ message: { id: 'msg_1' } }, 201));
    global.fetch = fetchMock as unknown as typeof fetch;

    const result = await new TemboAdapter().followUp('tembo_key', 'sess_1', {
      prompt: 'Address review comments',
      repoUrl: 'https://github.com/acme/web',
      baseBranch: 'tembo/logout',
      prUrl: 'https://github.com/acme/web/pull/7',
    });

    expect(result).toEqual({ externalRunId: 'sess_1' });
    expect(fetchMock.mock.calls[0][0]).toBe('https://api.tembo.io/v1/messages');
    const body = JSON.parse(fetchMock.mock.calls[0][1].body as string) as {
      sessionId: string;
      content: string;
    };
    expect(body.sessionId).toBe('sess_1');
    expect(body.content).toContain('https://github.com/acme/web/pull/7');
  });

  it('surfaces the Tembo error message', async () => {
    global.fetch = jest
      .fn()
      .mockResolvedValue(jsonResponse({ error: 'Session not found' }, 404)) as unknown as typeof fetch;

    await expect(new TemboAdapter().getStatus('tembo_key', 'sess_x')).rejects.toThrow(
      'Session not found',
    );
  });
});
