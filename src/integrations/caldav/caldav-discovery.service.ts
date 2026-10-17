import { Injectable, Logger } from '@nestjs/common';
import { resolveSrv, resolveTxt } from 'node:dns/promises';
import {
  createAccount,
  fetchCalendars,
  getBasicAuthHeaders,
  propfind,
  type DAVAccount,
  type DAVCalendar,
} from 'tsdav';
import { ConfigService } from '@/core/config/config.service';
import type { CaldavServerPreset } from '@/database/schema';
import {
  createGuardedFetch,
  createRequestTrace,
  type CaldavRequestTrace,
} from './caldav-network.util';
import {
  CALDAV_PRESET_URLS,
  ZOHO_HOST,
  type CaldavErrorCode,
  type DiscoveredCaldavAccount,
  type DiscoveredCaldavCalendar,
} from './caldav.types';

const DNS_TIMEOUT_MS = 3_000;
const WRITE_PRIVILEGES = /"(write|writeContent|bind|all)"/;

const PRESET_LABELS: Record<CaldavServerPreset, string> = {
  icloud: 'Apple',
  fastmail: 'Fastmail',
  yahoo: 'Yahoo',
  zoho: 'Zoho',
  nextcloud: 'Nextcloud',
  generic: 'The server',
};

const INVALID_CREDENTIALS_MESSAGES: Record<CaldavServerPreset, string> = {
  icloud:
    "Apple didn't accept that password. Use an app-specific password, not your Apple ID password.",
  fastmail:
    "Fastmail didn't accept that password. Use an app password with calendar (CalDAV) access.",
  yahoo:
    "Yahoo didn't accept that password. Generate an app password in your Yahoo account security settings.",
  zoho: "Zoho didn't accept that password. If you use two-factor authentication, use an application-specific password.",
  nextcloud:
    "Nextcloud didn't accept that username and password. If you use two-factor authentication, create an app password under Settings > Security.",
  generic: "The server didn't accept that username and password.",
};

export class CaldavConnectError extends Error {
  constructor(
    public readonly code: CaldavErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'CaldavConnectError';
  }
}

interface ServerCandidates {
  urls: string[];
  /** True when the URLs came from email-domain discovery, not the user. */
  discovered: boolean;
}

@Injectable()
export class CaldavDiscoveryService {
  private readonly logger = new Logger(CaldavDiscoveryService.name);
  private readonly allowHttp: boolean;

  constructor(config: ConfigService) {
    this.allowHttp = config.get('NODE_ENV') !== 'production';
  }

  /**
   * Logs in, discovers principal and calendar home, and lists the account's
   * event calendars. Throws CaldavConnectError with a user-facing message.
   */
  async discover(input: {
    preset: CaldavServerPreset;
    username: string;
    password: string;
    serverUrl?: string | null;
    /** Preset whose wording to use in error messages; defaults to `preset`. */
    messagePreset?: CaldavServerPreset;
  }): Promise<DiscoveredCaldavAccount> {
    const messagePreset = input.messagePreset ?? input.preset;
    const candidates = await this.resolveCandidates(input.preset, input.username, input.serverUrl);
    const errors: CaldavConnectError[] = [];

    for (const serverUrl of candidates.urls) {
      try {
        return await this.attempt(serverUrl, messagePreset, input.username, input.password);
      } catch (error) {
        const connectError =
          error instanceof CaldavConnectError ? error : this.unknownError(messagePreset);
        errors.push(connectError);
        if (connectError.code === 'invalid_credentials' || connectError.code === 'rate_limited') {
          throw connectError;
        }
      }
    }

    if (candidates.discovered) {
      throw new CaldavConnectError(
        'needs_server_url',
        "We couldn't find a CalDAV server for that email address. Enter your server URL.",
      );
    }
    throw errors[errors.length - 1] ?? this.unknownError(messagePreset);
  }

  async resolveCandidates(
    preset: CaldavServerPreset,
    username: string,
    serverUrl?: string | null,
  ): Promise<ServerCandidates> {
    const supplied = serverUrl?.trim() ? this.normalizeServerUrl(serverUrl) : null;

    switch (preset) {
      case 'icloud':
      case 'fastmail':
      case 'yahoo':
        return { urls: [CALDAV_PRESET_URLS[preset] as string], discovered: false };
      case 'zoho': {
        const regional = supplied && ZOHO_HOST.test(new URL(supplied).hostname);
        return {
          urls: [regional ? new URL(supplied).origin : (CALDAV_PRESET_URLS.zoho as string)],
          discovered: false,
        };
      }
      case 'nextcloud': {
        if (!supplied) {
          throw new CaldavConnectError('needs_server_url', 'Enter your Nextcloud server address.');
        }
        const url = new URL(supplied);
        if (!url.pathname.includes('/remote.php/dav')) {
          url.pathname = `${url.pathname.replace(/\/+$/, '')}/remote.php/dav`;
        }
        return { urls: [this.normalizeServerUrl(url.toString())], discovered: false };
      }
      case 'generic':
      default: {
        if (supplied) return { urls: [supplied], discovered: false };
        const domain = this.emailDomain(username);
        if (!domain) {
          throw new CaldavConnectError(
            'needs_server_url',
            'Enter your CalDAV server URL, or use your full email address as the username.',
          );
        }
        const srvUrls = await this.discoverFromDns(domain);
        const urls = [...srvUrls, `https://${domain}`];
        return { urls: urls.filter((url, index) => urls.indexOf(url) === index), discovered: true };
      }
    }
  }

