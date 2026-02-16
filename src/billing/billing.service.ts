import { Injectable, Logger, ForbiddenException, BadRequestException } from '@nestjs/common';
import Stripe from 'stripe';
import { WorkOS } from '@workos-inc/node';
import { DrizzleService } from '@/database/drizzle.service';
import { ConfigService } from '@/config/config.service';
import type { Config } from '@/config/config.types';
import { organizationBilling } from '../database/schema/billing';
import { eq } from 'drizzle-orm';

export interface BillingStatus {
  subscribed: boolean;
  status?: string;
  currentPeriodEnd?: string;
  seats?: number;
}

@Injectable()
export class BillingService {
  private readonly logger = new Logger(BillingService.name);
  private readonly stripe: Stripe;
  private readonly workos: WorkOS;
  private readonly priceId: string;

  constructor(
    private readonly drizzle: DrizzleService,
    private readonly configService: ConfigService,
  ) {
    const secretKey = this.configService.get('STRIPE_SECRET_KEY' as keyof Config) as
      | string
      | undefined;
    const priceId = this.configService.get('STRIPE_PRICE_ID' as keyof Config) as string | undefined;
    this.stripe = secretKey
      ? new Stripe(secretKey, { apiVersion: '2025-08-27.basil' })
      : (null as unknown as Stripe);
    this.priceId = typeof priceId === 'string' ? priceId : '';
    this.workos = new WorkOS(this.configService.get('WORKOS_API_KEY'));
  }

  private getStripe(): Stripe {
    if (!this.stripe || !this.priceId) {
      throw new BadRequestException('Billing is not configured');
    }
    return this.stripe;
  }

  async createCheckoutSession(
    organizationId: string,
    userEmail: string,
    organizationName: string,
  ): Promise<{ url: string }> {
    const stripe = this.getStripe();
    let stripeCustomerId: string | undefined;

    try {
      const workosOrg = await this.workos.organizations.getOrganization(organizationId);
      stripeCustomerId = workosOrg.stripeCustomerId ?? undefined;
    } catch (error) {
      this.logger.warn(`Failed to fetch WorkOS org ${organizationId}: ${error}`);
    }

    if (!stripeCustomerId) {
      const customer = await stripe.customers.create({
        email: userEmail,
        name: organizationName,
        metadata: { organizationId },
      });
      stripeCustomerId = customer.id;

      await this.workos.organizations.updateOrganization({
        organization: organizationId,
        stripeCustomerId: customer.id,
      });
      this.logger.log(`Created Stripe customer ${customer.id} for org ${organizationId}`);
    }

    const session = await stripe.checkout.sessions.create({
      mode: 'subscription',
      customer: stripeCustomerId,
      line_items: [{ price: this.priceId }],
      subscription_data: {
        trial_period_days: 30,
        metadata: { organizationId },
      },
      success_url: 'collabute://billing/success?session_id={CHECKOUT_SESSION_ID}',
      cancel_url: 'collabute://billing/cancel',
      metadata: { organizationId },
    });

    if (!session.url) {
      throw new BadRequestException('Failed to create checkout session');
    }

    return { url: session.url };
  }

  async createPortalSession(organizationId: string, returnUrl: string): Promise<{ url: string }> {
    const stripe = this.getStripe();
    const [billing] = await this.drizzle.db
      .select({ stripeCustomerId: organizationBilling.stripeCustomerId })
      .from(organizationBilling)
      .where(eq(organizationBilling.organizationId, organizationId))
      .limit(1);

    if (!billing?.stripeCustomerId) {
      throw new ForbiddenException('No billing customer found. Subscribe first.');
    }

    const session = await stripe.billingPortal.sessions.create({
      customer: billing.stripeCustomerId,
      return_url: returnUrl,
    });

    return { url: session.url };
  }

  async getStatus(organizationId: string): Promise<BillingStatus> {
    const [billing] = await this.drizzle.db
      .select()
      .from(organizationBilling)
      .where(eq(organizationBilling.organizationId, organizationId))
      .limit(1);

    if (!billing?.stripeSubscriptionId || !billing.status) {
      return { subscribed: false };
    }

    const activeStatuses = ['trialing', 'active'] as const;
    const subscribed = activeStatuses.includes(billing.status as (typeof activeStatuses)[number]);

    return {
      subscribed,
      status: billing.status,
      currentPeriodEnd: billing.currentPeriodEnd?.toISOString(),
    };
  }

