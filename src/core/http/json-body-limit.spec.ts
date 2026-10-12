import { isRecallCaptureWebhookUrl, jsonBodyLimitFor } from './json-body-limit';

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
  });

  it('uses the Recall limit and raw-body classification only for the exact webhook path', () => {
    expect(jsonBodyLimitFor('/api/capture/webhooks/recall')).toBe('256kb');
    expect(jsonBodyLimitFor('/api/capture/webhooks/recall?source=recall')).toBe('256kb');
    expect(isRecallCaptureWebhookUrl('/api/capture/webhooks/recall?source=recall')).toBe(true);

    expect(jsonBodyLimitFor('/api/capture/webhooks/recall/extra')).toBe('100kb');
    expect(isRecallCaptureWebhookUrl('/api/capture/webhooks/recall/extra')).toBe(false);
    expect(jsonBodyLimitFor('/api/capture/webhooks/recallish')).toBe('100kb');
  });

  it('keeps unrelated JSON requests conservative', () => {
    expect(jsonBodyLimitFor('/api/meetings')).toBe('100kb');
    expect(jsonBodyLimitFor('/api/chatty')).toBe('100kb');
    expect(jsonBodyLimitFor('/api/chat-anything?retry=1')).toBe('100kb');
    expect(jsonBodyLimitFor('/api/chat/confirm-action')).toBe('100kb');
    expect(jsonBodyLimitFor('/api/chat/stream/extra')).toBe('100kb');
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
