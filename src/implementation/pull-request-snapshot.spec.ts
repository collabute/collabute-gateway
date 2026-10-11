import {
  needsPullRequestRefresh,
  parseGithubPullRequestSnapshotPayload,
  resolvePullRequestState,
  snapshotFromGithubFacts,
  snapshotToRunColumns,
} from './pull-request-snapshot';

const PR_URL = 'https://github.com/acme/web/pull/212';

function webhook(action: string, pullRequest: Record<string, unknown>) {
  return {
    action,
    installation: { id: 4242 },
    pull_request: { html_url: PR_URL, number: 212, ...pullRequest },
  };
}

describe('pull request snapshot', () => {
  it('reads a merged pull request from the closed webhook', () => {
    const event = parseGithubPullRequestSnapshotPayload(
      webhook('closed', {
        state: 'closed',
        merged: true,
        merged_at: '2026-10-07T10:28:00Z',
        head: { sha: 'abc123' },
        additions: 38,
        deletions: 12,
        changed_files: 4,
      }),
    );

    expect(event).toEqual({
      installationId: '4242',
      prUrl: PR_URL,
      snapshot: {
        number: 212,
        state: 'merged',
        mergedAt: new Date('2026-10-07T10:28:00Z'),
        headSha: 'abc123',
        additions: 38,
        deletions: 12,
        changedFiles: 4,
      },
    });
  });

  it('tells a closed-without-merge pull request apart from a merged one', () => {
    const event = parseGithubPullRequestSnapshotPayload(
      webhook('closed', { state: 'closed', merged: false, merged_at: null }),
    );
    expect(event?.snapshot.state).toBe('closed');
    expect(event?.snapshot.mergedAt).toBeNull();
  });

  it('ignores payloads without an installation or pull request URL', () => {
    expect(parseGithubPullRequestSnapshotPayload({ action: 'closed' })).toBeNull();
    expect(
      parseGithubPullRequestSnapshotPayload({
        action: 'closed',
        pull_request: { html_url: PR_URL },
      }),
    ).toBeNull();
  });

  it('resolves state from merged flags first', () => {
    expect(resolvePullRequestState({ state: 'closed', merged: true })).toBe('merged');
    expect(resolvePullRequestState({ state: 'closed', mergedAt: '2026-10-07T10:28:00Z' })).toBe(
      'merged',
    );
    expect(resolvePullRequestState({ state: 'open' })).toBe('open');
    expect(resolvePullRequestState({})).toBe('open');
  });

  it('falls back to the number in the URL and drops an unreadable merge date', () => {
    const snapshot = snapshotFromGithubFacts({ state: 'open', mergedAt: 'not a date' }, PR_URL);
    expect(snapshot.number).toBe(212);
    expect(snapshot.mergedAt).toBeNull();
    // An unreadable mergedAt still means GitHub said it merged.
    expect(snapshot.state).toBe('merged');
  });

  it('keeps stored diff stats when a webhook leaves them out', () => {
    const checkedAt = new Date('2026-10-07T11:00:00Z');
    const columns = snapshotToRunColumns(
      snapshotFromGithubFacts({ state: 'open' }, PR_URL),
      checkedAt,
    );
    expect(columns).toEqual({
      prState: 'open',
      prMergedAt: null,
      prCheckedAt: checkedAt,
      prNumber: 212,
    });
  });

  it('refreshes only open pull requests whose snapshot is stale', () => {
    const now = new Date('2026-10-07T11:00:00Z');
    const minuteAgo = new Date('2026-10-07T10:59:00Z');
    const base = { prUrl: PR_URL, prState: 'open' as const, prCheckedAt: minuteAgo };

    expect(needsPullRequestRefresh(base, now, 30_000)).toBe(true);
    expect(needsPullRequestRefresh(base, now, 5 * 60_000)).toBe(false);
    expect(needsPullRequestRefresh({ ...base, prCheckedAt: null }, now, 60_000)).toBe(true);
    expect(needsPullRequestRefresh({ ...base, prState: 'merged' }, now, 0)).toBe(false);
    expect(needsPullRequestRefresh({ ...base, prState: 'closed' }, now, 0)).toBe(false);
    expect(needsPullRequestRefresh({ ...base, prUrl: null }, now, 0)).toBe(false);
  });
});
