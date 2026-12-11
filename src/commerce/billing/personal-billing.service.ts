import {
  BadRequestException,
  ForbiddenException,
  HttpException,
  Injectable,
  Logger,
} from '@nestjs/common';
import Stripe from 'stripe';
import { ConfigService } from '@/core/config/config.service';
import type { Config } from '@/core/config/config.types';
import { EntitlementCacheService } from './entitlement-cache.service';
import { FREE_MONTH_DAYS, planFreeMonth, type FreeMonthPlan } from './free-month';
import { PersonalBillingStore, type UserBillingPatch } from './personal-billing.store';
import {
  effectivePersonalTier,
  hasLiveSubscription,
  type PersonalBillingRow,
} from './personal-entitlement';
import {
  MAX_OBVEE_CREDIT_PACKS,
  OBVEE_CREDIT_PACK_SECONDS,
  PLAN_LIMITS,
  TRIAL_DAYS_V2,
  createObveeCreditsCheckoutSchema,
  createPersonalCheckoutSchema,
  createPersonalPortalSchema,
  findBillingPlanForPriceId,
  findPersonalTierForPriceId,
  normalizePersonalTier,
  personalTierForOrgTier,
  type BillingPriceMatrix,
  type CheckoutPersonalTier,
  type CreateObveeCreditsCheckoutDto,
  type CreatePersonalCheckoutDto,
  type CreatePersonalPortalDto,
  type PaidPersonalTier,
  type PersonalPriceMap,
  type PersonalTier,
} from './billing.types';

type ManagedCheckoutSessionCreateParams = Stripe.Checkout.SessionCreateParams & {
  managed_payments: { enabled: true };
};

export interface PersonalBillingUser {
  id: string;
  email: string;
  name?: string | null;
}

export const PERSONAL_BILLING_MODEL = 'personal_v2';
export const OBVEE_CREDITS_KIND = 'obvee_credits';

const ENDED_STATUSES = new Set<Stripe.Subscription.Status>(['canceled', 'incomplete_expired']);
const LIVE_STATUSES = new Set<Stripe.Subscription.Status>([
  'active',
  'trialing',
  'past_due',
  'unpaid',
]);

/**
 * Stripe for personal plans (BILLING_V2): one customer per user
 * (metadata.user_id), flat monthly Pro subscription at quantity 1, one-time
 * Obvee credit packs, and a $2 7-day trial once per user on Pro.
 */
@Injectable()
export class PersonalBillingService {
  private readonly logger = new Logger(PersonalBillingService.name);
  private readonly stripe: Stripe | null;
  private readonly prices: PersonalPriceMap;
  private readonly legacyLitePriceId: string | undefined;
  private readonly legacyUltraPriceId: string | undefined;
  private readonly legacyPrices: BillingPriceMatrix;
  private readonly creditsPriceId: string | undefined;
  private readonly trialFeePriceId: string | undefined;

  constructor(
    private readonly configService: ConfigService,
    private readonly store: PersonalBillingStore,
    private readonly entitlementCache: EntitlementCacheService,
  ) {
    const secretKey = this.config('STRIPE_SECRET_KEY');
    this.stripe = secretKey ? new Stripe(secretKey, { apiVersion: '2025-08-27.basil' }) : null;
    this.prices = {
      pro: this.config('STRIPE_PRO_MONTHLY_PRICE_ID_V2'),
    };
    this.legacyLitePriceId = this.config('STRIPE_LITE_MONTHLY_PRICE_ID');
    this.legacyUltraPriceId = this.config('STRIPE_ULTRA_MONTHLY_PRICE_ID');
    this.legacyPrices = {
      small_teams: {
        monthly: this.config('STRIPE_PRO_MONTHLY_PRICE_ID'),
        annual: this.config('STRIPE_PRO_ANNUAL_PRICE_ID'),
      },
      big_teams: {
        monthly: this.config('STRIPE_BUSINESS_MONTHLY_PRICE_ID'),
        annual: this.config('STRIPE_BUSINESS_ANNUAL_PRICE_ID'),
      },
    };
    this.creditsPriceId = this.config('STRIPE_OBVEE_CREDITS_PRICE_ID');
    this.trialFeePriceId = this.config('STRIPE_TRIAL_FEE_PRICE_ID');
  }

  private config(key: string): string | undefined {
    const value = this.configService.get(key as keyof Config);
    return typeof value === 'string' && value.length > 0 ? value : undefined;
  }

