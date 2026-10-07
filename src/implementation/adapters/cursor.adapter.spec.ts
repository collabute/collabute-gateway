import { CursorAdapter, mapCursorStatus } from './cursor.adapter';

function jsonResponse(body: unknown, status = 200) {
  return { ok: status >= 200 && status < 300, status, text: async () => JSON.stringify(body) };
}

describe('CursorAdapter', () => {
  const originalFetch = global.fetch;

  afterEach(() => {
    global.fetch = originalFetch;
  });

  it('maps run and agent statuses', () => {
    expect(mapCursorStatus('ACTIVE', 'RUNNING')).toBe('running');
    expect(mapCursorStatus('ACTIVE', 'FINISHED')).toBe('awaiting_pr');
    expect(mapCursorStatus('ACTIVE', 'CANCELLED')).toBe('cancelled');
    expect(mapCursorStatus('FAILED')).toBe('failed');
    expect(mapCursorStatus('IDLE', 'EXPIRED')).toBe('failed');
  });

  it('reads the PR and branch from the latest run, not the agent', async () => {
    const fetchMock = jest
      .fn()
      .mockResolvedValueOnce(jsonResponse({ id: 'bc-1', status: 'IDLE', latestRunId: 'run-1' }))
      .mockResolvedValueOnce(
        jsonResponse({
          id: 'run-1',
          status: 'FINISHED',
          result: 'Added farewell().',
          git: {
            branches: [
              {
                repoUrl: 'github.com/acme/web',
                branch: 'cursor/farewell-1a2b',
                prUrl: 'https://github.com/acme/web/pull/12',
              },
            ],
          },
        }),
      );
    global.fetch = fetchMock as unknown as typeof fetch;

    await expect(new CursorAdapter().getStatus('key_1', 'bc-1')).resolves.toEqual({
      status: 'awaiting_pr',
      prUrl: 'https://github.com/acme/web/pull/12',
      branch: 'cursor/farewell-1a2b',
      error: undefined,
      summary: 'Added farewell().',
    });
    expect(fetchMock.mock.calls[1][0]).toBe('https://api.cursor.com/v1/agents/bc-1/runs/run-1');
  });

  it('surfaces the nested Cursor error message instead of [object Object]', async () => {
    global.fetch = jest.fn().mockResolvedValue(
      jsonResponse(
        {
          error: {
            code: 'validation_error',
            message: 'The SCM integration does not have access to repository acme/web.',
          },
        },
        400,
      ),
    ) as unknown as typeof fetch;

    await expect(
      new CursorAdapter().launch('key_1', {
        prompt: 'Implement logout',
        repoUrl: 'https://github.com/acme/web',
        baseBranch: 'main',
      }),
    ).rejects.toThrow('The SCM integration does not have access to repository acme/web.');
  });

  it('treats a run that already finished as nothing to cancel', async () => {
    global.fetch = jest
      .fn()
      .mockResolvedValueOnce(jsonResponse({ id: 'bc-1', latestRunId: 'run-1' }))
      .mockResolvedValueOnce(
        jsonResponse({ error: { code: 'run_not_cancellable', message: 'Run is finished' } }, 409),
      ) as unknown as typeof fetch;

    await expect(new CursorAdapter().cancel('key_1', 'bc-1')).resolves.toBe(false);
  });

  it('relaunches on the PR when the follow-up agent was archived', async () => {
    const fetchMock = jest
      .fn()
      .mockResolvedValueOnce(
        jsonResponse({ error: { code: 'agent_archived', message: 'Agent is archived' } }, 409),
      )
      .mockResolvedValueOnce(jsonResponse({ agent: { id: 'bc-2', url: 'https://cursor.com/agents/bc-2' } }));
    global.fetch = fetchMock as unknown as typeof fetch;

    const result = await new CursorAdapter().followUp('key_1', 'bc-1', {
      prompt: 'Address review comments',
      repoUrl: 'https://github.com/acme/web',
      baseBranch: 'cursor/logout',
      prUrl: 'https://github.com/acme/web/pull/4',
    });

    expect(result).toEqual({ externalRunId: 'bc-2', agentUrl: 'https://cursor.com/agents/bc-2' });
    expect(fetchMock.mock.calls[1][0]).toBe('https://api.cursor.com/v1/agents');
    const body = JSON.parse(fetchMock.mock.calls[1][1].body as string) as {
      repos: Array<{ prUrl?: string }>;
    };
    expect(body.repos[0]?.prUrl).toBe('https://github.com/acme/web/pull/4');
  });

  it('launches with autoCreatePR and optional MCP servers', async () => {
    const fetchMock = jest.fn().mockResolvedValue({
      ok: true,
      text: async () =>
        JSON.stringify({
          agent: {
            id: 'bc-1',
            url: 'https://cursor.com/agents/bc-1',
          },
        }),
    });
    global.fetch = fetchMock as unknown as typeof fetch;

    const adapter = new CursorAdapter();
    const result = await adapter.launch('key_1', {
      prompt: 'Implement logout',
      repoUrl: 'https://github.com/acme/web',
      baseBranch: 'main',
      mcpServers: [
        {
          name: 'collabute',
          url: 'https://api.collabute.ai/api/mcp',
          headers: { Authorization: 'Bearer pat' },
        },
      ],
    });

    expect(result).toEqual({
      externalRunId: 'bc-1',
      agentUrl: 'https://cursor.com/agents/bc-1',
    });
    expect(fetchMock).toHaveBeenCalledWith(
      'https://api.cursor.com/v1/agents',
      expect.objectContaining({
        method: 'POST',
        headers: expect.objectContaining({ Authorization: 'Bearer key_1' }),
      }),
    );
    const body = JSON.parse(fetchMock.mock.calls[0][1].body as string) as {
      autoCreatePR: boolean;
      mcpServers: unknown[];
    };
    expect(body.autoCreatePR).toBe(true);
    expect(body.mcpServers).toHaveLength(1);
  });

  it('follows up on an existing PR instead of opening a second one', async () => {
    const fetchMock = jest.fn().mockResolvedValue({
      ok: true,
      text: async () => JSON.stringify({ agent: { id: 'bc-2' } }),
    });
    global.fetch = fetchMock as unknown as typeof fetch;

    const adapter = new CursorAdapter();
    await adapter.launch('key_1', {
      prompt: 'Address review comments',
      repoUrl: 'https://github.com/acme/web',
      baseBranch: 'cursor/logout',
      prUrl: 'https://github.com/acme/web/pull/4',
    });

    const body = JSON.parse(fetchMock.mock.calls[0][1].body as string) as {
      autoCreatePR: boolean;
      prompt: { text: string };
      repos: Array<{ url: string; prUrl?: string; startingRef?: string }>;
    };
    expect(body.autoCreatePR).toBe(false);
    expect(body.repos[0]?.prUrl).toBe('https://github.com/acme/web/pull/4');
    expect(body.prompt.text).toContain('https://github.com/acme/web/pull/4');
  });

  it('followUp posts to the existing agent and returns the same agent id', async () => {
    const fetchMock = jest.fn().mockResolvedValue({
      ok: true,
      text: async () => JSON.stringify({ id: 'run-9', status: 'CREATING' }),
    });
    global.fetch = fetchMock as unknown as typeof fetch;

    const adapter = new CursorAdapter();
    const result = await adapter.followUp('key_1', 'bc-1', {
      prompt: 'Address review comments',
      repoUrl: 'https://github.com/acme/web',
      baseBranch: 'cursor/logout',
      prUrl: 'https://github.com/acme/web/pull/4',
    });

    expect(result).toEqual({ externalRunId: 'bc-1' });
    expect(fetchMock).toHaveBeenCalledWith(
      'https://api.cursor.com/v1/agents/bc-1/runs',
      expect.objectContaining({ method: 'POST' }),
    );
    const body = JSON.parse(fetchMock.mock.calls[0][1].body as string) as {
      prompt: { text: string };
      mcpServers?: unknown;
    };
    expect(body.prompt.text).toContain('Address review comments');
    expect(body.prompt.text).toContain('Continue this Cursor agent session (bc-1).');
    expect(body.prompt.text).toContain('https://github.com/acme/web/pull/4');
    expect(body.mcpServers).toBeUndefined();
  });

  it('reports that no cancellation occurred when the agent has no latest run', async () => {
    const fetchMock = jest.fn().mockResolvedValue({
      ok: true,
      text: async () => JSON.stringify({ id: 'bc-1', status: 'FINISHED' }),
    });
    global.fetch = fetchMock as unknown as typeof fetch;

    const adapter = new CursorAdapter();

    await expect(adapter.cancel('key_1', 'bc-1')).resolves.toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
