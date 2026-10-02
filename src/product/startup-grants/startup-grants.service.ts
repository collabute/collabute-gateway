import { Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
import { Resend } from 'resend';
import { ConfigService } from '@/core/config/config.service';
import { formatEmailFromHeader } from '@/core/email/email-from';
import { DrizzleService } from '@/database/drizzle.service';
import { startupGrantApplications } from '@/database/schema';
import type { CreateStartupGrantInput } from './startup-grants.types';

const NOTIFY_EMAIL = 'team@collabute.com';

@Injectable()
export class StartupGrantsService {
  private readonly logger = new Logger(StartupGrantsService.name);

  constructor(
    private readonly drizzle: DrizzleService,
    private readonly configService: ConfigService,
  ) {}

  async createApplication(input: CreateStartupGrantInput): Promise<'created'> {
    if (input.website.trim().length > 0) {
      return 'created';
    }

    const apiKey = this.configService.get('RESEND_API_KEY')?.trim();
    if (!apiKey) {
      throw new ServiceUnavailableException(
        'Grant applications are temporarily unavailable. Please try again shortly.',
      );
    }

    const name = input.name.trim();
    const email = input.email.trim().toLowerCase();
    const company = input.company.trim();
    const site = input.site.trim();

    await this.drizzle.db.insert(startupGrantApplications).values({
      name,
      email,
      company,
      site,
    });

    const from = formatEmailFromHeader(
      this.configService.get('EMAIL_FROM_ADDRESS'),
      this.configService.get('EMAIL_FROM_NAME'),
    );
    try {
      const resend = new Resend(apiKey);
      const { error } = await resend.emails.send({
        from,
        to: NOTIFY_EMAIL,
        replyTo: email,
        subject: `[Collabute] Startup grant - ${name}`,
        text: [
          'Startup grant application',
          '',
          `Name: ${name}`,
          `Email: ${email}`,
          `Company: ${company}`,
          `Site: ${site}`,
        ].join('\n'),
      });
      if (error) {
        throw new Error(error.message);
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : 'unknown email error';
      this.logger.error(`Startup grant email failed: ${message}`);
      throw new ServiceUnavailableException(
        'We saved your application, but the notice did not send. We will still review it.',
      );
    }

    return 'created';
  }
}
