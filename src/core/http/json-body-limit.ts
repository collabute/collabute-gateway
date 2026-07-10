const AUDIO_CHUNK_PATH = /^\/api\/meetings\/[^/]+\/audio\/chunks(?:\?|$)/i;
const CHAT_PATH = /^\/api\/chat(?:\/stream)?(?:\?|$)/i;

export function jsonBodyLimitFor(url: string | undefined): string {
  if (url && CHAT_PATH.test(url)) return '50mb';
  if (url && AUDIO_CHUNK_PATH.test(url)) return '20mb';
  return '100kb';
}