  private getStripe(): Stripe {
    if (!this.stripe) throw new BadRequestException('Billing is not configured');
    return this.stripe;
  }

  /**
   * A free month of Pro (referral gifts, the /switch offer). Paying Pro and
   * Enterprise users get the month as Stripe credit off their next invoice;
   * everyone else gets a Pro comp. `idempotencyKey` stops a retried grant from
   * crediting twice.
   */
  async grantFreeMonth(
    userId: string,
    input: { reason: string; idempotencyKey: string; days?: number },
  ): Promise<FreeMonthPlan> {
    const billing = await this.store.getBilling(userId);
    const plan = planFreeMonth(billing, new Date(), input.days ?? FREE_MONTH_DAYS);

    if (plan.kind === 'credit') {
      await this.getStripe().customers.createBalanceTransaction(
        plan.customerId,
        { amount: -plan.amountCents, currency: 'usd', description: input.reason },
        { idempotencyKey: input.idempotencyKey },
      );
    } else if (plan.kind === 'comp') {
      // Written in one statement, so a grant racing another isn't lost.
      const compUntil = await this.store.extendProComp(userId, input.days ?? FREE_MONTH_DAYS);
      this.entitlementCache.invalidateUser(userId);
      this.logger.log(`Free month for user ${userId} (${input.reason}): comp`);
      return { kind: 'comp', compTier: 'pro', compUntil: compUntil ?? plan.compUntil };
    }

    this.logger.log(`Free month for user ${userId} (${input.reason}): ${plan.kind}`);
    return plan;
  }

  /** The tier a Stripe price bills for: Pro, or a legacy Ultra/team price mapped to Pro. */
  tierForPriceId(priceId: string | null | undefined): PaidPersonalTier | null {
    const personal = findPersonalTierForPriceId(this.prices, priceId);
    if (personal) return personal;
    if (priceId && this.legacyUltraPriceId && priceId === this.legacyUltraPriceId) return 'pro';
    const legacy = findBillingPlanForPriceId(this.legacyPrices, priceId ?? null);
    if (!legacy) return null;
    const mapped = personalTierForOrgTier(legacy.tier);
    return mapped === 'free' ? null : mapped;
  }

  isTrialEligible(billing: PersonalBillingRow | null, tier: PaidPersonalTier): boolean {
    return (
      PLAN_LIMITS[tier].trialEligible && !billing?.trialUsedAt && !hasLiveSubscription(billing)
    );
  }

  async createCheckoutSession(
    user: PersonalBillingUser,
    input: CreatePersonalCheckoutDto,
  ): Promise<{ url: string }> {
    const parsed = createPersonalCheckoutSchema.parse(input);
    const billing = await this.store.getBilling(user.id);
    if (hasLiveSubscription(billing)) {
      throw new ForbiddenException(
        'You already have a subscription. Use the billing portal to change plans.',
      );
    }

    const priceId = this.requirePrice(parsed.targetTier);
    const withTrial = Boolean(parsed.trial) && this.isTrialEligible(billing, parsed.targetTier);
    const trialFeePriceId = withTrial ? this.requireTrialFeePrice() : null;
    const stripe = this.getStripe();
    const customerId = await this.ensureCustomer(user, billing);

    // An abandoned session could otherwise start a second trial later.
    await this.expireOpenCheckoutSessions(customerId);

    const metadata = {
      user_id: user.id,
      billingModel: PERSONAL_BILLING_MODEL,
      targetTier: parsed.targetTier,
      trial: withTrial ? '1' : '0',
    };
    const params: ManagedCheckoutSessionCreateParams = {
      mode: 'subscription',
      customer: customerId,
      client_reference_id: user.id,
      managed_payments: { enabled: true },
      allow_promotion_codes: true,
      line_items: [
        { price: priceId, quantity: 1 },
        ...(trialFeePriceId ? [{ price: trialFeePriceId, quantity: 1 }] : []),
      ],
      subscription_data: {
        ...(withTrial ? { trial_period_days: TRIAL_DAYS_V2 } : {}),
        metadata,
      },
      success_url: this.successUrl(parsed.returnUrl),
      cancel_url: this.cancelUrl(parsed.returnUrl),
      metadata,
    };

    const session = await stripe.checkout.sessions.create(params);
    if (!session.url) throw new BadRequestException('Failed to create checkout session');
    return { url: session.url };
  }

