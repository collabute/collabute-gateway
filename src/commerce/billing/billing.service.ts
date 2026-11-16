import {
  BadRequestException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
} from '@nestjs/common';
import Stripe from 'stripe';
import { WorkOS } from '@workos-inc/node';
import { and, eq, gt, inArray, sql } from 'drizzle-orm';
import { DrizzleService } from '@/database/drizzle.service';
import { ConfigService } from '@/core/config/config.service';
import type { Config } from '@/core/config/config.types';
import {
  creditAccount,
  creditTransaction,
  invitation,
  member,
  organizationBilling,
  referral,
  startupGrantApplications,
  user,
  userBilling,
  type OrganizationBilling,
} from '@/database/schema';
import { isPaidStatus } from './billing-status';
import { EntitlementCacheService } from './entitlement-cache.service';
import { EmailService } from '@/core/email/email.service';
import {
  createCheckoutSchema,
  findBillingPlanForPriceId,
  getBillableSeatQuantity,
  getBillingPriceId,
  getBillingTierForTeamSize,
  getFallbackPaidTierForTeamSize,
  isBillingTierSufficient,
  isBillingV2Enabled,
  normalizeBillingInterval,
  normalizeBillingTier,
  toPublicBillingTier,
  type BillingInterval,
  type BillingPriceMatrix,
  type BillingStatus,
  type BillingTeamCounts,
  type BillingTier,
  type CreateCheckoutDto,
  type CreatePortalDto,
  type TeamBillingErrorPayload,
} from './billing.types';

const PENDING_INVITATION_STATUSES = ['pending', 'pending_approval'] as const;
const TRIAL_DAYS = 14;

type ManagedCheckoutSessionCreateParams = Stripe.Checkout.SessionCreateParams & {
  managed_payments: { enabled: true };
};

type ReservedMemberIdentity = {
  userId: string;
  email: string;
};

type PendingInvitationIdentity = {
  email: string;
};

function normalizeSeatEmail(email: string): string {
  return email.trim().toLowerCase();
}

export function calculateReservedTeamCounts(
  members: ReservedMemberIdentity[],
  pendingInvitations: PendingInvitationIdentity[],
): BillingTeamCounts {
  const acceptedUserIds = new Set(members.map((memberIdentity) => memberIdentity.userId));
  const acceptedEmails = new Set(
    members.map((memberIdentity) => normalizeSeatEmail(memberIdentity.email)),
  );
  const pendingInviteEmails = new Set(
    pendingInvitations
      .map((pendingInvitation) => normalizeSeatEmail(pendingInvitation.email))
      .filter((email) => !acceptedEmails.has(email)),
  );

  const acceptedMemberCount = acceptedUserIds.size;
  const pendingInviteCount = pendingInviteEmails.size;

  return {
    acceptedMemberCount,
    pendingInviteCount,
    billingTeamSize: acceptedMemberCount + pendingInviteCount,
  };
}

@Injectable()
export class BillingService {
  private readonly logger = new Logger(BillingService.name);
  private readonly stripe: Stripe | null;
  private readonly workos: WorkOS;
  private readonly priceMatrix: BillingPriceMatrix;
  /** Orgs with an in-flight background Stripe reconcile (dedupe). */
  private readonly reconcilingOrgs = new Set<string>();
  private readonly syncingSeatOrgs = new Set<string>();
  private readonly pendingSeatSyncOrgs = new Set<string>();

  constructor(
    private readonly drizzle: DrizzleService,
    private readonly configService: ConfigService,
    private readonly entitlementCache: EntitlementCacheService,
    private readonly emailService: EmailService,
  ) {
    const secretKey = this.configService.get('STRIPE_SECRET_KEY' as keyof Config) as
      | string
      | undefined;
    this.stripe = secretKey
      ? new Stripe(secretKey, { apiVersion: '2025-08-27.basil' })
      : null;
    this.workos = new WorkOS(this.configService.get('WORKOS_API_KEY'));
    this.priceMatrix = {
      small_teams: {
        monthly: this.configService.get('STRIPE_PRO_MONTHLY_PRICE_ID' as keyof Config) as
          | string
          | undefined,
        annual: this.configService.get(
          'STRIPE_PRO_ANNUAL_PRICE_ID' as keyof Config,
        ) as string | undefined,
      },
      big_teams: {
        monthly: this.configService.get(
          'STRIPE_BUSINESS_MONTHLY_PRICE_ID' as keyof Config,
        ) as string | undefined,
        annual: this.configService.get(
          'STRIPE_BUSINESS_ANNUAL_PRICE_ID' as keyof Config,
        ) as string | undefined,
      },
    };
  }

  private getStripe(): Stripe {
    if (!this.stripe) {
      throw new BadRequestException('Billing is not configured');
    }
    return this.stripe;
  }

  /**
   * Stops billing for an account being deleted: the user's personal plan and
   * every organization deleted along with it. Ends subscriptions immediately.
   */
  async cancelSubscriptionsForAccountDeletion(
    userId: string,
    organizationIds: string[],
  ): Promise<void> {
    const personal = await this.drizzle.db
      .select({ subscriptionId: userBilling.stripeSubscriptionId })
      .from(userBilling)
      .where(eq(userBilling.userId, userId));
    const organizations =
      organizationIds.length === 0
        ? []
        : await this.drizzle.db
            .select({ subscriptionId: organizationBilling.stripeSubscriptionId })
            .from(organizationBilling)
            .where(inArray(organizationBilling.organizationId, organizationIds));
    const subscriptionIds = [...personal, ...organizations]
      .map((row) => row.subscriptionId)
      .filter((id): id is string => Boolean(id));
    if (subscriptionIds.length === 0) return;

    const stripe = this.getStripe();
    for (const subscriptionId of subscriptionIds) {
      try {
        const subscription = await stripe.subscriptions.retrieve(subscriptionId);
        if (subscription.status === 'canceled' || subscription.status === 'incomplete_expired') {
          continue;
        }
        await stripe.subscriptions.cancel(subscriptionId);
      } catch (error) {
        if ((error as { code?: string }).code === 'resource_missing') continue;
        throw error;
      }
    }
  }

