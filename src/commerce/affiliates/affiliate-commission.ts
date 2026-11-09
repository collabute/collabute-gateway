const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Commissions wait this long before they can be withdrawn. Managed Payments lets
 * Stripe refund a purchase for up to 60 days, so earnings settle after that.
 */
export const COMMISSION_HOLD_DAYS = 60;
export const MIN_PAYOUT_CENTS = 5_000;
export const DEFAULT_COMMISSION_PERCENT = 25;
export const DEFAULT_COMMISSION_MONTHS = 12;
/** Flat bounty for a referred person who dictates their first 2,000 Flow words: $5. */
export const DEFAULT_BOUNTY_CENTS = 500;
/** Bounties wait two weeks before they can be withdrawn, so fake accounts can be caught first. */
export const BOUNTY_HOLD_DAYS = 14;

export function bountyAvailableAt(activatedAt: Date): Date {
  return new Date(activatedAt.getTime() + BOUNTY_HOLD_DAYS * DAY_MS);
}

/** Bounty rows reuse the invoice id column, keyed by referral, so a referral pays out once. */
export function bountyKey(referralId: string): string {
  return `bounty:${referralId}`;
}
/**
 * A renewal lands on the anniversary of the first payment, sometimes a little late.
 * Closing the window a few days early keeps month N+1 from counting as month N.
 */
const WINDOW_CLOSE_EARLY_DAYS = 3;

export const AFFILIATE_CODE_PATTERN = /^[a-z0-9][a-z0-9-]{1,30}[a-z0-9]$/;

export function normalizeAffiliateCode(input: string): string {
  return input
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 32);
}

/** The part of a payment that excludes tax, in the currency the money settled in. */
export function commissionBaseCents(input: {
  settledCents: number;
  invoiceTotalCents: number;
  invoiceTotalExcludingTaxCents: number | null;
}): number {
  const { settledCents, invoiceTotalCents, invoiceTotalExcludingTaxCents } = input;
  if (settledCents <= 0 || invoiceTotalCents <= 0) return 0;
  const excludingTax = Math.min(
    invoiceTotalCents,
    Math.max(0, invoiceTotalExcludingTaxCents ?? invoiceTotalCents),
  );
  return Math.floor((settledCents * excludingTax) / invoiceTotalCents);
}

export function commissionAmountCents(baseCents: number, percent: number): number {
  return Math.floor((baseCents * percent) / 100);
}

export function commissionWindowEnd(firstPaidAt: Date, months: number): Date {
  const end = new Date(firstPaidAt);
  end.setUTCMonth(end.getUTCMonth() + months);
  return new Date(end.getTime() - WINDOW_CLOSE_EARLY_DAYS * DAY_MS);
}

export function isWithinCommissionWindow(firstPaidAt: Date, months: number, paidAt: Date): boolean {
  return paidAt.getTime() < commissionWindowEnd(firstPaidAt, months).getTime();
}

export function commissionAvailableAt(paidAt: Date): Date {
  return new Date(paidAt.getTime() + COMMISSION_HOLD_DAYS * DAY_MS);
}

/**
 * How much more to take back after a refund or lost dispute. Refund events report
 * the cumulative refunded amount, so this subtracts what earlier reversals took.
 */
export function reversalDeltaCents(input: {
  commissionCents: number;
  chargeAmountCents: number;
  refundedCents: number;
  alreadyReversedCents: number;
}): number {
  const { commissionCents, chargeAmountCents, refundedCents, alreadyReversedCents } = input;
  if (commissionCents <= 0 || chargeAmountCents <= 0) return 0;
  const fraction = Math.min(1, Math.max(0, refundedCents / chargeAmountCents));
  const target = Math.round(commissionCents * fraction);
  return Math.max(0, target - alreadyReversedCents);
}