  async createCreditsCheckoutSession(
    user: PersonalBillingUser,
    input: CreateObveeCreditsCheckoutDto,
  ): Promise<{ url: string }> {
    const parsed = createObveeCreditsCheckoutSchema.parse(input);
    const billing = await this.store.getBilling(user.id);
    const tier = effectivePersonalTier(billing, new Date());
    if (!PLAN_LIMITS[tier].canBuyObveeCredits) {
      throw new HttpException(
        {
          code: 'PLAN_REQUIRED_PRO',
          message: 'Obvee minutes can be bought on the Pro plan.',
          requiredTier: 'pro',
        },
        403,
      );
    }
    if (!this.creditsPriceId) {
      throw new BadRequestException('Billing is not configured for Obvee minutes');
    }

    const stripe = this.getStripe();
    const customerId = await this.ensureCustomer(user, billing);
    const metadata = {
      kind: OBVEE_CREDITS_KIND,
      user_id: user.id,
      packs: String(parsed.packs),
    };
    const params: ManagedCheckoutSessionCreateParams = {
      mode: 'payment',
      customer: customerId,
      client_reference_id: user.id,
      managed_payments: { enabled: true },
      line_items: [{ price: this.creditsPriceId, quantity: parsed.packs }],
      success_url: this.successUrl(parsed.returnUrl),
      cancel_url: this.cancelUrl(parsed.returnUrl),
      metadata,
    };

    const session = await stripe.checkout.sessions.create(params);
    if (!session.url) throw new BadRequestException('Failed to create checkout session');
    return { url: session.url };
  }

  /** Billing portal; with `targetTier`, a confirm page that switches plans with proration. */
  async createPortalSession(
    user: PersonalBillingUser,
    input: CreatePersonalPortalDto,
  ): Promise<{ url: string }> {
    const parsed = createPersonalPortalSchema.parse(input);
    const billing = await this.store.getBilling(user.id);
    if (!billing?.stripeCustomerId) {
      throw new ForbiddenException('No billing customer found. Subscribe first.');
    }

    const stripe = this.getStripe();
    const returnUrl = this.resolveReturnUrl(parsed.returnUrl);
    const generic = async () => {
      const session = await stripe.billingPortal.sessions.create({
        customer: billing.stripeCustomerId!,
        return_url: returnUrl,
      });
      return { url: session.url };
    };

    if (!parsed.targetTier || !billing.stripeSubscriptionId || !hasLiveSubscription(billing)) {
      return generic();
    }

    const targetPriceId = this.requirePrice(parsed.targetTier);
    const subscription = await stripe.subscriptions.retrieve(billing.stripeSubscriptionId);
    const item = this.primaryItem(subscription);
    if (!item || item.price.id === targetPriceId) return generic();

    try {
      const session = await stripe.billingPortal.sessions.create({
        customer: billing.stripeCustomerId,
        return_url: returnUrl,
        flow_data: {
          type: 'subscription_update_confirm',
          after_completion: { type: 'redirect', redirect: { return_url: returnUrl } },
          subscription_update_confirm: {
            subscription: subscription.id,
            items: [{ id: item.id, price: targetPriceId, quantity: 1 }],
          },
        },
      });
      return { url: session.url };
    } catch (error) {
      this.logger.warn(`Plan switch portal flow failed for user ${user.id}: ${String(error)}`);
      return generic();
    }
  }

  // -------------------------------------------------------------------------
  // Webhooks
  // -------------------------------------------------------------------------

  /** Whether a subscription belongs to a user (personal plan) rather than an organization. */
  async isPersonalSubscription(subscription: Stripe.Subscription): Promise<boolean> {
    if (subscription.metadata?.user_id) return true;
    if (subscription.metadata?.billingModel === PERSONAL_BILLING_MODEL) return true;
    const priceId = this.primaryItem(subscription)?.price?.id;
    if (
      findPersonalTierForPriceId(this.prices, priceId) ||
      (priceId && (priceId === this.legacyUltraPriceId || priceId === this.legacyLitePriceId))
    ) {
      return true;
    }
    if (await this.store.findBillingByStripeSubscription(subscription.id)) return true;
    return false;
  }

  async isPersonalCustomer(customerId: string | null): Promise<boolean> {
    if (!customerId) return false;
    return Boolean(await this.store.findBillingByStripeCustomer(customerId));
  }

