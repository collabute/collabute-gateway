import { jsonBodyLimitFor } from './json-body-limit';

describe('jsonBodyLimitFor', () => {
  it('allows bounded inline chat files', () => {
    expect(jsonBodyLimitFor('/api/chat/stream')).toBe('50mb');
    expect(jsonBodyLimitFor('/api/chat/stream?retry=1')).toBe('50mb');
    expect(jsonBodyLimitFor('/api/chat')).toBe('50mb');
    expect(jsonBodyLimitFor('/api/chat?retry=1')).toBe('50mb');
  });

  it('allows browser agent tool results up to the meeting-service limit', () => {
    expect(jsonBodyLimitFor('/api/chat/client-tool-result')).toBe('1mb');
    expect(jsonBodyLimitFor('/api/chat/client-tool-result?retry=1')).toBe('1mb');
    expect(jsonBodyLimitFor('/api/chat/client-tool-result/extra')).toBe('100kb');
  });

  it('allows high-quality audio chunks on the real public route', () => {
    expect(jsonBodyLimitFor('/api/meetings/meeting-1/audio/chunks')).toBe('20mb');
    expect(jsonBodyLimitFor('/api/meetings/meeting-1/audio/chunks?retry=1')).toBe('20mb');
    expect(jsonBodyLimitFor('/api/ai/flow-transcribe')).toBe('25mb');
    expect(jsonBodyLimitFor('/api/ai/flow-transcribe?retry=1')).toBe('25mb');
  });

  it('keeps unrelated JSON requests conservative', () => {
    expect(jsonBodyLimitFor('/api/meetings')).toBe('100kb');
    expect(jsonBodyLimitFor('/api/chatty')).toBe('100kb');
    expect(jsonBodyLimitFor('/api/chat-anything?retry=1')).toBe('100kb');
    expect(jsonBodyLimitFor('/api/chat/confirm-action')).toBe('100kb');
    expect(jsonBodyLimitFor('/api/chat/stream/extra')).toBe('100kb');
    expect(jsonBodyLimitFor('/api/capture/webhooks/recall')).toBe('100kb');
    expect(jsonBodyLimitFor(undefined)).toBe('100kb');
  });

  it('allows large Granola CSV exports only on the preview-csv route', () => {
    expect(jsonBodyLimitFor('/api/granola/import/preview-csv')).toBe('50mb');
    expect(jsonBodyLimitFor('/api/granola/import/preview-csv?retry=1')).toBe('50mb');
    expect(jsonBodyLimitFor('/api/granola/import/preview')).toBe('100kb');
    expect(jsonBodyLimitFor('/api/granola/connect')).toBe('100kb');
  });

  it('allows bounded pasted-text display metadata only on home session sync', () => {
    expect(jsonBodyLimitFor('/api/chat/home/sessions/session-1/sync')).toBe('1mb');
    expect(jsonBodyLimitFor('/api/chat/home/sessions/session-1/sync?retry=1')).toBe('1mb');
    expect(jsonBodyLimitFor('/api/chat/home/sessions/session-1/sync/extra')).toBe('100kb');
  });
});
