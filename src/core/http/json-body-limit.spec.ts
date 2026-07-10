import { jsonBodyLimitFor } from './json-body-limit';

describe('jsonBodyLimitFor', () => {
  it('allows bounded inline chat files', () => {
    expect(jsonBodyLimitFor('/api/chat/stream')).toBe('50mb');
    expect(jsonBodyLimitFor('/api/chat/stream?retry=1')).toBe('50mb');
    expect(jsonBodyLimitFor('/api/chat')).toBe('50mb');
    expect(jsonBodyLimitFor('/api/chat?retry=1')).toBe('50mb');
  });

  it('allows high-quality audio chunks on the real public route', () => {
    expect(jsonBodyLimitFor('/api/meetings/meeting-1/audio/chunks')).toBe('20mb');
    expect(jsonBodyLimitFor('/api/meetings/meeting-1/audio/chunks?retry=1')).toBe('20mb');
  });

  it('keeps unrelated JSON requests conservative', () => {
    expect(jsonBodyLimitFor('/api/meetings')).toBe('100kb');
    expect(jsonBodyLimitFor('/api/chatty')).toBe('100kb');
    expect(jsonBodyLimitFor('/api/chat-anything?retry=1')).toBe('100kb');
    expect(jsonBodyLimitFor('/api/chat/confirm-action')).toBe('100kb');
    expect(jsonBodyLimitFor('/api/chat/home/sessions/session-1/sync')).toBe('100kb');
    expect(jsonBodyLimitFor('/api/chat/stream/extra')).toBe('100kb');
    expect(jsonBodyLimitFor(undefined)).toBe('100kb');
  });
});
