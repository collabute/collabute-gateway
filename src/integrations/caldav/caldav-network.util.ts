import { lookup } from 'node:dns/promises';
import { BlockList, isIP } from 'node:net';

const MAX_REDIRECTS = 5;
const REQUEST_TIMEOUT_MS = 15_000;

const blockedAddresses = new BlockList();
for (const [network, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
] as const) {
  blockedAddresses.addSubnet(network, prefix, 'ipv4');
}
for (const [network, prefix] of [
  ['::', 128],
  ['::1', 128],
  ['64:ff9b::', 96],
  ['100::', 64],
  ['2001:db8::', 32],
  ['fc00::', 7],
  ['fe80::', 10],
  ['ff00::', 8],
] as const) {
  blockedAddresses.addSubnet(network, prefix, 'ipv6');
}

export type CaldavNetworkErrorKind = 'blocked_address' | 'invalid_url' | 'dns_failed';

export class CaldavNetworkError extends Error {
  constructor(
    public readonly kind: CaldavNetworkErrorKind,
    message: string,
  ) {
    super(message);
    this.name = 'CaldavNetworkError';
  }
}

export function isBlockedAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) return blockedAddresses.check(address, 'ipv4');
  if (family === 6) {
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address);
    if (mapped) return blockedAddresses.check(mapped[1], 'ipv4');
    return blockedAddresses.check(address, 'ipv6');
  }
  return true;
}

/**
 * Rejects URLs that are not https (http only outside production) or whose
 * host resolves to a private, loopback, link-local or otherwise reserved
 * address. User-supplied CalDAV servers are fetched from inside our network,
 * so every hop must pass this check.
 */
export async function assertPublicServerUrl(url: URL, allowHttp: boolean): Promise<void> {
  if (url.protocol !== 'https:' && !(allowHttp && url.protocol === 'http:')) {
    throw new CaldavNetworkError('invalid_url', 'Server URL must use https');
  }
  if (url.username || url.password) {
    throw new CaldavNetworkError('invalid_url', 'Server URL must not contain credentials');
  }

  const hostname = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (!hostname || hostname === 'localhost' || hostname.endsWith('.localhost')) {
    throw new CaldavNetworkError('blocked_address', 'Server address is not allowed');
  }

  if (isIP(hostname)) {
    if (isBlockedAddress(hostname)) {
      throw new CaldavNetworkError('blocked_address', 'Server address is not allowed');
    }
    return;
  }

  let addresses: { address: string }[];
  try {
    addresses = await lookup(hostname, { all: true, verbatim: true });
  } catch {
    throw new CaldavNetworkError('dns_failed', `Could not resolve ${hostname}`);
  }
  if (addresses.length === 0 || addresses.some(({ address }) => isBlockedAddress(address))) {
    throw new CaldavNetworkError('blocked_address', 'Server address is not allowed');
  }
}

/** What happened while talking to one CalDAV server, for error classification. */
export interface CaldavRequestTrace {
  statuses: number[];
  failures: Array<CaldavNetworkErrorKind | 'connect_failed'>;
  nonXmlSuccess: boolean;
}

export function createRequestTrace(): CaldavRequestTrace {
  return { statuses: [], failures: [], nonXmlSuccess: false };
}

/**
 * A fetch for tsdav that validates every request and redirect target with
 * assertPublicServerUrl, follows redirects itself, and records response codes
 * so failures can be classified.
 */
export function createGuardedFetch(options: {
  allowHttp: boolean;
  trace: CaldavRequestTrace;
}): typeof fetch {
  const guardedFetch = async (
    input: string | URL | Request,
    init: RequestInit = {},
  ): Promise<Response> => {
    let url = new URL(input instanceof Request ? input.url : input.toString());
    let method = init.method ?? 'GET';
    let body = init.body;
    const followRedirects = init.redirect !== 'manual';

    for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
      try {
        await assertPublicServerUrl(url, options.allowHttp);
      } catch (error) {
        if (error instanceof CaldavNetworkError) options.trace.failures.push(error.kind);
        throw error;
      }

      let response: Response;
      try {
        response = await fetch(url, {
          ...init,
          method,
          body,
          redirect: 'manual',
          signal: init.signal ?? AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        });
      } catch (error) {
        options.trace.failures.push('connect_failed');
        throw error;
      }
      options.trace.statuses.push(response.status);

      const location = response.headers.get('location');
      if (!followRedirects || response.status < 300 || response.status >= 400 || !location) {
        const contentType = response.headers.get('content-type')?.toLowerCase() ?? '';
        if (response.ok && method === 'PROPFIND' && !contentType.includes('xml')) {
          options.trace.nonXmlSuccess = true;
        }
        return response;
      }

      const next = new URL(location, url);
      // Never downgrade a redirect from https to http.
      if (url.protocol === 'https:' && next.protocol !== 'https:') {
        throw new CaldavNetworkError('blocked_address', 'Insecure redirect is not allowed');
      }
      await response.body?.cancel().catch(() => undefined);
      const switchesToGet =
        response.status === 303 ||
        (method === 'POST' && response.status !== 307 && response.status !== 308);
      if (switchesToGet) {
        method = 'GET';
        body = undefined;
      }
      url = next;
    }

    throw new CaldavNetworkError('invalid_url', 'Too many redirects');
  };

  return guardedFetch as typeof fetch;
}
