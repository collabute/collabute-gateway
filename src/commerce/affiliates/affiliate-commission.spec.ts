import {
  commissionAmountCents,
  commissionAvailableAt,
  commissionBaseCents,
  isWithinCommissionWindow,
  normalizeAffiliateCode,
  reversalDeltaCents,
} from './affiliate-commission';

describe('affiliate commission math', () => {
  it('pays 25% of what was paid, excluding tax', () => {
    // $24 plan + $2.40 tax, settled in USD.
    const base = commissionBaseCents({
      settledCents: 2640,
      invoiceTotalCents: 2640,
      invoiceTotalExcludingTaxCents: 2400,
    });
    expect(base).toBe(2400);
    expect(commissionAmountCents(base, 25)).toBe(600);
  });

  it('uses the USD settlement for invoices billed in another currency', () => {
    // €30 incl. €5 VAT that settled as $33.
    expect(
      commissionBaseCents({
        settledCents: 3300,
        invoiceTotalCents: 3000,
        invoiceTotalExcludingTaxCents: 2500,
      }),
    ).toBe(2750);
  });

  it('earns nothing on $0 invoices such as trials', () => {
    expect(
      commissionBaseCents({ settledCents: 0, invoiceTotalCents: 0, invoiceTotalExcludingTaxCents: 0 }),
    ).toBe(0);
  });

  it('covers 12 monthly payments and stops at the 13th', () => {
    const first = new Date('2026-01-15T10:00:00Z');
    expect(isWithinCommissionWindow(first, 12, new Date('2026-12-15T10:00:00Z'))).toBe(true);
    // A retried month-12 charge that lands a few days late still counts.
    expect(isWithinCommissionWindow(first, 12, new Date('2026-12-28T10:00:00Z'))).toBe(true);
    expect(isWithinCommissionWindow(first, 12, new Date('2027-01-15T10:00:00Z'))).toBe(false);
  });

  it('pays an annual plan once over a 12-month window', () => {
    const first = new Date('2026-03-01T00:00:00Z');
    expect(isWithinCommissionWindow(first, 12, first)).toBe(true);
    expect(isWithinCommissionWindow(first, 12, new Date('2027-03-01T00:00:00Z'))).toBe(false);
  });

  it('holds earnings for 60 days', () => {
    expect(commissionAvailableAt(new Date('2026-01-01T00:00:00Z')).toISOString()).toBe(
      '2026-03-02T00:00:00.000Z',
    );
  });

  it('reverses refunds proportionally and only once per refunded amount', () => {
    expect(
      reversalDeltaCents({
        commissionCents: 600,
        chargeAmountCents: 2640,
        refundedCents: 1320,
        alreadyReversedCents: 0,
      }),
    ).toBe(300);
    expect(
      reversalDeltaCents({
        commissionCents: 600,
        chargeAmountCents: 2640,
        refundedCents: 2640,
        alreadyReversedCents: 300,
      }),
    ).toBe(300);
    expect(
      reversalDeltaCents({
        commissionCents: 600,
        chargeAmountCents: 2640,
        refundedCents: 2640,
        alreadyReversedCents: 600,
      }),
    ).toBe(0);
  });

  it('turns names into link codes', () => {
    expect(normalizeAffiliateCode('  Jane Doe! ')).toBe('jane-doe');
    expect(normalizeAffiliateCode('JEV')).toBe('jev');
  });
});