  async getReservedTeamCounts(organizationId: string): Promise<BillingTeamCounts> {
    const now = new Date();
    const [memberRows, inviteRows] = await Promise.all([
      this.drizzle.db
        .select({ userId: member.userId, email: user.email })
        .from(member)
        .innerJoin(user, eq(user.id, member.userId))
        .where(eq(member.organizationId, organizationId)),
      this.drizzle.db
        .select({ email: invitation.email })
        .from(invitation)
        .where(
          and(
            eq(invitation.organizationId, organizationId),
            inArray(invitation.status, [...PENDING_INVITATION_STATUSES]),
            gt(invitation.expiresAt, now),
          ),
        ),
    ]);

    return calculateReservedTeamCounts(memberRows, inviteRows);
  }

  async assertPlanAllowsReservedTeamSize(
    organizationId: string,
    billingTeamSize: number,
  ): Promise<void> {
    // Personal plans bill each user; team size no longer requires a plan.
    if (isBillingV2Enabled()) return;
    const status = await this.getStatus(organizationId);
    // Legacy Pro was flat-priced for up to five seats. Preserve that cap
    // without mutating its Price or quantity.
    const requiredTier =
      status.legacyPricing && billingTeamSize > 5
        ? 'big_teams'
        : getBillingTierForTeamSize(billingTeamSize);

    if (isBillingTierSufficient(status.currentTier, requiredTier)) {
      return;
    }

    const payload: TeamBillingErrorPayload = {
      code: 'PLAN_UPGRADE_REQUIRED',
      message: this.getPlanUpgradeMessage(requiredTier, billingTeamSize),
      requiredTier: toPublicBillingTier(requiredTier),
      billingTeamSize,
    };

    throw new HttpException(
      {
        code: payload.code,
        message: payload.message,
        details: {
          requiredTier: payload.requiredTier,
          billingTeamSize: payload.billingTeamSize,
        },
      },
      HttpStatus.PAYMENT_REQUIRED,
    );
  }

  async createCheckoutSession(
    organizationId: string,
    userEmail: string,
    organizationName: string,
    input: CreateCheckoutDto,
  ): Promise<{ url: string }> {
    const parsed = createCheckoutSchema.parse(input);
    const existingBilling = await this.getReconciledBillingRow(organizationId);

    if (existingBilling?.stripeSubscriptionId && isPaidStatus(existingBilling.status)) {
      throw new ForbiddenException('This workspace already has paid billing. Use the billing portal.');
    }

    const stripe = this.getStripe();
    const priceId = this.requirePriceId(parsed.targetTier, parsed.billingInterval);
    const counts = await this.getReservedTeamCounts(organizationId);
    const seatQuantity = getBillableSeatQuantity(
      parsed.targetTier,
      counts.billingTeamSize,
    );
    const stripeCustomerId = await this.ensureStripeCustomerId(
      organizationId,
      userEmail,
      organizationName,
      existingBilling?.stripeCustomerId ?? null,
    );

    try {
      await this.applyReferralCredits(organizationId, stripeCustomerId);
    } catch (error) {
      this.logger.warn(`Referral credits not applied for org ${organizationId}: ${String(error)}`);
    }

    // An open session holds its promotion code's single redemption until it expires,
    // 24 hours later. Starting over replaces any checkout they abandoned.
    await this.expireOpenCheckoutSessions(stripeCustomerId);

    // A claimed startup grant is applied for them, and they skip the trial: it would
    // only use up part of the 12 free months. Stripe allows discounts or promotion
    // code entry on a session, not both. Nothing is due for a year, so we don't ask
    // for a card: card mandates (India's e-mandates, for one) can fail on $0 setups.
    const grantPromotionCodeId = await this.findStartupGrantPromotionCodeId(organizationId);

    const checkoutParams: ManagedCheckoutSessionCreateParams = {
      mode: 'subscription',
      customer: stripeCustomerId,
      ...(grantPromotionCodeId
        ? {
            discounts: [{ promotion_code: grantPromotionCodeId }],
            payment_method_collection: 'if_required' as const,
          }
        : { allow_promotion_codes: true }),
      managed_payments: { enabled: true },
      line_items: [{ price: priceId, quantity: seatQuantity }],
      subscription_data: {
        ...(grantPromotionCodeId ? {} : { trial_period_days: TRIAL_DAYS }),
        metadata: this.buildSubscriptionMetadata(
          organizationId,
          parsed.targetTier,
          parsed.billingInterval,
        ),
      },
      success_url: 'collabute://billing/success?session_id={CHECKOUT_SESSION_ID}',
      cancel_url: 'collabute://billing/cancel',
      metadata: this.buildSubscriptionMetadata(
        organizationId,
        parsed.targetTier,
        parsed.billingInterval,
      ),
    };
    const session = await stripe.checkout.sessions.create(checkoutParams);

    if (!session.url) {
      throw new BadRequestException('Failed to create checkout session');
    }

    return { url: session.url };
  }

  async createPortalSession(
    organizationId: string,
    options: CreatePortalDto,
  ): Promise<{ url: string }> {
    const billing = await this.requireBillingRow(organizationId);
    const stripe = this.getStripe();
    const returnUrl = this.resolvePortalReturnUrl(options.returnUrl);
    const stripeCustomerId = await this.resolveCurrentStripeCustomerId(billing);

    if (!stripeCustomerId) {
      throw new ForbiddenException('No billing customer found. Subscribe first.');
    }

    if (stripeCustomerId !== billing.stripeCustomerId) {
      await this.rememberStripeCustomerId(organizationId, stripeCustomerId);
      billing.stripeCustomerId = stripeCustomerId;
    }

    const subscription = await this.resolvePortalSubscription(
      billing.stripeSubscriptionId,
      stripeCustomerId,
    );

    if (!subscription || (!options.targetTier && !options.billingInterval)) {
      return this.createGenericPortalSession(stripeCustomerId, returnUrl);
    }

    const item = this.getPrimarySubscriptionItem(subscription);
    if (!item) {
      return this.createGenericPortalSession(stripeCustomerId, returnUrl);
    }

    const currentPlan = this.getPlanForSubscription(subscription);
    const targetTier = options.targetTier ?? currentPlan?.tier ?? normalizeBillingTier(billing.currentTier);
    const targetInterval =
      options.billingInterval ??
      currentPlan?.billingInterval ??
      normalizeBillingInterval(billing.billingInterval) ??
      'monthly';

    if (!targetTier || targetTier === 'free') {
      return this.createGenericPortalSession(stripeCustomerId, returnUrl);
    }

    const targetPriceId = this.requirePriceId(targetTier, targetInterval);
    const counts = await this.getReservedTeamCounts(organizationId);
    const seatQuantity = getBillableSeatQuantity(targetTier, counts.billingTeamSize);
    if (item.price?.id === targetPriceId) {
      this.scheduleSeatQuantitySync(organizationId);
      return this.createGenericPortalSession(stripeCustomerId, returnUrl);
    }

    try {
      const session = await stripe.billingPortal.sessions.create({
        customer: stripeCustomerId,
        return_url: returnUrl,
        flow_data: {
          type: 'subscription_update_confirm',
          after_completion: {
            type: 'redirect',
            redirect: { return_url: returnUrl },
          },
          subscription_update_confirm: {
            subscription: subscription.id,
            items: [{ id: item.id, price: targetPriceId, quantity: seatQuantity }],
          },
        },
      });

      return { url: session.url };
    } catch (error) {
      this.logger.warn(
        `Failed to create subscription update portal flow for org ${organizationId}: ${String(error)}`,
      );
      return this.createGenericPortalSession(stripeCustomerId, returnUrl);
    }
  }

