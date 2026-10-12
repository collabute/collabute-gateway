const AUDIO_CHUNK_PATH = /^\/api\/meetings\/[^/]+\/audio\/chunks(?:\?|$)/i;
const CHAT_PATH = /^\/api\/chat(?:\/stream)?(?:\?|$)/i;
const HOME_CHAT_SESSION_SYNC_PATH = /^\/api\/chat\/home\/sessions\/[^/]+\/sync(?:\?|$)/i;
/** Browser agent results (page markdown, fill echoes) run past 100kb. Matches meeting-service's 1mb. */
const CHAT_CLIENT_TOOL_RESULT_PATH = /^\/api\/chat\/client-tool-result(?:\?|$)/i;
const RECALL_CAPTURE_WEBHOOK_PATH = /^\/api\/capture\/webhooks\/recall(?:\?[^#]*)?$/;
/** Granola CSV exports embed full transcripts, so they run tens of MB. */
const GRANOLA_CSV_PREVIEW_PATH = /^\/api\/granola\/import\/preview-csv(?:\?|$)/i;

export function isRecallCaptureWebhookUrl(url: string | undefined): boolean {
  return Boolean(url && RECALL_CAPTURE_WEBHOOK_PATH.test(url));
}

export function jsonBodyLimitFor(url: string | undefined): string {
  if (isRecallCaptureWebhookUrl(url)) return '256kb';
  if (url && CHAT_PATH.test(url)) return '50mb';
  if (url && HOME_CHAT_SESSION_SYNC_PATH.test(url)) return '1mb';
  if (url && CHAT_CLIENT_TOOL_RESULT_PATH.test(url)) return '1mb';
  if (url && AUDIO_CHUNK_PATH.test(url)) return '20mb';
  if (url && GRANOLA_CSV_PREVIEW_PATH.test(url)) return '50mb';
  return '100kb';
}
