import { DevinAdapter, mapDevinStatus } from './devin.adapter';

function jsonResponse(body: unknown, status = 200) {
  return { ok: status >= 200 && status < 300, status, text: async () => JSON.stringify(body) };
}

const SELF = { principal_type: 'service_user', org_id: 'org-1', service_user_name: 'Collabute' };

const launchInput = {
  prompt: 'Implement logout\nMore detail',
  repoUrl: 'https://github.com/acme/web',
  baseBranch: 'develop',
  issueUrl: 'https://linear.app/acme/issue/ENG-1',
};

describe('DevinAdapter', () => {
  const originalFetch = global.fetch;

  afterEach(() => {
    global.fetch = originalFetch;
  });

  it('maps Devin session status onto implementation run statuses', () => {
    expect(mapDevinStatus('new', null, false)).toBe('queued');
    expect(mapDevinStatus('claimed', null, false)).toBe('queued');
    expect(mapDevinStatus('resuming', null, false)).toBe('running');
    expect(mapDevinStatus('running', 'working', false)).toBe('running');
    expect(mapDevinStatus('running', 'waiting_for_approval', false)).toBe('running');
    expect(mapDevinStatus('running', 'finished', false)).toBe('awaiting_pr');
    expect(mapDevinStatus('running', 'waiting_for_user', false)).toBe('running');
    expect(mapDevinStatus('running', 'waiting_for_user', true)).toBe('awaiting_pr');
    expect(mapDevinStatus('exit', null, false)).toBe('awaiting_pr');
    expect(mapDevinStatus('suspended', 'inactivity', false)).toBe('awaiting_pr');
    expect(mapDevinStatus('suspended', 'user_request', true)).toBe('awaiting_pr');
    expect(mapDevinStatus('suspended', 'out_of_credits', false)).toBe('failed');
    expect(mapDevinStatus('suspended', 'payment_declined', false)).toBe('failed');
    expect(mapDevinStatus('suspended', 'error', false)).toBe('failed');
    expect(mapDevinStatus('error', 'error', false)).toBe('failed');
    expect(mapDevinStatus(undefined, null, false)).toBe('running');
  });

  it('resolves the org, finds the repo, and creates a tagged session', async () => {
    const fetchMock = jest
      .fn()
      .mockResolvedValueOnce(jsonResponse(SELF))
      .mockResolvedValueOnce(
        jsonResponse({
          items: [{ repo_path: 'acme/web-admin' }, { repo_path: 'github.com/Acme/Web' }],
          has_next_page: false,
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({ session_id: 'devin-1', url: 'https://app.devin.ai/sessions/1' }),
      );
    global.fetch = fetchMock as unknown as typeof fetch;

    const result = await new DevinAdapter().launch('cog_key', launchInput);

    expect(result).toEqual({
      externalRunId: 'devin-1',
      agentUrl: 'https://app.devin.ai/sessions/1',
    });
    expect(fetchMock.mock.calls[0][0]).toBe('https://api.devin.ai/v3/self');
    expect(fetchMock.mock.calls[1][0]).toBe(
      'https://api.devin.ai/v3beta1/organizations/org-1/repositories?first=100&filter_name=web&load_indexing_status=false',
    );
    expect(fetchMock.mock.calls[2][0]).toBe('https://api.devin.ai/v3/organizations/org-1/sessions');
    expect(fetchMock.mock.calls[2][1].headers.Authorization).toBe('Bearer cog_key');
    const body = JSON.parse(fetchMock.mock.calls[2][1].body as string) as {
      prompt: string;
      repos: string[];
      title: string;
      tags: string[];
    };
    expect(body.repos).toEqual(['github.com/Acme/Web']);
    expect(body.title).toBe('Implement logout');
    expect(body.tags).toEqual(['collabute']);
    expect(body.prompt).toContain('Implement logout');
    expect(body.prompt).toContain('https://linear.app/acme/issue/ENG-1');
    expect(body.prompt).toContain('Base your work on the develop branch');
    expect(body.prompt).not.toContain('MCP');
  });

  it('caches the org id per key', async () => {
    const fetchMock = jest
      .fn()
      .mockResolvedValueOnce(jsonResponse(SELF))
      .mockResolvedValue(
        jsonResponse({ session_id: 'devin-1', status: 'running', pull_requests: [] }),
      );
    global.fetch = fetchMock as unknown as typeof fetch;

    const adapter = new DevinAdapter();
    await adapter.getStatus('cog_key', 'devin-1');
    await adapter.getStatus('cog_key', 'devin-1');

    const selfCalls = fetchMock.mock.calls.filter(([url]) => String(url).endsWith('/v3/self'));
    expect(selfCalls).toHaveLength(1);
  });

  it('uses the PAT sessions org when org_id is missing', async () => {
    const fetchMock = jest
      .fn()
      .mockResolvedValueOnce(
        jsonResponse({
          principal_type: 'pat_user',
          org_id: null,
          devin_sessions_org_id: 'org-pat',
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({ session_id: 'devin-1', status: 'new', pull_requests: [] }),
      );
    global.fetch = fetchMock as unknown as typeof fetch;

    await new DevinAdapter().getStatus('pat_key', 'devin-1');
    expect(fetchMock.mock.calls[1][0]).toBe(
      'https://api.devin.ai/v3/organizations/org-pat/sessions/devin-1',
    );
  });

  it('rejects keys with no organization', async () => {
    global.fetch = jest
      .fn()
      .mockResolvedValue(
        jsonResponse({ principal_type: 'service_user', org_id: null }),
      ) as unknown as typeof fetch;

    await expect(new DevinAdapter().launch('cog_key', launchInput)).rejects.toThrow(
      "isn't tied to an organization",
    );
  });

  it('explains when Devin cannot see the repository', async () => {
    global.fetch = jest
      .fn()
      .mockResolvedValueOnce(jsonResponse(SELF))
      .mockResolvedValueOnce(
        jsonResponse({ items: [], has_next_page: false }),
      ) as unknown as typeof fetch;

    await expect(new DevinAdapter().launch('cog_key', launchInput)).rejects.toThrow(
      'Devin does not have access to acme/web',
    );
  });

  it('launches with owner/name when the repository list is unavailable', async () => {
    const fetchMock = jest
      .fn()
      .mockResolvedValueOnce(jsonResponse(SELF))
      .mockResolvedValueOnce(jsonResponse({ detail: 'Forbidden' }, 403))
      .mockResolvedValueOnce(
        jsonResponse({ session_id: 'devin-1', url: 'https://app.devin.ai/sessions/1' }),
      );
    global.fetch = fetchMock as unknown as typeof fetch;

    await new DevinAdapter().launch('cog_key', launchInput);
    const body = JSON.parse(fetchMock.mock.calls[2][1].body as string) as { repos: string[] };
    expect(body.repos).toEqual(['acme/web']);
  });

  it('tells a relaunch on an existing PR to push to it', async () => {
    const fetchMock = jest
      .fn()
      .mockResolvedValueOnce(jsonResponse(SELF))
      .mockResolvedValueOnce(jsonResponse({ items: [{ repo_path: 'acme/web' }] }))
      .mockResolvedValueOnce(jsonResponse({ session_id: 'devin-2' }));
    global.fetch = fetchMock as unknown as typeof fetch;

    await new DevinAdapter().launch('cog_key', {
      ...launchInput,
      prUrl: 'https://github.com/acme/web/pull/7',
    });
    const body = JSON.parse(fetchMock.mock.calls[2][1].body as string) as { prompt: string };
    expect(body.prompt).toContain('Existing pull request: https://github.com/acme/web/pull/7');
    expect(body.prompt).toContain('do not open a new pull request');
    expect(body.prompt).not.toContain('Base your work on');
  });

  it('messages the same session for follow-ups', async () => {
    const fetchMock = jest
      .fn()
      .mockResolvedValueOnce(jsonResponse(SELF))
      .mockResolvedValueOnce(jsonResponse({}));
    global.fetch = fetchMock as unknown as typeof fetch;

    const result = await new DevinAdapter().followUp('cog_key', 'devin-1', {
      prompt: 'Address review comments',
      repoUrl: 'https://github.com/acme/web',
      baseBranch: 'devin/logout',
      prUrl: 'https://github.com/acme/web/pull/7',
    });

    expect(result).toEqual({ externalRunId: 'devin-1' });
    expect(fetchMock.mock.calls[1][0]).toBe(
      'https://api.devin.ai/v3/organizations/org-1/sessions/devin-1/messages',
    );
    const body = JSON.parse(fetchMock.mock.calls[1][1].body as string) as { message: string };
    expect(body.message).toContain('Address review comments');
    expect(body.message).toContain('Stay on the existing pull request.');
  });

  it('relaunches on the PR when the session is gone', async () => {
    const fetchMock = jest
      .fn()
      .mockResolvedValueOnce(jsonResponse(SELF))
      .mockResolvedValueOnce(jsonResponse({ detail: 'Session not found' }, 404))
      .mockResolvedValueOnce(jsonResponse({ items: [{ repo_path: 'acme/web' }] }))
      .mockResolvedValueOnce(
        jsonResponse({ session_id: 'devin-2', url: 'https://app.devin.ai/sessions/2' }),
      );
    global.fetch = fetchMock as unknown as typeof fetch;

    const result = await new DevinAdapter().followUp('cog_key', 'devin-1', {
      prompt: 'Address review comments',
      repoUrl: 'https://github.com/acme/web',
      baseBranch: 'devin/logout',
      prUrl: 'https://github.com/acme/web/pull/7',
    });

    expect(result).toEqual({
      externalRunId: 'devin-2',
      agentUrl: 'https://app.devin.ai/sessions/2',
    });
  });

  it('surfaces the RFC 9457 detail when a follow-up fails for another reason', async () => {
    global.fetch = jest
      .fn()
      .mockResolvedValueOnce(jsonResponse(SELF))
      .mockResolvedValueOnce(
        jsonResponse({ detail: 'Missing ManageOrgSessions permission' }, 403),
      ) as unknown as typeof fetch;

    await expect(
      new DevinAdapter().followUp('cog_key', 'devin-1', {
        prompt: 'Address review comments',
        repoUrl: 'https://github.com/acme/web',
        baseBranch: 'devin/logout',
        prUrl: 'https://github.com/acme/web/pull/7',
      }),
    ).rejects.toThrow('Missing ManageOrgSessions permission');
  });

  it('reads the open PR and Devin’s last message when the session finished', async () => {
    const fetchMock = jest
      .fn()
      .mockResolvedValueOnce(jsonResponse(SELF))
      .mockResolvedValueOnce(
        jsonResponse({
          session_id: 'devin-1',
          status: 'running',
          status_detail: 'finished',
          pull_requests: [
            { pr_url: 'https://github.com/acme/web/pull/6', pr_state: 'closed' },
            { pr_url: 'https://github.com/acme/web/pull/7', pr_state: 'open' },
          ],
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          items: [
            { source: 'user', message: 'Implement logout' },
            { source: 'devin', message: 'Opened PR #7.' },
          ],
          has_next_page: false,
        }),
      );
    global.fetch = fetchMock as unknown as typeof fetch;

    await expect(new DevinAdapter().getStatus('cog_key', 'devin-1')).resolves.toEqual({
      status: 'awaiting_pr',
      prUrl: 'https://github.com/acme/web/pull/7',
      error: undefined,
      summary: 'Opened PR #7.',
    });
    expect(fetchMock.mock.calls[2][0]).toBe(
      'https://api.devin.ai/v3/organizations/org-1/sessions/devin-1/messages?first=200',
    );
  });

  it('keeps a follow-up running until Devin answers the new message', async () => {
    global.fetch = jest
      .fn()
      .mockResolvedValueOnce(jsonResponse(SELF))
      .mockResolvedValueOnce(
        jsonResponse({
          session_id: 'devin-1',
          status: 'running',
          status_detail: 'finished',
          pull_requests: [{ pr_url: 'https://github.com/acme/web/pull/7', pr_state: 'open' }],
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          items: [
            { source: 'devin', message: 'Opened PR #7.' },
            { source: 'user', message: 'Address review comments' },
          ],
        }),
      ) as unknown as typeof fetch;

    await expect(new DevinAdapter().getStatus('cog_key', 'devin-1')).resolves.toEqual(
      expect.objectContaining({ status: 'running', summary: undefined }),
    );
  });

  it('pages through messages to find the latest one', async () => {
    const fetchMock = jest
      .fn()
      .mockResolvedValueOnce(jsonResponse(SELF))
      .mockResolvedValueOnce(
        jsonResponse({ session_id: 'devin-1', status: 'exit', pull_requests: [] }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          items: [{ source: 'devin', message: 'Working on it' }],
          has_next_page: true,
          end_cursor: 'c1',
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          items: [{ source: 'devin', message: 'No changes were needed.' }],
          has_next_page: false,
        }),
      );
    global.fetch = fetchMock as unknown as typeof fetch;

    await expect(new DevinAdapter().getStatus('cog_key', 'devin-1')).resolves.toEqual(
      expect.objectContaining({ status: 'awaiting_pr', summary: 'No changes were needed.' }),
    );
    expect(fetchMock.mock.calls[3][0]).toContain('after=c1');
  });

  it('still reports status when the message list fails', async () => {
    global.fetch = jest
      .fn()
      .mockResolvedValueOnce(jsonResponse(SELF))
      .mockResolvedValueOnce(
        jsonResponse({ session_id: 'devin-1', status: 'exit', pull_requests: [] }),
      )
      .mockResolvedValueOnce(
        jsonResponse({ detail: 'Too many requests' }, 429),
      ) as unknown as typeof fetch;

    await expect(new DevinAdapter().getStatus('cog_key', 'devin-1')).resolves.toEqual({
      status: 'awaiting_pr',
      prUrl: undefined,
      error: undefined,
      summary: undefined,
    });
  });

  it('explains billing stops', async () => {
    global.fetch = jest
      .fn()
      .mockResolvedValueOnce(jsonResponse(SELF))
      .mockResolvedValueOnce(
        jsonResponse({
          session_id: 'devin-1',
          status: 'suspended',
          status_detail: 'out_of_credits',
          pull_requests: [],
        }),
      ) as unknown as typeof fetch;

    await expect(new DevinAdapter().getStatus('cog_key', 'devin-1')).resolves.toEqual(
      expect.objectContaining({
        status: 'failed',
        error: 'Devin stopped: the Devin organization is out of credits.',
      }),
    );
  });

  it('terminates without archiving, and treats a gone session as not cancelled', async () => {
    const fetchMock = jest
      .fn()
      .mockResolvedValueOnce(jsonResponse(SELF))
      .mockResolvedValueOnce(jsonResponse({ session_id: 'devin-1', status: 'exit' }))
      .mockResolvedValueOnce(jsonResponse({ detail: 'Session not found' }, 404));
    global.fetch = fetchMock as unknown as typeof fetch;

    const adapter = new DevinAdapter();
    await expect(adapter.cancel('cog_key', 'devin-1')).resolves.toBe(true);
    expect(fetchMock.mock.calls[1][0]).toBe(
      'https://api.devin.ai/v3/organizations/org-1/sessions/devin-1?archive=false',
    );
    expect(fetchMock.mock.calls[1][1].method).toBe('DELETE');
    await expect(adapter.cancel('cog_key', 'devin-x')).resolves.toBe(false);
  });

  it('does not take per-run MCP servers', () => {
    expect(new DevinAdapter().acceptsMcpServers).toBe(false);
  });

  it('keeps a just-messaged suspended session running while it wakes up', async () => {
    const nowSeconds = Math.floor(Date.now() / 1000);
    global.fetch = jest
      .fn()
      .mockResolvedValueOnce(jsonResponse(SELF))
      .mockResolvedValueOnce(
        jsonResponse({
          session_id: 'devin-1',
          status: 'suspended',
          status_detail: 'inactivity',
          pull_requests: [{ pr_url: 'https://github.com/acme/web/pull/7', pr_state: 'open' }],
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          items: [
            { source: 'devin', message: 'Opened PR #7.', created_at: nowSeconds - 3600 },
            { source: 'user', message: 'Address review comments', created_at: nowSeconds - 30 },
          ],
        }),
      ) as unknown as typeof fetch;

    await expect(new DevinAdapter().getStatus('cog_key', 'devin-1')).resolves.toEqual(
      expect.objectContaining({ status: 'running' }),
    );
  });

  it('stops waiting on a stopped session that ignored the message for too long', async () => {
    const nowSeconds = Math.floor(Date.now() / 1000);
    global.fetch = jest
      .fn()
      .mockResolvedValueOnce(jsonResponse(SELF))
      .mockResolvedValueOnce(
        jsonResponse({ session_id: 'devin-1', status: 'exit', pull_requests: [] }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          items: [{ source: 'user', message: 'Implement logout', created_at: nowSeconds - 3600 }],
        }),
      ) as unknown as typeof fetch;

    await expect(new DevinAdapter().getStatus('cog_key', 'devin-1')).resolves.toEqual(
      expect.objectContaining({ status: 'awaiting_pr' }),
    );
  });

  it('resumes the message list from the last page on the next poll', async () => {
    const session = { session_id: 'devin-1', status: 'exit', pull_requests: [] };
    const fetchMock = jest
      .fn()
      .mockResolvedValueOnce(jsonResponse(SELF))
      .mockResolvedValueOnce(jsonResponse(session))
      .mockResolvedValueOnce(
        jsonResponse({
          items: [{ source: 'devin', message: 'one' }],
          has_next_page: true,
          end_cursor: 'c1',
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({ items: [{ source: 'devin', message: 'two' }], has_next_page: false }),
      )
      .mockResolvedValueOnce(jsonResponse(session))
      .mockResolvedValueOnce(
        jsonResponse({
          items: [
            { source: 'devin', message: 'two' },
            { source: 'devin', message: 'three' },
          ],
          has_next_page: false,
        }),
      );
    global.fetch = fetchMock as unknown as typeof fetch;

    const adapter = new DevinAdapter();
    await adapter.getStatus('cog_key', 'devin-1');
    await expect(adapter.getStatus('cog_key', 'devin-1')).resolves.toEqual(
      expect.objectContaining({ summary: 'three' }),
    );
    // The second poll starts at the page that held the newest message.
    expect(fetchMock.mock.calls[5][0]).toContain('after=c1');
    expect(fetchMock).toHaveBeenCalledTimes(6);
  });

  it('launches with owner/name instead of claiming no access when the repo list is too long', async () => {
    const page = (cursor: string) =>
      jsonResponse({
        items: [{ repo_path: 'acme/web-other' }],
        has_next_page: true,
        end_cursor: cursor,
      });
    const fetchMock = jest.fn().mockResolvedValueOnce(jsonResponse(SELF));
    for (let index = 0; index < 10; index += 1) fetchMock.mockResolvedValueOnce(page(`c${index}`));
    fetchMock.mockResolvedValueOnce(jsonResponse({ session_id: 'devin-1' }));
    global.fetch = fetchMock as unknown as typeof fetch;

    await new DevinAdapter().launch('cog_key', launchInput);
    const body = JSON.parse(fetchMock.mock.calls[11][1].body as string) as { repos: string[] };
    expect(body.repos).toEqual(['acme/web']);
  });
});
