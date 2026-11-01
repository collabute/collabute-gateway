import type Stripe from 'stripe';
import { StripeWebhookController } from './stripe-webhook.controller';

describe('StripeWebhookController with personal plans', () => {
  const previousFlag = process.env.BILLING_V2;
  const billingService = {
    handleCheckoutCompleted: jest.fn(),
    handleSubscriptionUpdated: jest.fn(),
    handleInvoicePaid: jest.fn().mockResolvedValue(null),
  };
  const affiliates = { recordInvoicePaid: jest.fn() };
  const personal = {
    handleCheckoutCompleted: jest.fn(),
    isPersonalSubscription: jest.fn(),
    isPersonalCustomer: jest.fn(),
    syncSubscription: jest.fn(),
  };
  let event: Stripe.Event;
  let controller: StripeWebhookController;

  beforeEach(() => {
    jest.clearAllMocks();
    controller = new StripeWebhookController(
      { get: jest.fn(() => undefined) } as never,
      billingService as never,
      affiliates as never,
      personal as never,
    );
    Object.assign(controller as unknown as Record<string, unknown>, {
      stripe: { webhooks: { constructEventAsync: jest.fn(async () => event) } },
      webhookSecret: 'whsec_test',
    });
  });

  afterEach(() => {
    if (previousFlag === undefined) delete process.env.BILLING_V2;
    else process.env.BILLING_V2 = previousFlag;
  });

  function deliver(type: string, object: unknown) {
    event = { id: 'evt_1', type, data: { object } } as unknown as Stripe.Event;
    return controller.handleWebhook({ rawBody: Buffer.from('{}') } as never, 'sig');
  }

  it('routes credit purchases and personal subscriptions to personal billing', async () => {
    process.env.BILLING_V2 = '1';
    personal.handleCheckoutCompleted.mockResolvedValue(true);
    personal.isPersonalSubscription.mockResolvedValue(true);

    await deliver('checkout.session.completed', { id: 'cs_1', mode: 'payment' });
    await deliver('customer.subscription.updated', { id: 'sub_1' });

    expect(personal.handleCheckoutCompleted).toHaveBeenCalledTimes(1);
    expect(personal.syncSubscription).toHaveBeenCalledWith({ id: 'sub_1' });
    expect(billingService.handleCheckoutCompleted).not.toHaveBeenCalled();
    expect(billingService.handleSubscriptionUpdated).not.toHaveBeenCalled();
  });

  it('falls back to organization billing for organization subscriptions', async () => {
    process.env.BILLING_V2 = '1';
    personal.isPersonalSubscription.mockResolvedValue(false);
    await deliver('customer.subscription.updated', { id: 'sub_org' });
    expect(personal.syncSubscription).not.toHaveBeenCalled();
    expect(billingService.handleSubscriptionUpdated).toHaveBeenCalledWith({ id: 'sub_org' });
  });

  it('ignores personal billing entirely when the flag is off', async () => {
    delete process.env.BILLING_V2;
    await deliver('customer.subscription.updated', { id: 'sub_1' });
    expect(personal.isPersonalSubscription).not.toHaveBeenCalled();
    expect(billingService.handleSubscriptionUpdated).toHaveBeenCalledWith({ id: 'sub_1' });
  });
});
