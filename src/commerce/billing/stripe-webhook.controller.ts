import {
  BadRequestException,
  Controller,
  Headers,
  HttpCode,
  HttpStatus,
  Logger,
  Optional,
  Post,
  Req,
} from '@nestjs/common';
import type { Request } from 'express';
import { Public } from '@/core/common/decorators/public.decorator';
import { ConfigService } from '@/core/config/config.service';
import type { Config } from '@/core/config/config.types';
import { AffiliatesService } from '@/commerce/affiliates/affiliates.service';
import { BillingService } from './billing.service';
import { isBillingV2Enabled } from './billing.types';
import { PersonalBillingService } from './personal-billing.service';
import { AutomationEventsService } from '@/core/email/composer/automation-events';
import Stripe from 'stripe';

interface RawBodyRequest extends Request {
  rawBody?: Buffer;
}

@Controller('api/webhooks/stripe')
export class StripeWebhookController {
  private readonly logger = new Logger(StripeWebhookController.name);
  private stripe: Stripe | null = null;
  private webhookSecret: string | null = null;

  constructor(
    private readonly configService: ConfigService,
    private readonly billingService: BillingService,
    private readonly affiliatesService: AffiliatesService,
    @Optional() private readonly personalBilling?: PersonalBillingService,
    @Optional() private readonly automationEvents?: AutomationEventsService,
  ) {
    const secretKey = this.configService.get('STRIPE_SECRET_KEY' as keyof Config) as
      | string
      | undefined;
    const whSecret = this.configService.get('STRIPE_WEBHOOK_SECRET' as keyof Config) as
      | string
      | undefined;
    if (secretKey && whSecret && typeof secretKey === 'string' && typeof whSecret === 'string') {
      this.stripe = new Stripe(secretKey, { apiVersion: '2025-08-27.basil' });
      this.webhookSecret = whSecret;
    }
  }

