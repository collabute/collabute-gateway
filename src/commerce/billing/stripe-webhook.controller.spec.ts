import { Test, TestingModule } from '@nestjs/testing';
import type Stripe from 'stripe';
import { StripeWebhookController } from './stripe-webhook.controller';
import { BillingService } from './billing.service';
import { AffiliatesService } from '@/commerce/affiliates/affiliates.service';
import { ConfigService } from '@/core/config/config.service';

const constructEventAsync = jest.fn();
jest.mock('stripe', () =>
  jest.fn().mockImplementation(() => ({
    webhooks: { constructEventAsync },
  })),
);

describe('StripeWebhookController', () => {
  let controller: StripeWebhookController;

  const billingServiceMock = {
    handleCheckoutCompleted: jest.fn().mockResolvedValue(undefined),
    handleSubscriptionCreated: jest.fn().mockResolvedValue(undefined),
    handleSubscriptionUpdated: jest.fn().mockResolvedValue(undefined),
    handleSubscriptionDeleted: jest.fn().mockResolvedValue(undefined),
    handlePaymentFailed: jest.fn().mockResolvedValue(undefined),
    handleTrialWillEnd: jest.fn().mockResolvedValue(undefined),
    handleInvoicePaid: jest.fn().mockResolvedValue('org_1'),
  };

  const affiliatesServiceMock = {
    recordInvoicePaid: jest.fn().mockResolvedValue(undefined),
    recordChargeReversal: jest.fn().mockResolvedValue(undefined),
    recordDisputeLost: jest.fn().mockResolvedValue(undefined),
  };

  const configServiceMock = {
    get: jest.fn((key: string) => {
      if (key === 'STRIPE_SECRET_KEY') return 'sk_test_123';
      if (key === 'STRIPE_WEBHOOK_SECRET') return 'whsec_test_123';
      return undefined;
    }),
  };

  function buildRequest(): { rawBody: Buffer } {
    return { rawBody: Buffer.from('{}') };
  }

  beforeEach(async () => {
    jest.clearAllMocks();

    const module: TestingModule = await Test.createTestingModule({
      controllers: [StripeWebhookController],
      providers: [
        { provide: BillingService, useValue: billingServiceMock },
        { provide: AffiliatesService, useValue: affiliatesServiceMock },
        { provide: ConfigService, useValue: configServiceMock },
      ],
    }).compile();

    controller = module.get<StripeWebhookController>(StripeWebhookController);
  });

  it('routes invoice.payment_failed to BillingService.handlePaymentFailed', async () => {
    const invoice = { id: 'in_123' } as unknown as Stripe.Invoice;
    constructEventAsync.mockResolvedValueOnce({
      id: 'evt_1',
      type: 'invoice.payment_failed',
      data: { object: invoice },
    });

    const result = await controller.handleWebhook(buildRequest() as never, 'sig_test');

    expect(result).toEqual({ received: true });
    expect(billingServiceMock.handlePaymentFailed).toHaveBeenCalledWith(invoice);
  });

  it('does not call handlePaymentFailed when the invoice is missing an id', async () => {
    const invoice = {} as unknown as Stripe.Invoice;
    constructEventAsync.mockResolvedValueOnce({
      id: 'evt_2',
      type: 'invoice.payment_failed',
      data: { object: invoice },
    });

    const result = await controller.handleWebhook(buildRequest() as never, 'sig_test');

    expect(result).toEqual({ received: true });
    expect(billingServiceMock.handlePaymentFailed).not.toHaveBeenCalled();
  });

  it('routes customer.subscription.trial_will_end to BillingService.handleTrialWillEnd', async () => {
    const subscription = { id: 'sub_123' } as unknown as Stripe.Subscription;
    constructEventAsync.mockResolvedValueOnce({
      id: 'evt_3',
      type: 'customer.subscription.trial_will_end',
      data: { object: subscription },
    });

    const result = await controller.handleWebhook(buildRequest() as never, 'sig_test');

    expect(result).toEqual({ received: true });
    expect(billingServiceMock.handleTrialWillEnd).toHaveBeenCalledWith(subscription);
  });

  it('does not call handleTrialWillEnd when the subscription is missing an id', async () => {
    const subscription = {} as unknown as Stripe.Subscription;
    constructEventAsync.mockResolvedValueOnce({
      id: 'evt_4',
      type: 'customer.subscription.trial_will_end',
      data: { object: subscription },
    });

    const result = await controller.handleWebhook(buildRequest() as never, 'sig_test');

    expect(result).toEqual({ received: true });
    expect(billingServiceMock.handleTrialWillEnd).not.toHaveBeenCalled();
  });

  it('records affiliate commission for invoice.paid with the resolved workspace', async () => {
    const invoice = { id: 'in_paid' } as unknown as Stripe.Invoice;
    constructEventAsync.mockResolvedValueOnce({
      id: 'evt_5',
      type: 'invoice.paid',
      data: { object: invoice },
    });

    await controller.handleWebhook(buildRequest() as never, 'sig_test');

    expect(billingServiceMock.handleInvoicePaid).toHaveBeenCalledWith(invoice);
    expect(affiliatesServiceMock.recordInvoicePaid).toHaveBeenCalledWith(invoice, 'org_1');
  });

  it('reverses affiliate commission by the cumulative refund on charge.refunded', async () => {
    const charge = { id: 'ch_1', amount: 2400, amount_refunded: 1200 } as unknown as Stripe.Charge;
    constructEventAsync.mockResolvedValueOnce({
      id: 'evt_6',
      type: 'charge.refunded',
      data: { object: charge },
    });

    await controller.handleWebhook(buildRequest() as never, 'sig_test');

    expect(affiliatesServiceMock.recordChargeReversal).toHaveBeenCalledWith(charge, 1200);
  });

  it('only reverses affiliate commission for disputes that were lost', async () => {
    constructEventAsync.mockResolvedValueOnce({
      id: 'evt_7',
      type: 'charge.dispute.closed',
      data: { object: { id: 'dp_1', status: 'won' } },
    });

    await controller.handleWebhook(buildRequest() as never, 'sig_test');

    expect(affiliatesServiceMock.recordDisputeLost).not.toHaveBeenCalled();
  });
});