  async handleCheckoutCompleted(session: Stripe.Checkout.Session): Promise<void> {
    const organizationId = session.metadata?.organizationId;
    const subscriptionId = session.subscription as string | null;
    const customerId = session.customer as string | null;

    if (!organizationId || !subscriptionId || !customerId) {
      this.logger.warn('Checkout completed but missing metadata', {
        organizationId,
        subscriptionId,
        customerId,
      });
      return;
    }

    const subscription = await this.getStripe().subscriptions.retrieve(subscriptionId);
    const periodEnd = (subscription as { current_period_end?: number }).current_period_end;

    await this.drizzle.db
      .insert(organizationBilling)
      .values({
        organizationId,
        stripeCustomerId: customerId,
        stripeSubscriptionId: subscriptionId,
        status: subscription.status,
        currentPeriodEnd: periodEnd ? new Date(periodEnd * 1000) : null,
      })
      .onConflictDoUpdate({
        target: organizationBilling.organizationId,
        set: {
          stripeCustomerId: customerId,
          stripeSubscriptionId: subscriptionId,
          status: subscription.status,
          currentPeriodEnd: periodEnd ? new Date(periodEnd * 1000) : null,
          updatedAt: new Date(),
        },
      });

    this.logger.log(`Billing updated for org ${organizationId}: ${subscription.status}`);
  }

  async handleSubscriptionCreated(subscription: Stripe.Subscription): Promise<void> {
    const organizationId = subscription.metadata?.organizationId;
    const customerId = subscription.customer as string | null;

    if (!organizationId || !customerId) {
      this.logger.warn('Subscription created but missing metadata', {
        subscriptionId: subscription.id,
        organizationId,
      });
      return;
    }

    const periodEnd = (subscription as { current_period_end?: number }).current_period_end;
    await this.drizzle.db
      .insert(organizationBilling)
      .values({
        organizationId,
        stripeCustomerId: customerId,
        stripeSubscriptionId: subscription.id,
        status: subscription.status,
        currentPeriodEnd: periodEnd ? new Date(periodEnd * 1000) : null,
      })
      .onConflictDoUpdate({
        target: organizationBilling.organizationId,
        set: {
          stripeCustomerId: customerId,
          stripeSubscriptionId: subscription.id,
          status: subscription.status,
          currentPeriodEnd: periodEnd ? new Date(periodEnd * 1000) : null,
          updatedAt: new Date(),
        },
      });

    this.logger.log(`Billing created from subscription.created for org ${organizationId}`);
  }

  async handleSubscriptionUpdated(subscription: Stripe.Subscription): Promise<void> {
    const metadataOrgId = subscription.metadata?.organizationId;
    const [billingBySub] = await this.drizzle.db
      .select({ organizationId: organizationBilling.organizationId })
      .from(organizationBilling)
      .where(eq(organizationBilling.stripeSubscriptionId, subscription.id))
      .limit(1);

    const targetOrgId = metadataOrgId ?? billingBySub?.organizationId;
    if (!targetOrgId) {
      this.logger.warn('Subscription updated but no org found', {
        subscriptionId: subscription.id,
      });
      return;
    }

    const periodEnd = (subscription as { current_period_end?: number }).current_period_end;
    await this.drizzle.db
      .update(organizationBilling)
      .set({
        status: subscription.status,
        currentPeriodEnd: periodEnd ? new Date(periodEnd * 1000) : null,
        updatedAt: new Date(),
      })
      .where(eq(organizationBilling.organizationId, targetOrgId));

    this.logger.log(`Subscription ${subscription.id} updated: ${subscription.status}`);
  }

  async handleSubscriptionDeleted(subscription: Stripe.Subscription): Promise<void> {
    const [billing] = await this.drizzle.db
      .select()
      .from(organizationBilling)
      .where(eq(organizationBilling.stripeSubscriptionId, subscription.id))
      .limit(1);

    if (!billing) {
      this.logger.warn('Subscription deleted but not found in DB', {
        subscriptionId: subscription.id,
      });
      return;
    }

    await this.drizzle.db
      .update(organizationBilling)
      .set({
        status: 'canceled',
        stripeSubscriptionId: null,
        currentPeriodEnd: null,
        updatedAt: new Date(),
      })
      .where(eq(organizationBilling.organizationId, billing.organizationId));

    this.logger.log(`Subscription canceled for org ${billing.organizationId}`);
  }
}