  async getStatus(organizationId: string): Promise<BillingStatus> {
    const billing = await this.getReconciledBillingRow(organizationId);
    if (!billing) {
      return {
        subscribed: false,
        currentTier: 'free',
        seatQuantity: 1,
        legacyPricing: false,
        pendingTierChange: null,
      };
    }

    if (!billing.stripeSubscriptionId || !billing.status) {
      return {
        subscribed: false,
        currentTier: normalizeBillingTier(billing.currentTier) ?? 'free',
        billingInterval: normalizeBillingInterval(billing.billingInterval) ?? undefined,
        seatQuantity: 1,
        legacyPricing: false,
        pendingTierChange: null,
      };
    }

    return this.mapBillingRowToStatus(billing);
  }

  scheduleSeatQuantitySync(organizationId: string): void {
    // Personal plans have no seats to sync.
    if (isBillingV2Enabled()) return;
    if (this.syncingSeatOrgs.has(organizationId)) {
      this.pendingSeatSyncOrgs.add(organizationId);
      return;
    }

    this.syncingSeatOrgs.add(organizationId);
    void this.syncSubscriptionSeatQuantity(organizationId)
      .catch((error) => {
        this.logger.warn(
          `Failed to synchronize seat quantity for org ${organizationId}: ${String(error)}`,
        );
      })
      .finally(() => {
        this.syncingSeatOrgs.delete(organizationId);
        if (this.pendingSeatSyncOrgs.delete(organizationId)) {
          this.scheduleSeatQuantitySync(organizationId);
        }
      });
  }

  /**
   * Applies a claimed startup grant to the workspace's current subscription. Returns
   * false when there is no paid subscription yet (checkout applies it instead) or the
   * grant's code has already been used.
   */
  async applyStartupGrantToSubscription(organizationId: string): Promise<boolean> {
    const billing = await this.getBillingRow(organizationId);
    if (!billing?.stripeSubscriptionId || !isPaidStatus(billing.status)) {
      return false;
    }

    const promotionCodeId = await this.findStartupGrantPromotionCodeId(organizationId);
    if (!promotionCodeId) {
      return false;
    }

    const updated = await this.getStripe().subscriptions.update(billing.stripeSubscriptionId, {
      discounts: [{ promotion_code: promotionCodeId }],
    });
    const customerId =
      typeof updated.customer === 'string' ? updated.customer : billing.stripeCustomerId;
    await this.upsertFromSubscription(organizationId, customerId, updated, billing);
    this.logger.log(`Applied startup grant ${promotionCodeId} to org ${organizationId}`);
    return true;
  }

  private async expireOpenCheckoutSessions(customerId: string): Promise<void> {
    const stripe = this.getStripe();
    try {
      const open = await stripe.checkout.sessions.list({
        customer: customerId,
        status: 'open',
        limit: 20,
      });
      for (const session of open.data) {
        await stripe.checkout.sessions.expire(session.id);
      }
    } catch (error) {
      this.logger.warn(
        `Could not expire open checkout sessions for ${customerId}: ${(error as Error).message}`,
      );
    }
  }

  /** The workspace's claimed startup grant code, if Stripe will still accept it. */
  private async findStartupGrantPromotionCodeId(organizationId: string): Promise<string | null> {
    const [grant] = await this.drizzle.db
      .select({ promotionCodeId: startupGrantApplications.promotionCodeId })
      .from(startupGrantApplications)
      .where(eq(startupGrantApplications.claimedOrganizationId, organizationId))
      .limit(1);
    if (!grant?.promotionCodeId) {
      return null;
    }

    try {
      const promotion = await this.getStripe().promotionCodes.retrieve(grant.promotionCodeId);
      const usedUp =
        promotion.max_redemptions !== null &&
        promotion.times_redeemed >= promotion.max_redemptions;
      return promotion.active && !usedUp ? promotion.id : null;
    } catch (error) {
      this.logger.warn(
        `Startup grant code ${grant.promotionCodeId} for org ${organizationId} could not be read: ${(error as Error).message}`,
      );
      return null;
    }
  }

