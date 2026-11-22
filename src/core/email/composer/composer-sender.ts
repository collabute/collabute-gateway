import { Injectable } from '@nestjs/common';
import { ConfigService } from '@/core/config/config.service';
import type { EmailContentFormat } from '@/database/schema';
import { formatEmailFromHeader } from '../email-from';
import { MailerService } from '../mailer.service';
import { signPreferenceToken } from '../preference-token';
import { applyMergeTags } from './merge-tags';

export const DEFAULT_COMPANY_ADDRESS = '8th Green, STE R, Dover, DE 19901, United States';
export const DEFAULT_REPLY_TO = 'behrooz@collabute.com';

export interface ComposedContent {
  format: EmailContentFormat;
  subject: string;
  html: string;
  text: string;
  fromName: string;
  replyTo: string;
}

export interface ComposerRecipient {
  userId: string | null;
  email: string;
  firstName: string | null;
  /** Extra merge values, e.g. automation event data. */
  values?: Record<string, string>;
}

export interface ComposerSendOptions {
  /** marketing: one-click unsubscribe headers. transactional: a preferences link only. */
  kind: 'marketing' | 'transactional';
  /** Analytics template name, e.g. `campaign` or `automation-welcome`. */
  template: string;
  tags: Record<string, string>;
  test?: boolean;
}

/** SES tag values allow letters, digits, `_` and `-` only. */
export function sesTagValue(value: string): string {
  return value.replace(/[^A-Za-z0-9_-]/g, '-').slice(0, 256);
}

/**
 * Renders merge tags per recipient and sends one email through SES with the
 * unsubscribe headers, Reply-To and analytics tags the admin composer uses.
 */
@Injectable()
export class ComposerSender {
  constructor(
    private readonly mailer: MailerService,
    private readonly configService: ConfigService,
  ) {}

  isConfigured(): boolean {
    return this.mailer.isConfigured();
  }

  fromHeader(fromName: string): string {
    return formatEmailFromHeader(this.configService.get('EMAIL_FROM_ADDRESS'), fromName);
  }

  async preferencesUrl(userId: string | null): Promise<string | null> {
    const secret = this.configService.get('EMAIL_PREFERENCE_TOKEN_SECRET');
    if (!userId || !secret) return null;
    const token = await signPreferenceToken(userId, secret);
    return `${this.configService.get('BACKEND_URL')}/email-preferences?token=${encodeURIComponent(token)}`;
  }

  appUrl(): string {
    const base = this.configService.get('LANDING_URL') ?? 'https://collabute.ai';
    return `${base.replace(/\/$/, '')}/app`;
  }

  async mergeValues(recipient: ComposerRecipient, replyTo: string): Promise<Record<string, string>> {
    const preferencesUrl = await this.preferencesUrl(recipient.userId);
    const unsubscribe = preferencesUrl ?? `mailto:${DEFAULT_REPLY_TO}?subject=Unsubscribe`;
    return {
      app_url: this.appUrl(),
      ...recipient.values,
      first_name: recipient.firstName ?? '',
      email: recipient.email,
      unsubscribe_url: unsubscribe,
      preferences_url: preferencesUrl ?? unsubscribe,
      company_address: DEFAULT_COMPANY_ADDRESS,
      reply_to_email: replyTo,
      current_year: String(new Date().getUTCFullYear()),
    };
  }

  async render(content: ComposedContent, recipient: ComposerRecipient) {
    const values = await this.mergeValues(recipient, content.replyTo);
    return {
      values,
      subject: applyMergeTags(content.subject, values, 'text'),
      html: applyMergeTags(content.html, values, 'html'),
      text: applyMergeTags(content.text, values, 'text'),
    };
  }

  async send(content: ComposedContent, recipient: ComposerRecipient, options: ComposerSendOptions) {
    const rendered = await this.render(content, recipient);
    const preferencesUrl = await this.preferencesUrl(recipient.userId);
    const headers =
      options.kind === 'marketing' && preferencesUrl && !options.test
        ? [
            { name: 'List-Unsubscribe', value: `<${preferencesUrl}>, <mailto:${DEFAULT_REPLY_TO}?subject=Unsubscribe>` },
            { name: 'List-Unsubscribe-Post', value: 'List-Unsubscribe=One-Click' },
          ]
        : undefined;

    return this.mailer.send({
      from: this.fromHeader(content.fromName),
      to: recipient.email,
      replyTo: content.replyTo,
      subject: options.test ? `[TEST] ${rendered.subject}` : rendered.subject,
      html: rendered.html || undefined,
      text: rendered.text || undefined,
      headers,
      template: options.template,
      userId: recipient.userId ?? undefined,
      tags: Object.entries(options.tags).map(([name, value]) => ({ name, value: sesTagValue(value) })),
    });
  }
}