  @Post()
  @Public()
  @HttpCode(HttpStatus.OK)
  async handleWebhook(
    @Req() request: RawBodyRequest,
    @Headers('stripe-signature') signatureHeader?: string,
  ): Promise<{ received: true }> {
    const payload = request.rawBody;
    if (!payload || !signatureHeader) {
      throw new BadRequestException('Missing webhook body or signature');
    }

    if (!this.stripe || !this.webhookSecret) {
      throw new BadRequestException('Stripe webhook not configured');
    }

    let event: Stripe.Event;
    try {
      event = await this.stripe.webhooks.constructEventAsync(
        payload,
        signatureHeader,
        this.webhookSecret,
      );
    } catch (err) {
      throw new BadRequestException(`Webhook signature verification failed: ${err}`);
    }

    const personal = isBillingV2Enabled() ? (this.personalBilling ?? null) : null;
    if (personal && (await this.handlePersonalEvent(personal, event))) {
      await this.automationEvents?.recordStripeEvent(event);
      return { received: true };
    }

    switch (event.type) {
      case 'checkout.session.completed': {
        this.logger.log(`Handling Stripe webhook event: ${event.type}`);
        const session = event.data.object as Stripe.Checkout.Session;
        if (session.mode === 'subscription') {
          if (typeof session.subscription !== 'string' || typeof session.customer !== 'string') {
            this.logger.warn(
              'checkout.session.completed missing subscription/customer identifiers',
              {
                subscription: session.subscription,
                customer: session.customer,
              },
            );
            break;
          }
          await this.billingService.handleCheckoutCompleted(session);
        } else {
          this.logger.log('Ignoring checkout.session.completed for non-subscription mode', {
            eventId: event.id,
            mode: session.mode,
          });
        }
        break;
      }
      case 'customer.subscription.created': {
        this.logger.log(`Handling Stripe webhook event: ${event.type}`);
        // Fallback if checkout.session.completed failed (e.g. webhook error)
        const subscription = event.data.object as Stripe.Subscription;
        if (typeof subscription.id !== 'string') {
          this.logger.warn('customer.subscription.created missing subscription id');
          break;
        }
        await this.billingService.handleSubscriptionCreated(subscription);
        break;
      }
      case 'customer.subscription.updated': {
        this.logger.log(`Handling Stripe webhook event: ${event.type}`);
        const subscription = event.data.object as Stripe.Subscription;
        if (typeof subscription.id !== 'string') {
          this.logger.warn('customer.subscription.updated missing subscription id');
          break;
        }
        await this.billingService.handleSubscriptionUpdated(subscription);
        break;
      }
      case 'customer.subscription.deleted': {
        this.logger.log(`Handling Stripe webhook event: ${event.type}`);
        const subscription = event.data.object as Stripe.Subscription;
        if (typeof subscription.id !== 'string') {
          this.logger.warn('customer.subscription.deleted missing subscription id');
          break;
        }
        await this.billingService.handleSubscriptionDeleted(subscription);
        break;
      }
      case 'invoice.payment_failed': {
        this.logger.log(`Handling Stripe webhook event: ${event.type}`);
        const invoice = event.data.object as Stripe.Invoice;
        if (typeof invoice.id !== 'string') {
          this.logger.warn('invoice.payment_failed missing invoice id');
          break;
        }
        await this.billingService.handlePaymentFailed(invoice);
        break;
      }
      case 'invoice.paid': {
        this.logger.log(`Handling Stripe webhook event: ${event.type}`);
        const invoice = event.data.object as Stripe.Invoice;
        if (typeof invoice.id !== 'string') {
          this.logger.warn('invoice.paid missing invoice id');
          break;
        }
        const organizationId = await this.billingService.handleInvoicePaid(invoice);
        await this.affiliatesService.recordInvoicePaid(invoice, organizationId);
        break;
      }
      case 'charge.refunded': {
        this.logger.log(`Handling Stripe webhook event: ${event.type}`);
        const charge = event.data.object as Stripe.Charge;
        await this.affiliatesService.recordChargeReversal(charge, charge.amount_refunded);
        break;
      }
      case 'charge.dispute.closed': {
        this.logger.log(`Handling Stripe webhook event: ${event.type}`);
        const dispute = event.data.object as Stripe.Dispute;
        if (dispute.status === 'lost') {
          await this.affiliatesService.recordDisputeLost(dispute);
        }
        break;
      }
      case 'customer.subscription.trial_will_end': {
        this.logger.log(`Handling Stripe webhook event: ${event.type}`);
        const subscription = event.data.object as Stripe.Subscription;
        if (typeof subscription.id !== 'string') {
          this.logger.warn('customer.subscription.trial_will_end missing subscription id');
          break;
        }
        await this.billingService.handleTrialWillEnd(subscription);
        break;
      }
      default:
        this.logger.debug(`Ignoring unhandled Stripe webhook event type: ${event.type}`);
        break;
    }

    await this.automationEvents?.recordStripeEvent(event);
    return { received: true };
  }

  /**
   * Personal plans (BILLING_V2). Returns true when the event was handled here;
   * events for organization subscriptions fall through to the handlers above.
   */
  private async handlePersonalEvent(
    personal: PersonalBillingService,
    event: Stripe.Event,
  ): Promise<boolean> {
    switch (event.type) {
      case 'checkout.session.completed':
      case 'checkout.session.async_payment_succeeded': {
        const session = event.data.object as Stripe.Checkout.Session;
        const handled = await personal.handleCheckoutCompleted(session);
        if (handled) this.logger.log(`Handled personal billing event: ${event.type}`);
        return handled || event.type === 'checkout.session.async_payment_succeeded';
      }
      case 'customer.subscription.created':
      case 'customer.subscription.updated':
      case 'customer.subscription.deleted':
      case 'customer.subscription.trial_will_end': {
        const subscription = event.data.object as Stripe.Subscription;
        if (typeof subscription.id !== 'string') return false;
        if (!(await personal.isPersonalSubscription(subscription))) return false;
        this.logger.log(`Handling personal billing event: ${event.type}`);
        if (event.type !== 'customer.subscription.trial_will_end') {
          await personal.syncSubscription(subscription);
        }
        return true;
      }
      case 'invoice.payment_failed': {
        // The subscription.updated event that follows carries past_due.
        const invoice = event.data.object as Stripe.Invoice;
        const customerId = typeof invoice.customer === 'string' ? invoice.customer : null;
        return personal.isPersonalCustomer(customerId);
      }
      default:
        return false;
    }
  }
}