  async syncSubscriptionSeatQuantity(organizationId: string): Promise<void> {
    const billing = await this.getBillingRow(organizationId);
    const currentTier = normalizeBillingTier(billing?.currentTier);

    if (
      !billing?.stripeSubscriptionId ||
      !isPaidStatus(billing.status) ||
      !currentTier ||
      currentTier === 'free' ||
      this.isLegacyPricing(billing.stripePriceId)
    ) {
      return;
    }

    const subscription = await this.getStripe().subscriptions.retrieve(
      billing.stripeSubscriptionId,
    );
    const item = this.getPrimarySubscriptionItem(subscription);
    const livePlan = findBillingPlanForPriceId(
      this.priceMatrix,
      item?.price?.id ?? null,
    );
    if (!item || !livePlan) {
      return;
    }

    const counts = await this.getReservedTeamCounts(organizationId);
    const seatQuantity = getBillableSeatQuantity(
      livePlan.tier,
      counts.billingTeamSize,
    );
    if ((item.quantity ?? 1) === seatQuantity) {
      if (
        billing.seatQuantity !== seatQuantity ||
        billing.stripePriceId !== item.price.id
      ) {
        await this.drizzle.db
          .update(organizationBilling)
          .set({
            stripePriceId: item.price.id,
            seatQuantity,
            updatedAt: new Date(),
          })
          .where(eq(organizationBilling.organizationId, organizationId));
        this.entitlementCache.invalidate(organizationId);
      }
      return;
    }

    const updated = await this.getStripe().subscriptions.update(subscription.id, {
      items: [{ id: item.id, quantity: seatQuantity }],
      proration_behavior: 'create_prorations',
    });
    const customerId =
      typeof updated.customer === 'string'
        ? updated.customer
        : billing.stripeCustomerId;
    await this.upsertFromSubscription(
      organizationId,
      customerId,
      updated,
      billing,
    );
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
    const organizationId = await this.syncBillingFromSubscriptionEvent(
      subscription,
      metadataOrganizationId,
      customerId,
    );
    if (!organizationId) {
      return;
    }

    // Keyed on the subscription id (not `session.id`) so this dedupes
    // against the `customer.subscription.created` fallback below -- both
    // events fire for the same purchase and would otherwise send two
    // identical "subscription is now active" emails.
    await this.sendSubscriptionChangedEmail(organizationId, {
      dedupeKey: `transactional:subscription-changed:${subscriptionId}:activated`,
      title: 'Your subscription is now active',
      description: 'Thanks for subscribing to Collabute.',
    });
  }

  async handleSubscriptionCreated(subscription: Stripe.Subscription): Promise<void> {
    const customerId = typeof subscription.customer === 'string' ? subscription.customer : null;
    const organizationId = await this.syncBillingFromSubscriptionEvent(
      subscription,
      subscription.metadata?.organizationId,
      customerId,
    );
    if (!organizationId) {
      return;
    }

    // Same key format/suffix as `handleCheckoutCompleted` -- see comment there.
    await this.sendSubscriptionChangedEmail(organizationId, {
      dedupeKey: `transactional:subscription-changed:${subscription.id}:activated`,
      title: 'Your subscription is now active',
      description: 'Thanks for subscribing to Collabute.',
    });
  }

