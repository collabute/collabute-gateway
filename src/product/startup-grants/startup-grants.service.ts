import {
  ConflictException,
  GoneException,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { createHash, randomBytes } from 'node:crypto';
import { and, eq, isNull, ne } from 'drizzle-orm';
import Stripe from 'stripe';
import { BillingService } from '@/commerce/billing/billing.service';
import { ConfigService } from '@/core/config/config.service';
import { formatEmailFromHeader } from '@/core/email/email-from';
import { MailerService } from '@/core/email/mailer.service';
import { StartupGrantDecisionEmail } from '@/core/email/templates/startup-grant-decision';
import { DrizzleService } from '@/database/drizzle.service';
import { startupGrantApplications } from '@/database/schema';
import { startupGrantDecisionMessage, type GrantDecision } from './startup-grant-decision';
import type { CreateStartupGrantInput } from './startup-grants.types';

const NOTIFY_EMAIL = 'team@collabute.com';
/** Live Stripe coupon: 100% off for 12 months. Each approved startup gets its own code for it. */
const GRANT_COUPON_ID = 'startup-grant-12mo';
const GRANT_CODE_VALID_DAYS = 365;
const DAY_MS = 24 * 60 * 60 * 1000;

/** A readable, single-use code such as MOONLIST-7K3Q9A. */
export function grantPromotionCode(company: string, suffix: string): string {
  const prefix = company
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .slice(0, 12);
  return `${prefix || 'STARTUP'}-${suffix}`;
}

/** Claim tokens are stored only as a SHA-256 hash, so a database read can't activate a grant. */
export function hashClaimToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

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
    private readonly billingService: BillingService,
    private readonly mailer: MailerService,
  ) {}

  async createApplication(input: CreateStartupGrantInput): Promise<'created'> {
    if (input.website.trim().length > 0) {
      return 'created';
    }

    if (!this.mailer.isConfigured()) {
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
      await this.mailer.send({
        from,
        to: NOTIFY_EMAIL,
        replyTo: email,
        subject: `[Collabute] Startup grant - ${name}`,
        template: 'startup-grant-application',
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

    // A decision is final: the applicant already got its email (and a grant code
    // if approved), so it can't be flipped afterwards.
    if (existing.status !== 'pending') {
      throw new ConflictException(`This application was already ${existing.status}.`);
    }

    let promotionCode: string | undefined;
    let claimUrl: string | undefined;
    if (decision === 'approved') {
      const promotion = await this.createGrantPromotionCode(existing);
      const claimToken = randomBytes(32).toString('base64url');
      // Store the code and link before emailing, so the link works as soon as it arrives.
      await this.drizzle.db
        .update(startupGrantApplications)
        .set({
          promotionCodeId: promotion.id,
          promotionCode: promotion.code,
          claimTokenHash: hashClaimToken(claimToken),
          claimExpiresAt: new Date(Date.now() + GRANT_CODE_VALID_DAYS * DAY_MS),
        })
        .where(eq(startupGrantApplications.id, id));
      promotionCode = promotion.code;
      claimUrl = this.claimUrl(claimToken);
    }

    await this.sendDecision({
      name: existing.name,
      email: existing.email,
      company: existing.company,
      decision,
      promotionCode,
      claimUrl,
    });

    const [updated] = await this.drizzle.db
      .update(startupGrantApplications)
      .set({ status: decision, decidedAt: new Date() })
      .where(
        and(eq(startupGrantApplications.id, id), eq(startupGrantApplications.status, 'pending')),
      )
      .returning();

    if (!updated) {
      throw new ConflictException('This application was already decided.');
    }

    return updated;
  }

  /**
   * Attaches an approved grant to the caller's workspace. Checkout then applies the
   * 12-months-free code automatically, and a workspace that already pays gets it now.
   */
  async claimGrant(
    userId: string,
    organizationId: string,
    token: string,
  ): Promise<{ company: string; appliedToSubscription: boolean }> {
    const [application] = await this.drizzle.db
      .select()
      .from(startupGrantApplications)
      .where(eq(startupGrantApplications.claimTokenHash, hashClaimToken(token)))
      .limit(1);

    if (!application || application.status !== 'approved' || !application.promotionCodeId) {
      throw new NotFoundException('This grant link is not valid.');
    }

    if (application.claimedOrganizationId && application.claimedOrganizationId !== organizationId) {
      throw new ConflictException('This grant is already active on another workspace.');
    }

    if (!application.claimedOrganizationId) {
      if (application.claimExpiresAt && application.claimExpiresAt.getTime() < Date.now()) {
        throw new GoneException('This grant link has expired.');
      }

      const [otherGrant] = await this.drizzle.db
        .select({ id: startupGrantApplications.id })
        .from(startupGrantApplications)
        .where(
          and(
            eq(startupGrantApplications.claimedOrganizationId, organizationId),
            ne(startupGrantApplications.id, application.id),
          ),
        )
        .limit(1);
      if (otherGrant) {
        throw new ConflictException('This workspace already has a startup grant.');
      }

      const [claimed] = await this.drizzle.db
        .update(startupGrantApplications)
        .set({ claimedOrganizationId: organizationId, claimedByUserId: userId, claimedAt: new Date() })
        .where(
          and(
            eq(startupGrantApplications.id, application.id),
            isNull(startupGrantApplications.claimedOrganizationId),
          ),
        )
        .returning({ id: startupGrantApplications.id });
      if (!claimed) {
        throw new ConflictException('This grant is already active on another workspace.');
      }
    }

    const appliedToSubscription =
      await this.billingService.applyStartupGrantToSubscription(organizationId);

    return { company: application.company, appliedToSubscription };
  }

  private claimUrl(token: string): string {
    const landingUrl = (this.configService.get('LANDING_URL') ?? 'https://collabute.ai').replace(
      /\/+$/,
      '',
    );
    return `${landingUrl}/startups/claim?token=${encodeURIComponent(token)}`;
  }

  private async createGrantPromotionCode(application: {
    id: string;
    company: string;
  }): Promise<{ id: string; code: string }> {
    const secretKey = this.configService.get('STRIPE_SECRET_KEY')?.trim();
    if (!secretKey) {
      throw new ServiceUnavailableException('The grant code could not be created.');
    }

    const stripe = new Stripe(secretKey, { apiVersion: '2025-08-27.basil' });
    const suffix = randomBytes(3).toString('hex').toUpperCase();
    try {
      const promotion = await stripe.promotionCodes.create({
        coupon: GRANT_COUPON_ID,
        code: grantPromotionCode(application.company, suffix),
        max_redemptions: 1,
        expires_at: Math.floor(Date.now() / 1000) + GRANT_CODE_VALID_DAYS * 24 * 60 * 60,
        metadata: { startup_grant_application_id: application.id },
      });
      return { id: promotion.id, code: promotion.code };
    } catch (error) {
      const message = error instanceof Error ? error.message : 'unknown Stripe error';
      this.logger.error(`Startup grant promotion code failed: ${message}`);
      throw new ServiceUnavailableException('The grant code could not be created.');
    }
  }

  private async sendDecision(input: {
    name: string;
    email: string;
    company: string;
    decision: GrantDecision;
    promotionCode?: string;
    claimUrl?: string;
  }) {
    if (!this.mailer.isConfigured()) {
      throw new ServiceUnavailableException('The decision email could not be sent.');
    }

    const message = startupGrantDecisionMessage(input);
    const from = formatEmailFromHeader(
      this.configService.get('EMAIL_FROM_ADDRESS'),
      this.configService.get('EMAIL_FROM_NAME'),
    );
    try {
      await this.mailer.send({
        from,
        to: input.email,
        subject: message.subject,
        react: StartupGrantDecisionEmail(input),
        template: 'startup-grant-decision',
      });
    } catch (error) {
      const reason = error instanceof Error ? error.message : 'unknown email error';
      this.logger.error(`Startup grant decision email failed: ${reason}`);
      throw new ServiceUnavailableException('The decision email could not be sent.');
    }
  }
}