  /**
   * Handles a completed Checkout Session for personal billing. Returns false
   * when the session belongs to organization billing so the caller can fall back.
   */
  async handleCheckoutCompleted(session: Stripe.Checkout.Session): Promise<boolean> {
    if (session.metadata?.kind === OBVEE_CREDITS_KIND) {
      await this.grantPurchasedCredits(session);
      return true;
    }

    const userId = session.metadata?.user_id;
    const personal = Boolean(userId) || session.metadata?.billingModel === PERSONAL_BILLING_MODEL;
    if (!personal || session.mode !== 'subscription') return false;

    const subscriptionId =
      typeof session.subscription === 'string' ? session.subscription : session.subscription?.id;
    if (!subscriptionId) {
      this.logger.warn(`Personal checkout ${session.id} completed without a subscription`);
      return true;
    }

    const subscription = await this.getStripe().subscriptions.retrieve(subscriptionId);
    await this.syncSubscription(subscription, userId ?? null);
    return true;
  }

  /** Grants purchased Obvee credits once per Checkout Session (webhook retries are no-ops). */
  async grantPurchasedCredits(session: Stripe.Checkout.Session): Promise<boolean> {
    if (session.payment_status !== 'paid') {
      this.logger.log(
        `Obvee credits session ${session.id} not paid yet (${session.payment_status})`,
      );
      return false;
    }
    const userId = session.metadata?.user_id;
    const packs = Number.parseInt(session.metadata?.packs ?? '', 10);
    if (!userId || !Number.isInteger(packs) || packs < 1 || packs > MAX_OBVEE_CREDIT_PACKS) {
      this.logger.warn(`Obvee credits session ${session.id} has invalid metadata`, {
        userId,
        packs: session.metadata?.packs,
      });
      return false;
    }

    const granted = await this.store.grantCredits({
      userId,
      seconds: packs * OBVEE_CREDIT_PACK_SECONDS,
      stripeCheckoutSessionId: session.id,
    });
    this.entitlementCache.invalidateUser(userId);
    if (granted) this.logger.log(`Granted ${packs} Obvee credit pack(s) to user ${userId}`);
    return granted;
  }

  /** Writes a subscription's tier and status onto the user's billing row. */
  async syncSubscription(
    subscription: Stripe.Subscription,
    userIdHint: string | null = null,
  ): Promise<string | null> {
    const customerId =
      typeof subscription.customer === 'string' ? subscription.customer : subscription.customer?.id;
    const existing =
      (userIdHint ? await this.store.getBilling(userIdHint) : null) ??
      (subscription.metadata?.user_id
        ? await this.store.getBilling(subscription.metadata.user_id)
        : null) ??
      (await this.store.findBillingByStripeSubscription(subscription.id)) ??
      (customerId ? await this.store.findBillingByStripeCustomer(customerId) : null);
    const userId = userIdHint ?? subscription.metadata?.user_id ?? existing?.userId ?? null;
    if (!userId) {
      this.logger.warn(`Personal subscription ${subscription.id} has no user`);
      return null;
    }

    const ended = ENDED_STATUSES.has(subscription.status);
    // An old subscription ending must not wipe out a newer one.
    if (
      ended &&
      existing?.stripeSubscriptionId &&
      existing.stripeSubscriptionId !== subscription.id
    ) {
      this.logger.log(`Ignoring end of superseded subscription ${subscription.id} for ${userId}`);
      return userId;
    }

    const patch = this.patchFromSubscription(subscription, existing);
    await this.store.upsertBilling(userId, {
      ...patch,
      ...(customerId ? { stripeCustomerId: customerId } : {}),
    });
    this.entitlementCache.invalidateUser(userId);
    this.logger.log(
      `Personal billing synced for user ${userId}: ${subscription.status} ${patch.currentTier}`,
    );
    return userId;
  }