  normalizeServerUrl(raw: string): string {
    const trimmed = raw.trim();
    const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
    let url: URL;
    try {
      url = new URL(withScheme);
    } catch {
      throw new CaldavConnectError('server_not_found', 'Enter a valid https:// server address.');
    }
    if (url.protocol !== 'https:' && !(this.allowHttp && url.protocol === 'http:')) {
      throw new CaldavConnectError(
        'server_not_found',
        'The server address must start with https://.',
      );
    }
    if (url.username || url.password) {
      throw new CaldavConnectError(
        'server_not_found',
        'Remove the username and password from the server address.',
      );
    }
    const path = url.pathname.replace(/\/+$/, '');
    return `${url.origin}${path}`;
  }

  private async attempt(
    serverUrl: string,
    preset: CaldavServerPreset,
    username: string,
    password: string,
  ): Promise<DiscoveredCaldavAccount> {
    const trace = createRequestTrace();
    const guardedFetch = createGuardedFetch({ allowHttp: this.allowHttp, trace });
    const credentials = { username, password };
    const headers = getBasicAuthHeaders(credentials);

    let account: DAVAccount;
    let calendars: DAVCalendar[];
    try {
      account = await createAccount({
        account: { accountType: 'caldav', serverUrl, credentials },
        headers,
        fetch: guardedFetch,
      });
      calendars = await fetchCalendars({
        account,
        headers,
        fetch: guardedFetch,
        props: {
          'c:calendar-description': {},
          'c:calendar-timezone': {},
          'd:displayname': {},
          'ca:calendar-color': {},
          'cs:getctag': {},
          'd:resourcetype': {},
          'c:supported-calendar-component-set': {},
          'd:sync-token': {},
          'd:current-user-privilege-set': {},
        },
        projectedProps: { currentUserPrivilegeSet: true },
      });
    } catch (error) {
      const classified = this.classify(error, trace, preset);
      this.logger.warn(
        `CalDAV discovery failed preset=${preset} host=${new URL(serverUrl).host} code=${classified.code} statuses=${trace.statuses.join(',')}`,
      );
      throw classified;
    }

    if (!account.principalUrl || !account.homeUrl) {
      throw new CaldavConnectError('not_caldav', "That address doesn't look like a CalDAV server.");
    }

    const principal = await this.fetchPrincipalDetails(account.principalUrl, headers, guardedFetch);

    return {
      serverUrl,
      principalUrl: account.principalUrl,
      calendarHomeUrl: account.homeUrl,
      email: principal.email ?? (username.includes('@') ? username.toLowerCase() : null),
      displayName: principal.displayName,
      calendars: calendars
        .map((calendar) => this.toDiscoveredCalendar(calendar))
        .filter((calendar): calendar is DiscoveredCaldavCalendar => calendar !== null),
    };
  }

  private toDiscoveredCalendar(calendar: DAVCalendar): DiscoveredCaldavCalendar | null {
    const components = calendar.components ?? [];
    if (components.length > 0 && !components.includes('VEVENT')) return null;

    const displayName =
      typeof calendar.displayName === 'string' && calendar.displayName.trim()
        ? calendar.displayName.trim()
        : null;
    const privileges = calendar.projectedProps?.currentUserPrivilegeSet;
    const readOnly =
      privileges !== undefined && privileges !== null
        ? !WRITE_PRIVILEGES.test(JSON.stringify(privileges))
        : false;

    return {
      url: calendar.url,
      displayName,
      color: this.textValue(calendar.calendarColor),
      timezone: this.timezoneId(calendar.timezone),
      readOnly,
    };
  }

  private async fetchPrincipalDetails(
    principalUrl: string,
    headers: Record<string, string>,
    guardedFetch: typeof fetch,
  ): Promise<{ email: string | null; displayName: string | null }> {
    try {
      const [response] = await propfind({
        url: principalUrl,
        props: { 'd:displayname': {}, 'c:calendar-user-address-set': {} },
        depth: '0',
        headers,
        fetch: guardedFetch,
      });
      if (!response?.ok) return { email: null, displayName: null };

      const props = (response.props ?? {}) as Record<string, unknown>;
      const addressSet = props.calendarUserAddressSet as { href?: unknown } | undefined;
      const hrefs = Array.isArray(addressSet?.href) ? addressSet.href : [addressSet?.href];
      const mailto = hrefs
        .map((href) => this.textValue(href))
        .find((href): href is string => Boolean(href?.toLowerCase().startsWith('mailto:')));

      return {
        email: mailto ? mailto.slice('mailto:'.length).trim().toLowerCase() || null : null,
        displayName: this.textValue(props.displayname),
      };
    } catch {
      return { email: null, displayName: null };
    }
  }

