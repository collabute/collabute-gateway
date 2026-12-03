const AUDIO_CHUNK_PATH = /^\/api\/meetings\/[^/]+\/audio\/chunks(?:\?|$)/i;
/** A finished Flow take: up to about eight minutes of 16 kHz WAV, base64. */
const FLOW_TRANSCRIBE_PATH = /^\/api\/ai\/flow-transcribe(?:\?|$)/i;
const CHAT_PATH = /^\/api\/chat(?:\/stream)?(?:\?|$)/i;
const HOME_CHAT_SESSION_SYNC_PATH = /^\/api\/chat\/home\/sessions\/[^/]+\/sync(?:\?|$)/i;
/** Browser agent results (page markdown, fill echoes) run past 100kb. Matches meeting-service's 1mb. */
const CHAT_CLIENT_TOOL_RESULT_PATH = /^\/api\/chat\/client-tool-result(?:\?|$)/i;
/** Granola CSV exports embed full transcripts, so they run tens of MB. */
const GRANOLA_CSV_PREVIEW_PATH = /^\/api\/granola\/import\/preview-csv(?:\?|$)/i;
/** The admin email composer saves whole MJML/HTML emails and pasted recipient lists. */
const EMAIL_COMPOSER_PATH = /^\/api\/platform-admin\/email-composer\//i;

export function jsonBodyLimitFor(url: string | undefined): string {
  if (url && CHAT_PATH.test(url)) return '50mb';
  if (url && HOME_CHAT_SESSION_SYNC_PATH.test(url)) return '1mb';
  if (url && CHAT_CLIENT_TOOL_RESULT_PATH.test(url)) return '1mb';
  if (url && AUDIO_CHUNK_PATH.test(url)) return '20mb';
  if (url && FLOW_TRANSCRIBE_PATH.test(url)) return '25mb';
  if (url && GRANOLA_CSV_PREVIEW_PATH.test(url)) return '50mb';
  if (url && EMAIL_COMPOSER_PATH.test(url)) return '2mb';
  return '100kb';
}