  async handleSubscriptionUpdated(subscription: Stripe.Subscription): Promise<void> {
    const customerId = typeof subscription.customer === 'string' ? subscription.customer : null;
    const organizationId = await this.syncBillingFromSubscriptionEvent(
      subscription,
      subscription.metadata?.organizationId,
      customerId,
    );
    if (!organizationId) {
      return;
    }

    // Include the resulting status/plan in the key: a constant key would
    // mean only the FIRST update to a subscription ever emails (the
    // permanent dedupe_key index blocks every later one). Keying on the
    // outcome still dedupes true event redelivery (same status/plan) while
    // letting genuine changes (upgrade, downgrade, past_due, etc.) email.
    const plan = this.getPlanForSubscription(subscription);
    const planKey = plan ? `${plan.tier}:${plan.billingInterval}` : 'unknown-plan';

    await this.sendSubscriptionChangedEmail(organizationId, {
      dedupeKey: `transactional:subscription-changed:${subscription.id}:updated:${subscription.status}:${planKey}`,
      title: 'Your subscription was updated',
      description: 'Your Collabute subscription plan has changed.',
    });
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
      currentTier: 'free',
      billingInterval:
        normalizeBillingInterval(billingBySub?.billingInterval) ??
        this.getIntervalForSubscription(subscription) ??
        undefined,
      currentPeriodEnd: null,
      pendingTier: null,
      pendingInterval: null,
      pendingEffectiveAt: null,
    });

    this.logger.log(`Subscription canceled for org ${resolvedOrganizationId}`);

    await this.sendSubscriptionChangedEmail(resolvedOrganizationId, {
      dedupeKey: `transactional:subscription-changed:${subscription.id}:deleted`,
      title: 'Your subscription was canceled',
      description: 'Your Collabute subscription has been canceled.',
    });
  }

  async handlePaymentFailed(invoice: Stripe.Invoice): Promise<void> {
    const customerId = typeof invoice.customer === 'string' ? invoice.customer : null;
    const subscriptionDetails = invoice.parent?.subscription_details;
    const subscriptionId =
      typeof subscriptionDetails?.subscription === 'string' ? subscriptionDetails.subscription : null;
    const metadataOrganizationId = invoice.metadata?.organizationId;

    const organizationId = await this.resolveOrganizationId({
      metadataOrganizationId,
      subscriptionId,
      customerId,
    });
    if (!organizationId) {
      this.logger.warn('Payment failed but no organization could be resolved', {
        invoiceId: invoice.id,
        subscriptionId,
        customerId,
      });
      return;
    }

    // Whole side-effect wrapped in try/catch -- same rationale as
    // `sendSubscriptionChangedEmail`: an unrelated DB error here must not
    // fail the webhook and trigger a pointless Stripe retry.
    try {
      const owner = await this.findOrganizationOwner(organizationId);
      if (!owner) {
        return;
      }

      void this.emailService
        .sendTransactional({
          userId: owner.userId,
          organizationId,
          transactionalKind: 'PAYMENT_FAILED',
          dedupeKey: `transactional:payment-failed:${invoice.id}`,
          title: 'Your payment could not be processed',
          description:
            'We were unable to process your latest payment for Collabute. Please update your payment method to avoid service interruption.',
        })
        .catch((err) => {
          this.logger.error(`Payment failed email failed for org ${organizationId}: ${(err as Error).message}`);
        });
    } catch (err) {
      this.logger.error(
        `Payment failed email side-effect failed for org ${organizationId}: ${(err as Error).message}`,
      );
    }
  }

  /**
   * A paid invoice marks a referred workspace as converted. Returns the workspace
   * so the webhook can credit the affiliate who brought it in.
   */
  async handleInvoicePaid(invoice: Stripe.Invoice): Promise<string | null> {
    const customerId = typeof invoice.customer === 'string' ? invoice.customer : null;
    const subscriptionDetails = invoice.parent?.subscription_details;
    const subscriptionId =
      typeof subscriptionDetails?.subscription === 'string' ? subscriptionDetails.subscription : null;

    const organizationId = await this.resolveOrganizationId({
      metadataOrganizationId:
        subscriptionDetails?.metadata?.organizationId ?? invoice.metadata?.organizationId,
      subscriptionId,
      customerId,
    });
    if (!organizationId) {
      this.logger.warn('Invoice paid but no organization could be resolved', {
        invoiceId: invoice.id,
        subscriptionId,
        customerId,
      });
      return null;
    }

    if (invoice.amount_paid > 0) {
      await this.drizzle.db
        .update(referral)
        .set({ status: 'CONVERTED', convertedAt: new Date() })
        .where(
          and(eq(referral.referredOrganizationId, organizationId), eq(referral.status, 'ONBOARDED')),
        );
    }
    return organizationId;
  }

  /**
   * Moves a workspace's referral credits onto its Stripe customer balance, where
   * Stripe takes them off the next invoice. Workspaces without a Stripe customer
   * keep their credits until checkout creates one.
   */
  async applyReferralCredits(organizationId: string, knownCustomerId?: string): Promise<void> {
    const stripe = this.stripe;
    if (!stripe) return;

    const customerId =
      knownCustomerId ?? (await this.getBillingRow(organizationId))?.stripeCustomerId ?? null;
    if (!customerId) return;

    await this.drizzle.db.transaction(async (tx) => {
      const [account] = await tx
        .select()
        .from(creditAccount)
        .where(eq(creditAccount.organizationId, organizationId))
        .for('update');
      if (!account || account.balanceCents <= 0) return;

      // Keyed on lifetime earnings: a retry after a failed commit reuses the same
      // Stripe transaction instead of crediting twice.
      await stripe.customers.createBalanceTransaction(
        customerId,
        {
          amount: -account.balanceCents,
          currency: 'usd',
          description: 'Collabute referral credit',
          metadata: { organizationId },
        },
        { idempotencyKey: `referral-credit-${account.id}-${account.lifetimeEarnedCents}` },
      );

      await tx.insert(creditTransaction).values({
        creditAccountId: account.id,
        type: 'CREDIT_USED',
        amountCents: -account.balanceCents,
        balanceAfterCents: 0,
        description: 'Applied to your next invoice',
      });
      await tx
        .update(creditAccount)
        .set({ balanceCents: 0 })
        .where(eq(creditAccount.id, account.id));
    });
  }

  /** Safety net for credits earned before a workspace had a Stripe customer, or when Stripe failed. */
  async applyAllPendingReferralCredits(): Promise<void> {
    const pending = await this.drizzle.db
      .select({
        organizationId: creditAccount.organizationId,
        customerId: organizationBilling.stripeCustomerId,
      })
      .from(creditAccount)
      .innerJoin(
        organizationBilling,
        eq(organizationBilling.organizationId, creditAccount.organizationId),
      )
      .where(gt(creditAccount.balanceCents, 0));

    for (const row of pending) {
      if (!row.customerId) continue;
      try {
        await this.applyReferralCredits(row.organizationId, row.customerId);
      } catch (error) {
        this.logger.warn(
          `Referral credits not applied for org ${row.organizationId}: ${String(error)}`,
        );
      }
    }
  }

  async handleTrialWillEnd(subscription: Stripe.Subscription): Promise<void> {
    const customerId = typeof subscription.customer === 'string' ? subscription.customer : null;
    const organizationId = await this.resolveOrganizationId({
      metadataOrganizationId: subscription.metadata?.organizationId,
      subscriptionId: subscription.id,
      customerId,
    });
    if (!organizationId) {
      this.logger.warn('Trial ending but no organization could be resolved', {
        subscriptionId: subscription.id,
        customerId,
      });
      return;
    }

    // Same non-fatal wrapping as `handlePaymentFailed` above.
    try {
      const owner = await this.findOrganizationOwner(organizationId);
      if (!owner) {
        return;
      }

      void this.emailService
        .sendTransactional({
          userId: owner.userId,
          organizationId,
          transactionalKind: 'TRIAL_ENDING',
          dedupeKey: `transactional:trial-ending:${subscription.id}`,
          title: 'Your trial is ending soon',
          description:
            'Your Collabute trial is ending soon. Add a payment method to keep your subscription active.',
        })
        .catch((err) => {
          this.logger.error(`Trial ending email failed for org ${organizationId}: ${(err as Error).message}`);
        });
    } catch (err) {
      this.logger.error(
        `Trial ending email side-effect failed for org ${organizationId}: ${(err as Error).message}`,
      );
    }
  }

  async clearLegacyPendingBillingChanges(): Promise<void> {
    if (isBillingV2Enabled()) return;
    const rows = await this.drizzle.db
      .select({
        organizationId: organizationBilling.organizationId,
      })
      .from(organizationBilling)
      .where(sql`${organizationBilling.pendingTier} IS NOT NULL`);

    for (const row of rows) {
      await this.clearPendingTierChange(row.organizationId);
    }
  }

  /**
   * Returns the resolved organizationId on success (so callers can fire
   * follow-up side effects like notification emails without re-resolving
   * it), or null if the event couldn't be tied to an organization.
   */
  private async syncBillingFromSubscriptionEvent(
    subscription: Stripe.Subscription,
    metadataOrganizationId?: string | null,
    customerId?: string | null,
  ): Promise<string | null> {
    const resolvedOrganizationId = await this.resolveOrganizationId({
      metadataOrganizationId,
      subscriptionId: subscription.id,
      customerId,
    });
    if (!resolvedOrganizationId) {
      this.logger.warn('Billing event received but no organization could be resolved', {
        subscriptionId: subscription.id,
        metadataOrganizationId,
        customerId,
      });
      return null;
    }

    const existingBilling = await this.getBillingRow(resolvedOrganizationId);

    await this.upsertFromSubscription(
      resolvedOrganizationId,
      customerId,
      subscription,
      existingBilling,
    );
    this.scheduleSeatQuantitySync(resolvedOrganizationId);

    this.logger.log(
      `Billing synced for org ${resolvedOrganizationId}: ${subscription.status}`,
    );

    return resolvedOrganizationId;
  }

  /**
   * Fire-and-forget SUBSCRIPTION_CHANGED notification for the org owner.
   * A send failure must never fail the billing webhook handler itself.
   *
   * This runs AFTER the billing sync has already been committed, so the
   * whole body is wrapped in try/catch: an uncaught error here (e.g. the
   * `findOrganizationOwner` DB lookup) would otherwise fail the webhook
   * request and make Stripe retry an event whose billing effects were
   * already applied.
   */
  private async sendSubscriptionChangedEmail(
    organizationId: string,
    copy: { dedupeKey: string; title: string; description: string },
  ): Promise<void> {
    try {
      const owner = await this.findOrganizationOwner(organizationId);
      if (!owner) {
        return;
      }

      void this.emailService
        .sendTransactional({
          userId: owner.userId,
          organizationId,
          transactionalKind: 'SUBSCRIPTION_CHANGED',
          dedupeKey: copy.dedupeKey,
          title: copy.title,
          description: copy.description,
        })
        .catch((err) => {
          this.logger.error(`Subscription email failed for org ${organizationId}: ${(err as Error).message}`);
        });
    } catch (err) {
      this.logger.error(
        `Subscription email side-effect failed for org ${organizationId} (billing sync already applied): ${(err as Error).message}`,
      );
    }
  }

  /**
   * Only selects userId: that's the sole field sendSubscriptionChangedEmail
   * passes to EmailService.sendTransactional — the recipient's actual email
   * is resolved independently, later, by EmailSenderWorker.resolveRecipient
   * (same rationale as Task 2's member/team-service queries).
   */
  private async findOrganizationOwner(organizationId: string): Promise<{ userId: string } | null> {
    const [owner] = await this.drizzle.db
      .select({ userId: member.userId })
      .from(member)
      .innerJoin(user, eq(user.id, member.userId))
      .where(and(eq(member.organizationId, organizationId), eq(member.role, 'owner')))
      .limit(1);

    return owner ?? null;
  }

  private async upsertFromSubscription(
    organizationId: string,
    customerId: string | null | undefined,
    subscription: Stripe.Subscription,
    existingBilling: OrganizationBilling | null,
  ): Promise<void> {
    const counts = await this.getReservedTeamCounts(organizationId);
    const item = this.getPrimarySubscriptionItem(subscription);
    const plan = this.getPlanForSubscription(subscription);
    const currentTier =
      plan?.tier ??
      normalizeBillingTier(existingBilling?.currentTier) ??
      getFallbackPaidTierForTeamSize(counts.billingTeamSize);
    const billingInterval =
      plan?.billingInterval ??
      this.getIntervalForSubscription(subscription) ??
      normalizeBillingInterval(existingBilling?.billingInterval) ??
      'monthly';

    await this.upsertOrganizationBillingRecord({
      organizationId,
      stripeCustomerId: customerId ?? existingBilling?.stripeCustomerId ?? null,
      stripeSubscriptionId: subscription.status === 'canceled' ? null : subscription.id,
      status: subscription.status,
      currentTier: subscription.status === 'canceled' ? 'free' : currentTier,
      billingInterval,
      currentPeriodEnd: this.getCurrentPeriodEndDate(subscription),
      stripePriceId: item?.price?.id ?? null,
      seatQuantity: item?.quantity ?? null,
      pendingTier: null,
      pendingInterval: null,
      pendingEffectiveAt: null,
    });
  }

  private mapBillingRowToStatus(billing: OrganizationBilling): BillingStatus {
    return {
      subscribed: isPaidStatus(billing.status),
      status: billing.status ?? undefined,
      currentTier: normalizeBillingTier(billing.currentTier) ?? 'free',
      billingInterval: normalizeBillingInterval(billing.billingInterval) ?? undefined,
      currentPeriodEnd: billing.currentPeriodEnd?.toISOString(),
      seatQuantity: billing.seatQuantity ?? undefined,
      legacyPricing: this.isLegacyPricing(billing.stripePriceId),
      pendingTierChange: null,
    };
  }

  private async createGenericPortalSession(
    stripeCustomerId: string,
    returnUrl?: string,
  ): Promise<{ url: string }> {
    const session = await this.getStripe().billingPortal.sessions.create({
      customer: stripeCustomerId,
      return_url: this.resolvePortalReturnUrl(returnUrl),
    });

    return { url: session.url };
  }

  private resolvePortalReturnUrl(returnUrl?: string): string {
    if (returnUrl && /^https?:\/\//i.test(returnUrl)) {
      return returnUrl;
    }

    const landingUrl = this.configService.get('LANDING_URL');
    const origin =
      typeof landingUrl === 'string' && landingUrl.length > 0
        ? landingUrl.replace(/\/$/, '')
        : 'https://collabute.ai';
    return `${origin}/app/settings?tab=billing`;
  }

  /**
   * Billing rows copied from the previous Stripe account still store that
   * account's customer id. The live key cannot see those ids, so fall back
   * to the customer migrated onto the current account.
   */
  private async resolveCurrentStripeCustomerId(
    billing: OrganizationBilling,
  ): Promise<string | null> {
    if (billing.stripeCustomerId) {
      const existingCustomerId = await this.retrieveCustomerIdOrNull(billing.stripeCustomerId);
      if (existingCustomerId) {
        return existingCustomerId;
      }
    }

    return this.findCustomerIdByOrganization(billing.organizationId);
  }

  private async retrieveCustomerIdOrNull(customerId: string): Promise<string | null> {
    try {
      const customer = await this.getStripe().customers.retrieve(customerId);
      if ('deleted' in customer && customer.deleted) {
        return null;
      }
      return customer.id;
    } catch (error) {
      if (this.isMissingStripeCustomerError(error)) {
        return null;
      }
      throw error;
    }
  }

  private async findCustomerIdByOrganization(organizationId: string): Promise<string | null> {
    if (!/^org_[A-Za-z0-9]+$/.test(organizationId)) {
      return null;
    }

    try {
      const result = await this.getStripe().customers.search({
        query: `metadata['organizationId']:'${organizationId}'`,
        limit: 1,
      });
      return result.data[0]?.id ?? null;
    } catch (error) {
      this.logger.warn(
        `Failed to search Stripe customers for org ${organizationId}: ${String(error)}`,
      );
      return null;
    }
  }

  private async resolvePortalSubscription(
    subscriptionId: string | null,
    customerId: string,
  ): Promise<Stripe.Subscription | null> {
    if (subscriptionId) {
      try {
        return await this.getStripe().subscriptions.retrieve(subscriptionId);
      } catch (error) {
        if (!this.isMissingStripeSubscriptionError(error)) {
          throw error;
        }
        this.logger.warn(`Stored subscription ${subscriptionId} was not found in Stripe`);
      }
    }

    try {
      const listed = await this.getStripe().subscriptions.list({
        customer: customerId,
        status: 'all',
        limit: 10,
      });
      const liveStatuses = new Set<Stripe.Subscription.Status>([
        'trialing',
        'active',
        'past_due',
        'unpaid',
        'paused',
      ]);
      return listed.data.find((subscription) => liveStatuses.has(subscription.status)) ?? null;
    } catch (error) {
      this.logger.warn(
        `Failed to list subscriptions for customer ${customerId}: ${String(error)}`,
      );
      return null;
    }
  }

  private async rememberStripeCustomerId(
    organizationId: string,
    stripeCustomerId: string,
  ): Promise<void> {
    await this.drizzle.db
      .update(organizationBilling)
      .set({ stripeCustomerId, updatedAt: new Date() })
      .where(eq(organizationBilling.organizationId, organizationId));
  }

  private async ensureStripeCustomerId(
    organizationId: string,
    userEmail: string,
    organizationName: string,
    existingCustomerId: string | null,
  ): Promise<string> {
    if (existingCustomerId) {
      return existingCustomerId;
    }

    let stripeCustomerId: string | undefined;

    try {
      const workosOrg = await this.workos.organizations.getOrganization(organizationId);
      stripeCustomerId = workosOrg.stripeCustomerId ?? undefined;
    } catch (error) {
      this.logger.warn(`Failed to fetch WorkOS org ${organizationId}: ${error}`);
    }

    if (stripeCustomerId) {
      return stripeCustomerId;
    }

    const customer = await this.getStripe().customers.create({
      email: userEmail,
      name: organizationName,
      metadata: { organizationId },
    });

    await this.workos.organizations.updateOrganization({
      organization: organizationId,
      stripeCustomerId: customer.id,
    });
    this.logger.log(`Created Stripe customer ${customer.id} for org ${organizationId}`);
    return customer.id;
  }

  private requirePriceId(
    tier: Exclude<BillingTier, 'free'>,
    billingInterval: BillingInterval,
  ): string {
    const priceId = getBillingPriceId(this.priceMatrix, tier, billingInterval);
    if (!priceId) {
      throw new BadRequestException(
        `Billing is not configured for ${tier.replace('_', ' ')} (${billingInterval})`,
      );
    }
    return priceId;
  }

  private getPrimarySubscriptionItem(subscription: Stripe.Subscription): Stripe.SubscriptionItem | null {
    return subscription.items.data[0] ?? null;
  }

  private getIntervalForSubscription(subscription: Stripe.Subscription): BillingInterval | null {
    const recurring = this.getPrimarySubscriptionItem(subscription)?.price?.recurring;
    if (!recurring) {
      return null;
    }

    if (recurring.interval === 'year' || recurring.interval_count === 12) {
      return 'annual';
    }

    if (recurring.interval === 'month') {
      return 'monthly';
    }

    return null;
  }

  private getPlanForSubscription(
    subscription: Stripe.Subscription,
  ): { tier: Exclude<BillingTier, 'free'>; billingInterval: BillingInterval } | null {
    const priceId = this.getPrimarySubscriptionItem(subscription)?.price?.id ?? null;
    const byPriceId = findBillingPlanForPriceId(this.priceMatrix, priceId);
    if (byPriceId) {
      return byPriceId;
    }

    const metadataTier = normalizeBillingTier(subscription.metadata?.targetTier);
    const metadataInterval = normalizeBillingInterval(subscription.metadata?.billingInterval);
    if (metadataTier && metadataTier !== 'free' && metadataInterval) {
      return {
        tier: metadataTier,
        billingInterval: metadataInterval,
      };
    }

    return null;
  }

  private isLegacyPricing(priceId: string | null | undefined): boolean {
    return !findBillingPlanForPriceId(this.priceMatrix, priceId ?? null);
  }

  private buildSubscriptionMetadata(
    organizationId: string,
    targetTier: Exclude<BillingTier, 'free'>,
    billingInterval: BillingInterval,
  ) {
    return {
      organizationId,
      targetTier,
      billingInterval,
    };
  }

  private getCurrentPeriodEndDate(subscription: Stripe.Subscription): Date | null {
    const periodEnd = (subscription as { current_period_end?: number | null }).current_period_end;
    if (!periodEnd) {
      return null;
    }
    return new Date(periodEnd * 1000);
  }

  private async getBillingRow(organizationId: string): Promise<OrganizationBilling | null> {
    const [billing] = await this.drizzle.db
      .select()
      .from(organizationBilling)
      .where(eq(organizationBilling.organizationId, organizationId))
      .limit(1);

    return billing ?? null;
  }

  private needsStripeReconcile(billing: OrganizationBilling): boolean {
    const hasPaidStatus = isPaidStatus(billing.status);
    const currentTier = normalizeBillingTier(billing.currentTier) ?? 'free';
    return Boolean(billing.stripeSubscriptionId) && hasPaidStatus && currentTier === 'free';
  }

  /**
   * Returns the billing row as stored. When the row is inconsistent (paid
   * status but free tier), Stripe reconciliation is scheduled in the
   * background instead of blocking the request on a Stripe round trip; the
   * corrected row is served once the reconcile lands (and the entitlement
   * cache is invalidated via upsertOrganizationBillingRecord).
   */
  private async getReconciledBillingRow(organizationId: string): Promise<OrganizationBilling | null> {
    const billing = await this.getBillingRow(organizationId);
    if (!billing) {
      return null;
    }

    if (this.needsStripeReconcile(billing)) {
      this.scheduleBillingReconcile(organizationId, billing);
    }

    return billing;
  }

  scheduleBillingReconcile(organizationId: string, billing: OrganizationBilling): void {
    if (this.reconcilingOrgs.has(organizationId)) {
      return;
    }
    this.reconcilingOrgs.add(organizationId);

    void this.reconcileBillingRow(organizationId, billing)
      .catch((error) => {
        this.logger.warn(
          `Background billing reconcile failed for org ${organizationId}: ${String(error)}`,
        );
      })
      .finally(() => {
        this.reconcilingOrgs.delete(organizationId);
      });
  }

  private async reconcileBillingRow(
    organizationId: string,
    billing: OrganizationBilling,
  ): Promise<void> {
    try {
      const subscription = await this.getStripe().subscriptions.retrieve(billing.stripeSubscriptionId!);
      const customerId = typeof subscription.customer === 'string' ? subscription.customer : null;
      await this.upsertFromSubscription(organizationId, customerId, subscription, billing);
    } catch (error) {
      if (!this.isMissingStripeSubscriptionError(error)) {
        throw error;
      }

      this.logger.warn(
        `Clearing stale paid billing row for org ${organizationId}; subscription ${billing.stripeSubscriptionId} was not found in Stripe.`,
      );

      await this.upsertOrganizationBillingRecord({
        organizationId,
        stripeCustomerId: billing.stripeCustomerId,
        stripeSubscriptionId: null,
        status: 'canceled',
        currentTier: 'free',
        billingInterval: normalizeBillingInterval(billing.billingInterval) ?? undefined,
        currentPeriodEnd: null,
        pendingTier: null,
        pendingInterval: null,
        pendingEffectiveAt: null,
      });
    }
  }

  /**
   * Safety net for stale paid-but-free rows that no request happens to
   * touch: reconcile them all (called hourly by BillingMaintenanceService).
   */
  async reconcileAllStaleRows(): Promise<void> {
    const rows = await this.drizzle.db
      .select()
      .from(organizationBilling)
      .where(sql`${organizationBilling.stripeSubscriptionId} IS NOT NULL`);

    for (const row of rows) {
      if (this.needsStripeReconcile(row)) {
        this.scheduleBillingReconcile(row.organizationId, row);
      }
    }
  }

  async syncAllSeatQuantities(): Promise<void> {
    if (isBillingV2Enabled()) return;
    const rows = await this.drizzle.db
      .select({ organizationId: organizationBilling.organizationId })
      .from(organizationBilling)
      .where(sql`${organizationBilling.stripeSubscriptionId} IS NOT NULL`);

    for (const row of rows) {
      this.scheduleSeatQuantitySync(row.organizationId);
    }
  }

  private isMissingStripeCustomerError(error: unknown): boolean {
    if (!error || typeof error !== 'object') {
      return false;
    }

    const maybeStripeError = error as { code?: unknown; message?: unknown };
    return (
      maybeStripeError.code === 'resource_missing' &&
      typeof maybeStripeError.message === 'string' &&
      maybeStripeError.message.includes('No such customer')
    );
  }

  private isMissingStripeSubscriptionError(error: unknown): boolean {
    if (!error || typeof error !== 'object') {
      return false;
    }

    const maybeStripeError = error as { code?: unknown; param?: unknown; message?: unknown };
    return (
      maybeStripeError.code === 'resource_missing' &&
      maybeStripeError.param === 'id' &&
      typeof maybeStripeError.message === 'string' &&
      maybeStripeError.message.includes('No such subscription')
    );
  }

  private async requireBillingRow(organizationId: string): Promise<OrganizationBilling> {
    const billing = await this.getBillingRow(organizationId);
    if (!billing) {
      throw new ForbiddenException('No billing customer found. Subscribe first.');
    }
    return billing;
  }

  private async clearPendingTierChange(organizationId: string): Promise<void> {
    await this.drizzle.db
      .update(organizationBilling)
      .set({
        pendingTier: null,
        pendingInterval: null,
        pendingEffectiveAt: null,
        updatedAt: new Date(),
      })
      .where(eq(organizationBilling.organizationId, organizationId));
  }

  private async getBillingBySubscriptionId(subscriptionId: string) {
    const [billing] = await this.drizzle.db
      .select({
        organizationId: organizationBilling.organizationId,
        stripeCustomerId: organizationBilling.stripeCustomerId,
        billingInterval: organizationBilling.billingInterval,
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

  private async findOrganizationIdByWorkosStripeCustomer(customerId: string): Promise<string | null> {
    try {
      const orgs = await this.workos.organizations.listOrganizations({ limit: 100 });
      const allOrganizations = await orgs.autoPagination();
      const matchedOrganization = allOrganizations.find((org) => org.stripeCustomerId === customerId);
      return matchedOrganization?.id ?? null;
    } catch (error) {
      this.logger.warn(`Failed WorkOS org lookup by stripe customer ${customerId}: ${String(error)}`);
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
    currentTier: BillingTier;
    billingInterval?: BillingInterval;
    currentPeriodEnd: Date | null;
    stripePriceId?: string | null;
    seatQuantity?: number | null;
    pendingTier: BillingTier | null;
    pendingInterval: BillingInterval | null;
    pendingEffectiveAt: Date | null;
  }): Promise<void> {
    await this.drizzle.db
      .insert(organizationBilling)
      .values({
        organizationId: args.organizationId,
        stripeCustomerId: args.stripeCustomerId,
        stripeSubscriptionId: args.stripeSubscriptionId,
        status: args.status,
        currentTier: args.currentTier,
        billingInterval: args.billingInterval ?? null,
        currentPeriodEnd: args.currentPeriodEnd,
        stripePriceId: args.stripePriceId ?? null,
        seatQuantity: args.seatQuantity ?? null,
        pendingTier: args.pendingTier,
        pendingInterval: args.pendingInterval,
        pendingEffectiveAt: args.pendingEffectiveAt,
      })
      .onConflictDoUpdate({
        target: organizationBilling.organizationId,
        set: {
          stripeCustomerId: args.stripeCustomerId,
          stripeSubscriptionId: args.stripeSubscriptionId,
          status: args.status,
          currentTier: args.currentTier,
          billingInterval: args.billingInterval ?? null,
          currentPeriodEnd: args.currentPeriodEnd,
          stripePriceId: args.stripePriceId ?? null,
          seatQuantity: args.seatQuantity ?? null,
          pendingTier: args.pendingTier,
          pendingInterval: args.pendingInterval,
          pendingEffectiveAt: args.pendingEffectiveAt,
          updatedAt: new Date(),
        },
      });

    // Every material billing change funnels through here (Stripe webhooks,
    // pending-change application, reconciliation) — serve the new state on
    // the next request instead of waiting out the entitlement cache TTL.
    this.entitlementCache.invalidate(args.organizationId);
  }

  private getPlanUpgradeMessage(requiredTier: BillingTier, billingTeamSize: number): string {
    if (requiredTier === 'big_teams') {
      return `Businesses billing is required for ${billingTeamSize} reserved members.`;
    }

    if (requiredTier === 'small_teams') {
      return `Teams billing is required for ${billingTeamSize} reserved members.`;
    }

    return `A plan update is required for ${billingTeamSize} reserved members.`;
  }
}
