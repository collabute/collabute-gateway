import { mapTemboStatus, TemboAdapter } from './tembo.adapter';

describe('TemboAdapter', () => {
  const originalFetch = global.fetch;

  afterEach(() => {
    global.fetch = originalFetch;
  });

  it('maps Tembo statuses onto implementation run statuses', () => {
    expect(mapTemboStatus('queued')).toBe('queued');
    expect(mapTemboStatus('in_progress')).toBe('running');
    expect(mapTemboStatus('completed')).toBe('awaiting_pr');
    expect(mapTemboStatus('failed')).toBe('failed');
  });

  it('creates a Tembo task with the same prompt and repo', async () => {
    const fetchMock = jest.fn().mockResolvedValue({
      ok: true,
      text: async () => JSON.stringify({ id: 'task_1', url: 'https://app.tembo.io/task_1' }),
    });
    global.fetch = fetchMock as unknown as typeof fetch;

    const adapter = new TemboAdapter();
    const result = await adapter.launch('tembo_key', {
      prompt: 'Implement logout',
      repoUrl: 'https://github.com/acme/web',
      baseBranch: 'cursor/logout',
      issueUrl: 'https://linear.app/acme/issue/ENG-1',
      prUrl: 'https://github.com/acme/web/pull/4',
    });

    expect(result.externalRunId).toBe('task_1');
    expect(fetchMock.mock.calls[0][0]).toBe('https://api.tembo.io/task/create');
    const body = JSON.parse(fetchMock.mock.calls[0][1].body as string) as {
      repositories: string[];
      branch: string;
      prompt: string;
    };
    expect(body.repositories).toEqual(['https://github.com/acme/web']);
    expect(body.branch).toBe('cursor/logout');
    expect(body.prompt).toContain('Implement logout');
    expect(body.prompt).toContain('https://linear.app/acme/issue/ENG-1');
    expect(body.prompt).toContain('https://github.com/acme/web/pull/4');
  });
});
