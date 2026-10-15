import { buildLaunchPrompt } from './launch-prompt';

describe('buildLaunchPrompt', () => {
  const base = {
    prompt: 'Implement logout',
    repoUrl: 'https://github.com/acme/web',
    baseBranch: 'main',
  };

  it('mentions Collabute MCP only when a server is attached', () => {
    expect(buildLaunchPrompt(base)).toBe('Implement logout');
    expect(
      buildLaunchPrompt({
        ...base,
        mcpServers: [{ name: 'collabute', url: 'https://api.collabute.ai/api/mcp' }],
      }),
    ).toContain('The "collabute" MCP server is attached to this run.');
  });

  it('drops internal task links and keeps web ones', () => {
    expect(buildLaunchPrompt({ ...base, issueUrl: 'collabute://tasks/1' })).toBe(
      'Implement logout',
    );
    expect(
      buildLaunchPrompt({ ...base, issueUrl: 'https://linear.app/acme/issue/ENG-1' }, ['Extra']),
    ).toBe('Implement logout\n\nRelated issue: https://linear.app/acme/issue/ENG-1\nExtra');
  });
});
