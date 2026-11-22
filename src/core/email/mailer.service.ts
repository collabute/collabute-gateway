import { Injectable, Logger, Optional } from '@nestjs/common';
import { SendEmailCommand, SESv2Client, type SendEmailCommandInput } from '@aws-sdk/client-sesv2';
import { render } from '@react-email/render';
import type { ReactElement } from 'react';
import { ConfigService } from '@/core/config/config.service';
import { EmailAnalyticsService } from './analytics/email-analytics.service';

const DEFAULT_SES_REGION = 'us-east-1';

export interface MailerTag {
  name: string;
  value: string;
}

export interface MailerSendInput {
  from: string;
  to: string | string[];
  cc?: string | string[];
  bcc?: string | string[];
  replyTo?: string | string[];
  subject: string;
  /** Rendered to HTML plus a plain-text alternative. */
  react?: ReactElement;
  html?: string;
  text?: string;
  /** SES message tags (letters, digits, `_` and `-` only). */
  tags?: MailerTag[];
  /** Extra headers, e.g. List-Unsubscribe and List-Unsubscribe-Post for bulk email. */
  headers?: Array<{ name: string; value: string }>;
  /** Template name shown in the admin email analytics, e.g. `support-reply`. */
  template?: string;
  /** The user and workspace the email is about, when known. */
  userId?: string;
  organizationId?: string;
}

export interface MailerSendResult {
  messageId: string;
}

function toList(value: string | string[] | undefined): string[] | undefined {
  if (value === undefined) return undefined;
  const list = (Array.isArray(value) ? value : [value]).filter((entry) => entry.trim().length > 0);
  return list.length > 0 ? list : undefined;
}

/**
 * Sends outbound email through AWS SES (SESv2 SendEmail). Credentials come
 * from the default AWS chain (instance or task role), never from config.
 */
@Injectable()
export class MailerService {
  private readonly logger = new Logger(MailerService.name);
  private readonly client: SESv2Client;
  private readonly configurationSetName: string | undefined;
  private readonly defaultReplyTo: string | undefined;

  constructor(
    private readonly configService: ConfigService,
    @Optional() private readonly analytics?: EmailAnalyticsService,
  ) {
    const region =
      this.configService.get('SES_REGION')?.trim() ||
      this.configService.get('AWS_REGION')?.trim() ||
      DEFAULT_SES_REGION;
    this.client = new SESv2Client({ region });
    this.configurationSetName = this.configService.get('SES_CONFIGURATION_SET')?.trim() || undefined;
    this.defaultReplyTo = this.configService.get('EMAIL_REPLY_TO')?.trim() || undefined;
  }

  /** Sending needs a From address on the verified SES domain. */
  isConfigured(): boolean {
    return Boolean(this.configService.get('EMAIL_FROM_ADDRESS')?.trim());
  }

  async send(input: MailerSendInput): Promise<MailerSendResult> {
    const to = toList(input.to);
    if (!to) {
      throw new Error('Email has no recipients');
    }

    let html = input.html;
    let text = input.text;
    if (input.react) {
      html = await render(input.react);
      text = text ?? (await render(input.react, { plainText: true }));
    }
    if (html === undefined && text === undefined) {
      throw new Error('Email has no body');
    }

    const command: SendEmailCommandInput = {
      FromEmailAddress: input.from,
      Destination: {
        ToAddresses: to,
        CcAddresses: toList(input.cc),
        BccAddresses: toList(input.bcc),
      },
      ReplyToAddresses: toList(input.replyTo) ?? toList(this.defaultReplyTo),
      Content: {
        Simple: {
          Subject: { Data: input.subject, Charset: 'UTF-8' },
          Body: {
            ...(html !== undefined ? { Html: { Data: html, Charset: 'UTF-8' } } : {}),
            ...(text !== undefined ? { Text: { Data: text, Charset: 'UTF-8' } } : {}),
          },
          ...(input.headers?.length
            ? { Headers: input.headers.map((header) => ({ Name: header.name, Value: header.value })) }
            : {}),
        },
      },
      ...(input.tags?.length
        ? { EmailTags: input.tags.map((tag) => ({ Name: tag.name, Value: tag.value })) }
        : {}),
      ...(this.configurationSetName ? { ConfigurationSetName: this.configurationSetName } : {}),
    };

    const response = await this.client.send(new SendEmailCommand(command));
    if (!response.MessageId) {
      throw new Error('SES accepted the email but returned no MessageId');
    }
    this.logger.debug(`Email sent via SES: ${response.MessageId}`);
    await this.record(input, response.MessageId, { to, html });
    return { messageId: response.MessageId };
  }

  /** A failure here is logged, never thrown: the email already went out. */
  private async record(
    input: MailerSendInput,
    messageId: string,
    rendered: { to: string[]; html: string | undefined },
  ): Promise<void> {
    if (!this.analytics) return;
    try {
      await this.analytics.recordSent({
        sesMessageId: messageId,
        template: input.template ?? 'other',
        subject: input.subject,
        from: input.from,
        to: rendered.to,
        cc: toList(input.cc),
        bcc: toList(input.bcc),
        userId: input.userId,
        organizationId: input.organizationId,
        tags: Object.fromEntries((input.tags ?? []).map((tag) => [tag.name, tag.value])),
        html: rendered.html,
      });
    } catch (error) {
      this.logger.warn(
        `Email ${messageId} sent but not recorded: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
}

/** `TASK_ASSIGNED` -> `task-assigned`. */
export function kebabTemplateName(value: string): string {
  return value.toLowerCase().replace(/_/g, '-');
}
