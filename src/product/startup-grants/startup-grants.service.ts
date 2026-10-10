import { Injectable, Logger, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import { Resend } from 'resend';
import { ConfigService } from '@/core/config/config.service';
import { formatEmailFromHeader } from '@/core/email/email-from';
import { StartupGrantDecisionEmail } from '@/core/email/templates/startup-grant-decision';
import { DrizzleService } from '@/database/drizzle.service';
import { startupGrantApplications } from '@/database/schema';
import { startupGrantDecisionMessage, type GrantDecision } from './startup-grant-decision';
import type { CreateStartupGrantInput } from './startup-grants.types';

const NOTIFY_EMAIL = 'team@collabute.com';

/** Blank answers are stored as null rather than empty strings. */
function optionalText(value: string | undefined): string | null {
  const trimmed = value?.trim();
  return trimmed ? trimmed : null;
}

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
    const details = {
      role: optionalText(input.role),
      teamSize: optionalText(input.teamSize),
      stage: optionalText(input.stage),
      backer: optionalText(input.backer),
      useCase: optionalText(input.useCase),
      source: optionalText(input.source),
    };

    await this.drizzle.db.insert(startupGrantApplications).values({
      name,
      email,
      company,
      site,
      ...details,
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
          `Role: ${details.role ?? '-'}`,
          '',
          `Company: ${company}`,
          `Site: ${site}`,
          `Team size: ${details.teamSize ?? '-'}`,
          `Stage: ${details.stage ?? '-'}`,
          `Accelerator or lead investor: ${details.backer ?? '-'}`,
          `Heard about us: ${details.source ?? '-'}`,
          '',
          'What they will use Collabute for:',
          details.useCase ?? '-',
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

  async decideApplication(id: string, decision: GrantDecision) {
    const [existing] = await this.drizzle.db
      .select()
      .from(startupGrantApplications)
      .where(eq(startupGrantApplications.id, id))
      .limit(1);

    if (!existing) {
      throw new NotFoundException('Application not found.');
    }

    if (existing.status === decision) {
      return existing;
    }

    await this.sendDecision({
      name: existing.name,
      email: existing.email,
      company: existing.company,
      decision,
    });

    const [updated] = await this.drizzle.db
      .update(startupGrantApplications)
      .set({ status: decision, decidedAt: new Date() })
      .where(eq(startupGrantApplications.id, id))
      .returning();

    if (!updated) {
      throw new NotFoundException('Application not found.');
    }

    return updated;
  }

  private async sendDecision(input: {
    name: string;
    email: string;
    company: string;
    decision: GrantDecision;
  }) {
    const apiKey = this.configService.get('RESEND_API_KEY')?.trim();
    if (!apiKey) {
      throw new ServiceUnavailableException('The decision email could not be sent.');
    }

    const message = startupGrantDecisionMessage(input);
    const from = formatEmailFromHeader(
      this.configService.get('EMAIL_FROM_ADDRESS'),
      this.configService.get('EMAIL_FROM_NAME'),
    );
    const resend = new Resend(apiKey);
    const { error } = await resend.emails.send({
      from,
      to: input.email,
      subject: message.subject,
      react: StartupGrantDecisionEmail(input),
    });

    if (error) {
      this.logger.error(`Startup grant decision email failed: ${error.message}`);
      throw new ServiceUnavailableException('The decision email could not be sent.');
    }
  }
}
