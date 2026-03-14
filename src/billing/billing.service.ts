import { Injectable, Logger, ForbiddenException, BadRequestException } from '@nestjs/common';
import Stripe from 'stripe';
import { WorkOS } from '@workos-inc/node';
import { DrizzleService } from '@/database/drizzle.service';
import { ConfigService } from '@/config/config.service';
import type { Config } from '@/config/config.types';
import { organizationBilling } from '../database/schema/billing';
import { eq } from 'drizzle-orm';
import { isPaidStatus } from './billing-status';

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

    const subscribed = isPaidStatus(billing.status);

    return {
      subscribed,
      status: billing.status,
      currentPeriodEnd: billing.currentPeriodEnd?.toISOString(),
    };
  }

  async handleCheckoutCompleted(session: Stripe.Checkout.Session): Promise<void> {
    const metadataOrganizationId = session.metadata?.organizationId;
    const subscriptionId = typeof session.subscription === 'string' ? session.subscription : null;
    const customerId = typeof session.customer === 'string' ? session.customer : null;

    if (!subscriptionId || !customerId) {
      this.logger.warn('Checkout completed but missing required subscription/customer', {
        metadataOrganizationId,
        subscriptionId,
        customerId,
      });
      return;
    }

    const subscription = await this.getStripe().subscriptions.retrieve(subscriptionId);
    const resolvedOrganizationId = await this.resolveOrganizationId({
      metadataOrganizationId,
      subscriptionId,
      customerId,
    });
    if (!resolvedOrganizationId) {
      this.logger.warn('Checkout completed but no organization could be resolved', {
        metadataOrganizationId,
        subscriptionId,
        customerId,
      });
      return;
    }

    await this.upsertOrganizationBillingRecord({
      organizationId: resolvedOrganizationId,
      stripeCustomerId: customerId,
      stripeSubscriptionId: subscriptionId,
      status: subscription.status,
      currentPeriodEnd: this.getCurrentPeriodEndDate(subscription),
    });

    this.logger.log(`Billing updated for org ${resolvedOrganizationId}: ${subscription.status}`);
  }

  async handleSubscriptionCreated(subscription: Stripe.Subscription): Promise<void> {
    const metadataOrganizationId = subscription.metadata?.organizationId;
    const customerId = typeof subscription.customer === 'string' ? subscription.customer : null;
    if (!customerId) {
      this.logger.warn('Subscription created but missing customer id', {
        subscriptionId: subscription.id,
        metadataOrganizationId,
      });
      return;
    }

    const resolvedOrganizationId = await this.resolveOrganizationId({
      metadataOrganizationId,
      subscriptionId: subscription.id,
      customerId,
    });
    if (!resolvedOrganizationId) {
      this.logger.warn('Subscription created but no organization could be resolved', {
        subscriptionId: subscription.id,
        metadataOrganizationId,
        customerId,
      });
      return;
    }

    await this.upsertOrganizationBillingRecord({
      organizationId: resolvedOrganizationId,
      stripeCustomerId: customerId,
      stripeSubscriptionId: subscription.id,
      status: subscription.status,
      currentPeriodEnd: this.getCurrentPeriodEndDate(subscription),
    });

    this.logger.log(`Billing created from subscription.created for org ${resolvedOrganizationId}`);
  }

  async handleSubscriptionUpdated(subscription: Stripe.Subscription): Promise<void> {
    const metadataOrganizationId = subscription.metadata?.organizationId;
    const customerId = typeof subscription.customer === 'string' ? subscription.customer : null;
    const resolvedOrganizationId = await this.resolveOrganizationId({
      metadataOrganizationId,
      subscriptionId: subscription.id,
      customerId,
    });
    if (!resolvedOrganizationId) {
      this.logger.warn('Subscription updated but no org found', {
        subscriptionId: subscription.id,
        metadataOrganizationId,
        customerId,
      });
      return;
    }

    await this.upsertOrganizationBillingRecord({
      organizationId: resolvedOrganizationId,
      stripeCustomerId: customerId,
      stripeSubscriptionId: subscription.id,
      status: subscription.status,
      currentPeriodEnd: this.getCurrentPeriodEndDate(subscription),
    });

    this.logger.log(`Subscription ${subscription.id} updated: ${subscription.status}`);
  }

  async handleSubscriptionDeleted(subscription: Stripe.Subscription): Promise<void> {
    const customerId = typeof subscription.customer === 'string' ? subscription.customer : null;
    const billingBySub = await this.getBillingBySubscriptionId(subscription.id);
    const resolvedOrganizationId = await this.resolveOrganizationId({
      metadataOrganizationId: subscription.metadata?.organizationId,
      subscriptionId: subscription.id,
      customerId,
    });
    if (!resolvedOrganizationId) {
      this.logger.warn('Subscription deleted but not found in DB', {
        subscriptionId: subscription.id,
        customerId,
      });
      return;
    }

    await this.upsertOrganizationBillingRecord({
      organizationId: resolvedOrganizationId,
      stripeCustomerId: customerId ?? billingBySub?.stripeCustomerId ?? null,
      stripeSubscriptionId: null,
      status: 'canceled',
      currentPeriodEnd: null,
    });

    this.logger.log(`Subscription canceled for org ${resolvedOrganizationId}`);
  }

  private getCurrentPeriodEndDate(subscription: Stripe.Subscription): Date | null {
    const periodEnd = (subscription as { current_period_end?: number | null }).current_period_end;
    if (!periodEnd) {
      return null;
    }
    return new Date(periodEnd * 1000);
  }

  private async getBillingBySubscriptionId(subscriptionId: string) {
    const [billing] = await this.drizzle.db
      .select({
        organizationId: organizationBilling.organizationId,
        stripeCustomerId: organizationBilling.stripeCustomerId,
      })
      .from(organizationBilling)
      .where(eq(organizationBilling.stripeSubscriptionId, subscriptionId))
      .limit(1);
    return billing ?? null;
  }

  private async getBillingByCustomerId(customerId: string) {
    const [billing] = await this.drizzle.db
      .select({
        organizationId: organizationBilling.organizationId,
        stripeCustomerId: organizationBilling.stripeCustomerId,
      })
      .from(organizationBilling)
      .where(eq(organizationBilling.stripeCustomerId, customerId))
      .limit(1);
    return billing ?? null;
  }

  private async findOrganizationIdByWorkosStripeCustomer(
    customerId: string,
  ): Promise<string | null> {
    try {
      const orgs = await this.workos.organizations.listOrganizations({ limit: 100 });
      const allOrganizations = await orgs.autoPagination();
      const matchedOrganization = allOrganizations.find(
        (org) => org.stripeCustomerId === customerId,
      );
      return matchedOrganization?.id ?? null;
    } catch (error) {
      this.logger.warn(
        `Failed WorkOS org lookup by stripe customer ${customerId}: ${String(error)}`,
      );
      return null;
    }
  }

  private async resolveOrganizationId(args: {
    metadataOrganizationId?: string | null;
    subscriptionId?: string | null;
    customerId?: string | null;
  }): Promise<string | null> {
    if (args.metadataOrganizationId) {
      return args.metadataOrganizationId;
    }

    if (args.subscriptionId) {
      const billingBySubscription = await this.getBillingBySubscriptionId(args.subscriptionId);
      if (billingBySubscription?.organizationId) {
        return billingBySubscription.organizationId;
      }
    }

    if (args.customerId) {
      const billingByCustomer = await this.getBillingByCustomerId(args.customerId);
      if (billingByCustomer?.organizationId) {
        return billingByCustomer.organizationId;
      }

      const workosOrgId = await this.findOrganizationIdByWorkosStripeCustomer(args.customerId);
      if (workosOrgId) {
        return workosOrgId;
      }
    }

    return null;
  }

  private async upsertOrganizationBillingRecord(args: {
    organizationId: string;
    stripeCustomerId: string | null;
    stripeSubscriptionId: string | null;
    status: string;
    currentPeriodEnd: Date | null;
  }): Promise<void> {
    await this.drizzle.db
      .insert(organizationBilling)
      .values({
        organizationId: args.organizationId,
        stripeCustomerId: args.stripeCustomerId,
        stripeSubscriptionId: args.stripeSubscriptionId,
        status: args.status,
        currentPeriodEnd: args.currentPeriodEnd,
      })
      .onConflictDoUpdate({
        target: organizationBilling.organizationId,
        set: {
          stripeCustomerId: args.stripeCustomerId,
          stripeSubscriptionId: args.stripeSubscriptionId,
          status: args.status,
          currentPeriodEnd: args.currentPeriodEnd,
          updatedAt: new Date(),
        },
      });
  }
}
