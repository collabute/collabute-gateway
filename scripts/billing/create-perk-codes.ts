/**
 * Creates the programme perk codes in Stripe: one coupon (50% off, repeating for
 * 3 months, Pro product only) and a promotion code per programme (ANTLER50,
 * DFHQ50), each limited to 10 redemptions by first-time customers.
 * Dry run by default. Safe to re-run: existing codes are left alone.
 *
 *   STRIPE_SECRET_KEY=sk_test_... STRIPE_PRO_MONTHLY_PRICE_ID_V2=price_... \
 *     tsx scripts/billing/create-perk-codes.ts            # dry run
 *   ... tsx scripts/billing/create-perk-codes.ts --apply  # write
 *
 * Run it against Stripe test mode first. Live mode needs the user's go-ahead.
 */
import Stripe from 'stripe';
import {
  PERK_CLAIMS,
  PERK_CODES,
  PERK_MONTHS,
  PERK_PERCENT_OFF,
} from '../../src/commerce/growth/perks';
import { isEntrypoint } from '../is-entrypoint';

const COUPON_ID = `perk-pro-${PERK_PERCENT_OFF}-${PERK_MONTHS}m`;

export async function createPerkCodes(stripe: Stripe, proPriceId: string, apply: boolean): Promise<string[]> {
  const log: string[] = [];
  const price = await stripe.prices.retrieve(proPriceId);
  const productId = typeof price.product === 'string' ? price.product : price.product.id;
  log.push(`Pro price ${proPriceId} (${price.unit_amount} ${price.currency}/${price.recurring?.interval}) → product ${productId}`);
  if (price.recurring?.interval !== 'month') {
    throw new Error(`${proPriceId} is not a monthly price. Pass the Pro monthly price.`);
  }

  // The coupon is limited by product. If the product also has a yearly price,
  // 50% off "for 3 months" would take half off a whole year's invoice.
  const { data: siblings } = await stripe.prices.list({ product: productId, active: true, limit: 100 });
  const yearly = siblings.filter((sibling) => sibling.recurring && sibling.recurring.interval !== 'month');
  if (yearly.length > 0) {
    throw new Error(
      `Product ${productId} also has non-monthly prices (${yearly.map((p) => p.id).join(', ')}). ` +
        'Put Pro monthly on its own product, or restrict the codes another way, before creating them.',
    );
  }
  log.push(`Product ${productId} has only monthly prices`);

  let coupon: Stripe.Coupon | null = await stripe.coupons.retrieve(COUPON_ID).catch(() => null);
  if (coupon) {
    log.push(`Coupon ${COUPON_ID} exists`);
  } else if (apply) {
    coupon = await stripe.coupons.create({
      id: COUPON_ID,
      name: `Programme perk: ${PERK_PERCENT_OFF}% off Pro for ${PERK_MONTHS} months`,
      percent_off: PERK_PERCENT_OFF,
      duration: 'repeating',
      duration_in_months: PERK_MONTHS,
      applies_to: { products: [productId] },
    });
    log.push(`Created coupon ${coupon.id}`);
  } else {
    log.push(`Would create coupon ${COUPON_ID}: ${PERK_PERCENT_OFF}% off ${productId}, repeating ${PERK_MONTHS} months`);
  }

  for (const perk of PERK_CODES) {
    const { data } = await stripe.promotionCodes.list({ code: perk.code, limit: 1 });
    if (data[0]) {
      log.push(`${perk.code} exists (${data[0].times_redeemed}/${data[0].max_redemptions ?? '∞'} used, active=${data[0].active})`);
      continue;
    }
    if (!apply || !coupon) {
      log.push(`Would create ${perk.code} for ${perk.programme}: max ${PERK_CLAIMS}, first-time customers only`);
      continue;
    }
    const created = await stripe.promotionCodes.create({
      coupon: coupon.id,
      code: perk.code,
      max_redemptions: PERK_CLAIMS,
      restrictions: { first_time_transaction: true },
      metadata: { programme: perk.programme, source: 'perk-page' },
    });
    log.push(`Created ${created.code} (${created.id})`);
  }
  return log;
}

if (isEntrypoint(import.meta)) {
  const key = process.env.STRIPE_SECRET_KEY;
  const priceId = process.env.STRIPE_PRO_MONTHLY_PRICE_ID_V2;
  if (!key || !priceId) {
    console.error('Set STRIPE_SECRET_KEY and STRIPE_PRO_MONTHLY_PRICE_ID_V2.');
    process.exit(1);
  }
  const apply = process.argv.includes('--apply');
  console.log(`${key.startsWith('sk_live') ? 'LIVE' : 'TEST'} mode, ${apply ? 'applying' : 'dry run'}`);
  createPerkCodes(new Stripe(key, { apiVersion: '2025-08-27.basil' }), priceId, apply)
    .then((lines) => console.log(lines.join('\n')))
    .catch((error: unknown) => {
      console.error(error);
      process.exit(1);
    });
}
