import type Stripe from 'stripe';
import { automationEventForStripe } from './automation-events';
import { allHold, firstThatHolds } from './automation-conditions';

const event = (type: string, object: Record<string, unknown>, previous?: Record<string, unknown>) =>
  ({ id: 'evt_1', type, created: 1_800_000_000, data: { object: { customer: 'cus_1', ...object }, previous_attributes: previous } }) as unknown as Stripe.Event;

describe('automationEventForStripe', () => {
  it('maps a new active subscription and a trial converting to active', () => {
    expect(automationEventForStripe(event('customer.subscription.created', { status: 'active' }))?.name).toBe('subscription.activated');
    expect(automationEventForStripe(event('customer.subscription.updated', { status: 'active' }, { status: 'trialing' }))?.name).toBe(
      'subscription.activated',
    );
  });

  it('ignores trials starting, unrelated updates and recoveries from past due', () => {
    expect(automationEventForStripe(event('customer.subscription.created', { status: 'trialing' }))).toBeNull();
    expect(automationEventForStripe(event('customer.subscription.updated', { status: 'active' }, { cancel_at_period_end: true }))).toBeNull();
    expect(automationEventForStripe(event('customer.subscription.updated', { status: 'active' }, { status: 'past_due' }))).toBeNull();
  });

  it('maps cancellations, trial endings and failed payments with stable dedupe keys', () => {
    expect(automationEventForStripe(event('customer.subscription.deleted', { id: 'sub_1' }))).toMatchObject({ name: 'subscription.canceled', dedupeKey: 'stripe:evt_1' });
    expect(automationEventForStripe(event('customer.subscription.trial_will_end', { id: 'sub_1', trial_end: 1_800_000_000 }))).toMatchObject({
      name: 'trial.ending',
      data: { subscription_id: 'sub_1', trial_end_at: new Date(1_800_000_000_000).toISOString() },
      dedupeKey: 'stripe:trial-ending:sub_1:1800000000',
    });
    expect(automationEventForStripe(event('invoice.payment_failed', { id: 'in_1' }))).toMatchObject({ name: 'payment.failed', dedupeKey: 'stripe:payment-failed:in_1' });
    expect(automationEventForStripe(event('invoice.paid', { id: 'in_1' }))).toBeNull();
    expect(automationEventForStripe(event('invoice.payment_failed', { id: 'in_1', customer: null }))).toBeNull();
  });
});

describe('conditions', () => {
  const facts = (truths: string[]) => async (key: string) => truths.includes(key);

  it('requires every "only if" and honours negation', async () => {
    expect(await allHold([{ key: 'recorded_meeting', negate: true }], facts([]))).toBe(true);
    expect(await allHold([{ key: 'recorded_meeting', negate: true }], facts(['recorded_meeting']))).toBe(false);
    expect(await allHold([], facts([]))).toBe(true);
  });

  it('returns the first "stop if" that holds', async () => {
    const exits = [{ key: 'is_paying', negate: false }, { key: 'invite_pending', negate: true }];
    expect(await firstThatHolds(exits, facts(['invite_pending']))).toBeNull();
    expect(await firstThatHolds(exits, facts([]))).toEqual({ key: 'invite_pending', negate: true });
  });
});
