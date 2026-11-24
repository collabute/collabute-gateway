import { Injectable, Logger } from '@nestjs/common';
import { and, asc, eq } from 'drizzle-orm';
import type Stripe from 'stripe';
import { DrizzleService } from '@/database/drizzle.service';
import type { Database } from '@/database/pool';
import { emailAutomationEvents, member, organizationBilling, userBilling } from '@/database/schema';
import type { AutomationEventKey } from './automation-catalog';

export interface AutomationEventInput {
  name: AutomationEventKey;
  /** Who the email goes to. A non-user (an invitee) is identified by email only. */
  userId?: string | null;
  email?: string | null;
  data?: Record<string, string>;
  /** Makes recording idempotent, e.g. the Stripe event id. */
  dedupeKey: string;
  occurredAt?: Date;
}

/**
 * Records a domain event that email automations can start from. It is a
 * single idempotent insert; the email runner picks it up within seconds.
 * Never throws: an automation must not break signup, billing or invites.
 */
export async function recordAutomationEvent(
  db: Database,
  input: AutomationEventInput,
  logger?: Pick<Logger, 'warn'>,
): Promise<void> {
  if (!input.userId && !input.email) return;
  try {
    await db
      .insert(emailAutomationEvents)
      .values({
        name: input.name,
        userId: input.userId ?? null,
        email: input.email?.trim().toLowerCase() || null,
        data: input.data ?? {},
        dedupeKey: input.dedupeKey,
        occurredAt: input.occurredAt ?? new Date(),
      })
      .onConflictDoNothing({ target: emailAutomationEvents.dedupeKey });
  } catch (error) {
    logger?.warn(
      `Automation event ${input.name} not recorded: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

const RECOVERY_STATUSES = new Set(['past_due', 'unpaid']);

/** The automation event a Stripe webhook event stands for, if any. Pure, for tests. */
export function automationEventForStripe(
  event: Stripe.Event,
): { name: AutomationEventKey; customerId: string; data: Record<string, string>; dedupeKey: string } | null {
  const object = event.data.object as { customer?: unknown };
  const customerId = typeof object.customer === 'string' ? object.customer : null;
  if (!customerId) return null;

  switch (event.type) {
    case 'customer.subscription.created': {
      const subscription = event.data.object as Stripe.Subscription;
      if (subscription.status !== 'active') return null;
      return { name: 'subscription.activated', customerId, data: {}, dedupeKey: `stripe:${event.id}` };
    }
    case 'customer.subscription.updated': {
      const subscription = event.data.object as Stripe.Subscription;
      const previous = (event.data.previous_attributes as { status?: string } | undefined)?.status;
      if (subscription.status !== 'active' || !previous || previous === 'active') return null;
      if (RECOVERY_STATUSES.has(previous)) return null;
      return { name: 'subscription.activated', customerId, data: {}, dedupeKey: `stripe:${event.id}` };
    }
    case 'customer.subscription.deleted':
      return { name: 'subscription.canceled', customerId, data: {}, dedupeKey: `stripe:${event.id}` };
    case 'customer.subscription.trial_will_end': {
      const subscription = event.data.object as Stripe.Subscription;
      const data: Record<string, string> = { subscription_id: subscription.id };
      if (subscription.trial_end) data.trial_end_at = new Date(subscription.trial_end * 1000).toISOString();
      return { name: 'trial.ending', customerId, data, dedupeKey: `stripe:trial-ending:${subscription.id}:${subscription.trial_end ?? ''}` };
    }
    case 'invoice.payment_failed': {
      const invoice = event.data.object as Stripe.Invoice;
      return { name: 'payment.failed', customerId, data: {}, dedupeKey: `stripe:payment-failed:${invoice.id}` };
    }
    default:
      return null;
  }
}

@Injectable()
export class AutomationEventsService {
  private readonly logger = new Logger(AutomationEventsService.name);

  constructor(private readonly drizzle: DrizzleService) {}

  record(input: AutomationEventInput): Promise<void> {
    return recordAutomationEvent(this.drizzle.db, input, this.logger);
  }

  /** Called by the Stripe webhook after signature verification. Never throws. */
  async recordStripeEvent(event: Stripe.Event): Promise<void> {
    try {
      const mapped = automationEventForStripe(event);
      if (!mapped) return;
      const userId = await this.userForCustomer(mapped.customerId);
      if (!userId) return;
      await this.record({
        name: mapped.name,
        userId,
        data: mapped.data,
        dedupeKey: mapped.dedupeKey,
        occurredAt: new Date(event.created * 1000),
      });
    } catch (error) {
      this.logger.warn(
        `Stripe event ${event.id} not recorded for automations: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  /** Personal plans map the customer to its user; workspace plans to the workspace owner. */
  private async userForCustomer(customerId: string): Promise<string | null> {
    const [personal] = await this.drizzle.db
      .select({ userId: userBilling.userId })
      .from(userBilling)
      .where(eq(userBilling.stripeCustomerId, customerId))
      .limit(1);
    if (personal) return personal.userId;

    const [owner] = await this.drizzle.db
      .select({ userId: member.userId })
      .from(organizationBilling)
      .innerJoin(member, eq(member.organizationId, organizationBilling.organizationId))
      .where(and(eq(organizationBilling.stripeCustomerId, customerId), eq(member.role, 'owner')))
      .orderBy(asc(member.createdAt))
      .limit(1);
    return owner?.userId ?? null;
  }
}
