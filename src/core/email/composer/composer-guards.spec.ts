import { applyExclusions, firstNameOf, isInternalAddress, parsePastedEmails } from './audience.service';
import { campaignTagFor, contentHashOf, isAllowedTestRecipient, sendProblems } from './email-campaigns.service';
import { emailAssetKey } from './email-assets.service';
import { isExcluded } from './email-composer.runner';
import { renewalFrom, subscriptionRenews } from './automation-conditions';

const lists = () => ({
  productTipsOff: new Set(['off@x.com']),
  suppressed: new Set(['supp@x.com']),
  hardBounced: new Set(['bounce@x.com']),
  complained: new Set(['spam@x.com', 'off2@x.com']),
  suppressionListChecked: true,
});

describe('audience', () => {
  it('parses pasted lists in any shape and counts junk', () => {
    expect(parsePastedEmails(['A@x.com, b@y.com;\nSam <c@z.com>', 'nope', 'a@x.com'])).toEqual({
      valid: ['a@x.com', 'b@y.com', 'c@z.com'],
      invalid: 1,
    });
  });

  it('excludes complaints, bounces, suppression, product tips off and internal addresses, once each', () => {
    const people = ['spam@x.com', 'bounce@x.com', 'supp@x.com', 'off@x.com', 'me@collabute.com', 'qa+test@gmail.com', 'ok@x.com', 'OK@x.com'].map(
      (email) => ({ userId: email, email, firstName: null }),
    );
    const result = applyExclusions(people, lists(), { marketing: true, skipInternal: true });
    expect(result.recipients.map((r) => r.email)).toEqual(['ok@x.com']);
    expect(result.excluded).toEqual({ productTipsOff: 1, suppressed: 1, hardBounced: 1, complained: 1, internal: 2 });
  });

  it('keeps product-tips-off people for transactional sends and internal ones for pasted lists', () => {
    const people = [{ userId: '1', email: 'off@x.com', firstName: null }, { userId: '2', email: 'me@collabute.com', firstName: null }];
    expect(applyExclusions(people, lists(), { marketing: false, skipInternal: false }).recipients).toHaveLength(2);
  });

  it('derives first names and internal addresses', () => {
    expect(firstNameOf('sam lee')).toBe('Sam');
    expect(firstNameOf('sam@x.com')).toBeNull();
    expect(firstNameOf(null)).toBeNull();
    expect(isInternalAddress('a@collabute.ai')).toBe(true);
    expect(isInternalAddress('a@gmail.com')).toBe(false);
  });
});

describe('campaign guards', () => {
  const base = { subject: 'Hi', preheader: null, html: '<p>x</p>', text: 'x', audience: { kind: 'all' as const }, replyTo: 'behrooz@collabute.com', fromName: 'Collabute' };

  it('hashes everything the confirm step shows', () => {
    expect(contentHashOf(base)).toBe(contentHashOf({ ...base }));
    expect(contentHashOf(base)).not.toBe(contentHashOf({ ...base, subject: 'Hi!' }));
    expect(contentHashOf(base)).not.toBe(contentHashOf({ ...base, audience: { kind: 'paying' } }));
  });

  it('lists what blocks a send', async () => {
    expect(await sendProblems({ ...base, format: 'html' })).toEqual([]);
    expect(await sendProblems({ ...base, subject: ' ', html: '<p>{{FIRST_NAME}}</p>', format: 'html' })).toEqual([
      'Add a subject.',
      'Unknown merge tags: {{FIRST_NAME}}.',
    ]);
  });

  it('only lets test emails go to Behrooz or the configured extras', () => {
    expect(isAllowedTestRecipient('Behrooz@collabute.com', undefined)).toBe(true);
    expect(isAllowedTestRecipient('someone@gmail.com', undefined)).toBe(false);
    expect(isAllowedTestRecipient('me@gmail.com', ' me@gmail.com, other@x.com')).toBe(true);
  });

  it('makes SES-safe campaign tags', () => {
    expect(campaignTagFor('iOS beta: TestFlight!', new Date('2026-11-22T00:00:00Z'))).toMatch(/^ios-beta-testflight-20261122-[0-9a-f]{4}$/);
  });
});

describe('email assets', () => {
  it('builds a public key under email/ and refuses non-images and big files', () => {
    expect(emailAssetKey({ folder: 'Launch Week!', filename: 'Hero Shot.PNG', contentType: 'image/png', size: 1000 }, new Date('2026-11-22T00:00:00Z'))).toMatch(
      /^email\/launch-week\/20261122-[0-9a-f]{8}-hero-shot\.png$/,
    );
    expect(() => emailAssetKey({ folder: 'x', filename: 'a.svg', contentType: 'image/svg+xml', size: 10 })).toThrow('PNG, JPEG, GIF or WebP');
    expect(() => emailAssetKey({ folder: 'x', filename: 'a.png', contentType: 'image/png', size: 6 * 1024 * 1024 })).toThrow('5 MB');
    expect(() => emailAssetKey({ folder: '../', filename: 'a.png', contentType: 'image/png', size: 10 })).toThrow('folder');
  });
});

describe('runner exclusions', () => {
  it('re-checks opt-outs at send time', () => {
    expect(isExcluded('OFF@x.com', lists(), true)).toBe('Turned product emails off');
    expect(isExcluded('off@x.com', lists(), false)).toBeNull();
    expect(isExcluded('bounce@x.com', lists(), false)).toBe('Address bounced before');
  });
});

describe('trial renewal', () => {
  const trialing = { status: 'trialing' as const, cancel_at_period_end: false, cancel_at: null, trial_end: 1_800_000_000 };

  it('only renews a live subscription that is not set to end', () => {
    expect(subscriptionRenews(trialing)).toBe(true);
    expect(subscriptionRenews({ ...trialing, cancel_at_period_end: true })).toBe(false);
    expect(subscriptionRenews({ ...trialing, cancel_at: 1_800_000_000 })).toBe(false);
    expect(subscriptionRenews({ ...trialing, cancel_at: 1_900_000_000 })).toBe(true);
    expect(subscriptionRenews({ ...trialing, status: 'canceled' })).toBe(false);
    expect(subscriptionRenews({ ...trialing, status: 'active', trial_end: null, cancel_at: 1_900_000_000 })).toBe(false);
  });

  it('names the next charge after discounts, and nothing when a coupon covers it', () => {
    expect(renewalFrom({ amount_due: 2900, currency: 'usd' })).toEqual({ amount: '$29.00' });
    expect(renewalFrom({ amount_due: 1450, currency: 'usd' })).toEqual({ amount: '$14.50' });
    expect(renewalFrom({ amount_due: 0, currency: 'usd' })).toBeNull();
    expect(renewalFrom({ amount_due: 3000, currency: 'jpy' })).toEqual({ amount: '¥3,000' });
  });
});
