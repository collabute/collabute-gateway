import { toCustomerFacingRunError } from './schedule-run-error';

describe('toCustomerFacingRunError', () => {
  it('strips worker / Inngest / meeting-service diagnostics', () => {
    expect(
      toCustomerFacingRunError(
        'Run was never picked up by the worker. Check that the meeting service is reachable and its Inngest app is synced.',
      ),
    ).toBe("This run didn't start in time. Try running it again.");
  });

  it('never returns the original backend text', () => {
    const mapped = toCustomerFacingRunError(
      'Failed to enqueue: Error: getaddrinfo ENOTFOUND inngest.com',
    );
    expect(mapped).not.toMatch(/inngest|enqueue|ENOTFOUND/i);
    expect(mapped).toBeTruthy();
  });

  it('maps timeouts without mentioning the worker', () => {
    expect(toCustomerFacingRunError('Run timed out before reporting a result.')).toBe(
      "This run took too long and was stopped. Try running it again.",
    );
  });

  it('returns null for empty errors', () => {
    expect(toCustomerFacingRunError(null)).toBeNull();
    expect(toCustomerFacingRunError('   ')).toBeNull();
  });
});
