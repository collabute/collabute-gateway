import {
  BadRequestException,
  Controller,
  Headers,
  HttpCode,
  HttpStatus,
  Post,
  Req,
} from '@nestjs/common';
import type { Request } from 'express';
import { Public } from '@/common/decorators/public.decorator';
import { ConfigService } from '@/config/config.service';
import type { Config } from '@/config/config.types';
import { BillingService } from './billing.service';
import Stripe from 'stripe';

interface RawBodyRequest extends Request {
  rawBody?: Buffer;
}

@Controller('api/webhooks/stripe')
export class StripeWebhookController {
  private stripe: Stripe | null = null;
  private webhookSecret: string | null = null;

  constructor(
    private readonly configService: ConfigService,
    private readonly billingService: BillingService,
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

    switch (event.type) {
      case 'checkout.session.completed': {
        const session = event.data.object as Stripe.Checkout.Session;
        if (session.mode === 'subscription') {
          await this.billingService.handleCheckoutCompleted(session);
        }
        break;
      }
      case 'customer.subscription.created': {
        // Fallback if checkout.session.completed failed (e.g. webhook error)
        const subscription = event.data.object as Stripe.Subscription;
        await this.billingService.handleSubscriptionCreated(subscription);
        break;
      }
      case 'customer.subscription.updated': {
        const subscription = event.data.object as Stripe.Subscription;
        await this.billingService.handleSubscriptionUpdated(subscription);
        break;
      }
      case 'customer.subscription.deleted': {
        const subscription = event.data.object as Stripe.Subscription;
        await this.billingService.handleSubscriptionDeleted(subscription);
        break;
      }
      default:
        // Ignore unhandled event types
        break;
    }

    return { received: true };
  }
}