  private classify(
    error: unknown,
    trace: CaldavRequestTrace,
    preset: CaldavServerPreset,
  ): CaldavConnectError {
    const message = error instanceof Error ? error.message : String(error);
    const sawMultistatus = trace.statuses.includes(207);

    if (trace.statuses.includes(429)) {
      return new CaldavConnectError(
        'rate_limited',
        `${PRESET_LABELS[preset]} is limiting connection attempts. Wait a few minutes and try again.`,
      );
    }
    if (
      message.startsWith('Invalid credentials') ||
      (!sawMultistatus && (trace.statuses.includes(401) || trace.statuses.includes(403)))
    ) {
      return new CaldavConnectError('invalid_credentials', INVALID_CREDENTIALS_MESSAGES[preset]);
    }
    if (trace.failures.includes('blocked_address') || trace.failures.includes('invalid_url')) {
      return new CaldavConnectError(
        'server_not_found',
        "That server address can't be used. Enter the public https:// address of your CalDAV server.",
      );
    }
    if (
      trace.statuses.length === 0 &&
      (trace.failures.includes('dns_failed') || trace.failures.includes('connect_failed'))
    ) {
      return new CaldavConnectError(
        'server_not_found',
        "We couldn't reach that server. Check the address and try again.",
      );
    }
    if (
      trace.nonXmlSuccess ||
      /cannot find (principalUrl|homeUrl)|discovery failed|missing resourcetype/i.test(message) ||
      trace.statuses.some((status) => [404, 405, 501].includes(status))
    ) {
      return new CaldavConnectError(
        'not_caldav',
        "That address doesn't look like a CalDAV server.",
      );
    }
    return this.unknownError(preset);
  }

  private unknownError(preset: CaldavServerPreset): CaldavConnectError {
    return new CaldavConnectError(
      'unknown',
      `Something went wrong connecting to ${preset === 'generic' ? 'the calendar server' : PRESET_LABELS[preset]}. Try again.`,
    );
  }

  private emailDomain(username: string): string | null {
    const at = username.lastIndexOf('@');
    if (at < 0) return null;
    const domain = username
      .slice(at + 1)
      .trim()
      .toLowerCase();
    return /^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(domain) ? domain : null;
  }

  /** RFC 6764 SRV lookup (_caldavs._tcp) with the optional TXT path. */
  private async discoverFromDns(domain: string): Promise<string[]> {
    const name = `_caldavs._tcp.${domain}`;
    const records = await this.withTimeout(resolveSrv(name)).catch(() => null);
    if (!records?.length) return [];

    const txt = await this.withTimeout(resolveTxt(name)).catch(() => null);
    const pathEntry = txt
      ?.map((chunks) => chunks.join(''))
      .find((entry) => entry.toLowerCase().startsWith('path='));
    const path = pathEntry ? pathEntry.slice('path='.length).trim() : '';

    return [...records]
      .filter((record) => record.name && record.name !== '.')
      .sort((a, b) => a.priority - b.priority || b.weight - a.weight)
      .slice(0, 3)
      .map((record) => {
        const host = record.name.replace(/\.$/, '');
        const port = record.port && record.port !== 443 ? `:${record.port}` : '';
        const suffix = path.startsWith('/') ? path.replace(/\/+$/, '') : '';
        return `https://${host}${port}${suffix}`;
      });
  }

  private withTimeout<T>(promise: Promise<T>): Promise<T> {
    let timeout: ReturnType<typeof setTimeout> | undefined;
    return Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timeout = setTimeout(() => reject(new Error('DNS lookup timed out')), DNS_TIMEOUT_MS);
      }),
    ]).finally(() => {
      if (timeout) clearTimeout(timeout);
    });
  }

  private textValue(value: unknown): string | null {
    if (typeof value === 'string') return value.trim() || null;
    if (value && typeof value === 'object') {
      const record = value as { _text?: unknown; _cdata?: unknown };
      const text = record._text ?? record._cdata;
      if (typeof text === 'string' || typeof text === 'number') return String(text).trim() || null;
    }
    return null;
  }

  private timezoneId(value: string | undefined): string | null {
    if (!value) return null;
    const match = /TZID:([^\r\n]+)/.exec(value);
    if (match) return match[1].trim() || null;
    return /^[A-Za-z_]+\/[A-Za-z_+-]+/.test(value.trim()) ? value.trim() : null;
  }
}
