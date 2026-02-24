import { retrievalSearchRequestSchema } from './retrieval.schemas';

describe('retrievalSearchRequestSchema', () => {
  it('accepts home scope payload', () => {
    const parsed = retrievalSearchRequestSchema.safeParse({
      query: 'what should we build next',
      contextScope: 'home',
      topK: 12,
    });

    expect(parsed.success).toBe(true);
  });

  it('requires meetingId for meeting scope', () => {
    const parsed = retrievalSearchRequestSchema.safeParse({
      query: 'what happened in this meeting',
      contextScope: 'meeting',
    });

    expect(parsed.success).toBe(false);
  });

  it('rejects out-of-range topK', () => {
    const parsed = retrievalSearchRequestSchema.safeParse({
      query: 'q',
      contextScope: 'home',
      topK: 500,
    });

    expect(parsed.success).toBe(false);
  });
});
