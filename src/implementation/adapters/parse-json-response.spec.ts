import { toCodingAgentApiError } from './parse-json-response';

describe('toCodingAgentApiError', () => {
  it('reads each vendor error shape', () => {
    expect(
      toCodingAgentApiError('Cursor', 400, { error: { code: 'bad', message: 'Bad repo' } }),
    ).toMatchObject({ message: 'Bad repo', code: 'bad', status: 400 });
    expect(toCodingAgentApiError('Tembo', 404, { error: 'Session not found' }).message).toBe(
      'Session not found',
    );
    expect(
      toCodingAgentApiError('Devin', 403, { detail: 'Forbidden', error_code: 'user_frozen' }),
    ).toMatchObject({ message: 'Forbidden', code: 'user_frozen' });
  });

  it('spells out validation errors instead of a bare status', () => {
    expect(
      toCodingAgentApiError('Devin', 422, {
        detail: [{ loc: ['body', 'repos', 0], msg: 'Invalid repository' }],
      }).message,
    ).toBe('repos.0: Invalid repository');
    expect(
      toCodingAgentApiError('Devin', 422, {
        detail: 'Validation failed',
        errors: [{ loc: ['body', 'title'], msg: 'Too long' }],
      }).message,
    ).toBe('Validation failed: title: Too long');
    expect(toCodingAgentApiError('Devin', 500, {}).message).toBe('Devin API 500');
  });
});