  patchFromSubscription(
    subscription: Stripe.Subscription,
    existing:
      | (Pick<PersonalBillingRow, 'currentTier' | 'trialUsedAt'> & {
          pendingTier?: string | null;
        })
      | null,
  ): UserBillingPatch & { currentTier: PersonalTier } {
    const ended = ENDED_STATUSES.has(subscription.status);
    const live = LIVE_STATUSES.has(subscription.status);
    const item = this.primaryItem(subscription);
    const onLegacyUltraPrice = Boolean(
      this.legacyUltraPriceId && item?.price?.id === this.legacyUltraPriceId,
    );
    const tier: PersonalTier = ended
      ? 'free'
      : (this.tierForPriceId(item?.price?.id) ??
        normalizePersonalTier(subscription.metadata?.targetTier) ??
        normalizePersonalTier(existing?.currentTier) ??
        'free');
    const periodEnd =
      item?.current_period_end ??
      (subscription as { current_period_end?: number | null }).current_period_end ??
      null;
    const trialStarted = subscription.trial_start ?? subscription.trial_end;

    return {
      stripeSubscriptionId: ended ? null : subscription.id,
      status: subscription.status,
      currentTier: tier,
      currentPeriodEnd: ended || !periodEnd ? null : new Date(periodEnd * 1000),
      cancelAtPeriodEnd: ended ? false : Boolean(subscription.cancel_at_period_end),
      stripePriceId: item?.price?.id ?? null,
      trialEndsAt: subscription.trial_end ? new Date(subscription.trial_end * 1000) : null,
      ...(trialStarted && !existing?.trialUsedAt
        ? { trialUsedAt: new Date(trialStarted * 1000) }
        : {}),
      ...(existing?.pendingTier &&
      normalizePersonalTier(existing.pendingTier) === tier &&
      !onLegacyUltraPrice
        ? { pendingTier: null, pendingEffectiveAt: null }
        : {}),
      ...(live && tier !== 'free' ? { liteMigratedAt: null } : {}),
    };
  }

  // -------------------------------------------------------------------------

  private primaryItem(subscription: Stripe.Subscription): Stripe.SubscriptionItem | null {
    const items = subscription.items?.data ?? [];
    return items.find((item) => this.tierForPriceId(item.price?.id)) ?? items[0] ?? null;
  }

  private requirePrice(tier: CheckoutPersonalTier): string {
    const priceId = this.prices[tier];
    if (!priceId) throw new BadRequestException(`Billing is not configured for the ${tier} plan`);
    return priceId;
  }

  private requireTrialFeePrice(): string {
    if (!this.trialFeePriceId)
      throw new BadRequestException('Billing is not configured for trials');
    return this.trialFeePriceId;
  }

  private async ensureCustomer(
    user: PersonalBillingUser,
    billing: (PersonalBillingRow & { stripeCustomerId?: string | null }) | null,
  ): Promise<string> {
    if (billing?.stripeCustomerId) return billing.stripeCustomerId;

    const customer = await this.getStripe().customers.create(
      {
        email: user.email,
        ...(user.name ? { name: user.name } : {}),
        metadata: { user_id: user.id },
      },
      // Two tabs racing to check out must not create two customers.
      { idempotencyKey: `personal-customer-${user.id}` },
    );
    await this.store.upsertBilling(user.id, { stripeCustomerId: customer.id });
    this.entitlementCache.invalidateUser(user.id);
    this.logger.log(`Created Stripe customer ${customer.id} for user ${user.id}`);
    return customer.id;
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
        if (session.mode === 'subscription') await stripe.checkout.sessions.expire(session.id);
      }
    } catch (error) {
      this.logger.warn(
        `Could not expire open checkout sessions for ${customerId}: ${String(error)}`,
      );
    }
  }

  /**
   * Stripe only ever sends people back to Collabute: the Mac app's deep links or
   * an https page on collabute.ai (or LANDING_URL). Anything else falls back.
   */
  private allowedReturnUrl(returnUrl?: string): string | null {
    if (!returnUrl) return null;
    let url: URL;
    try {
      url = new URL(returnUrl);
    } catch {
      return null;
    }
    if (url.protocol === 'collabute:' || url.protocol === 'collabute-dev:') return url.toString();
    if (url.protocol !== 'https:') return null;
    const landingHost = (() => {
      const landing = this.config('LANDING_URL');
      try {
        return landing ? new URL(landing).hostname : null;
      } catch {
        return null;
      }
    })();
    const host = url.hostname.toLowerCase();
    const trusted = host === 'collabute.ai' || host.endsWith('.collabute.ai') || host === landingHost;
    return trusted ? url.toString() : null;
  }

  private resolveReturnUrl(returnUrl?: string): string {
    return this.allowedReturnUrl(returnUrl) ?? 'collabute://billing/return';
  }

  private successUrl(returnUrl?: string): string {
    return (
      this.allowedReturnUrl(returnUrl) ?? 'collabute://billing/success?session_id={CHECKOUT_SESSION_ID}'
    );
  }

  private cancelUrl(returnUrl?: string): string {
    return this.allowedReturnUrl(returnUrl) ?? 'collabute://billing/cancel';
  }
}
