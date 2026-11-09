import { Injectable, Logger } from '@nestjs/common';
import Stripe from 'stripe';
import { ConfigService } from '@/core/config/config.service';
import { PERK_CLAIMS, isPerkCode } from './perks';

const CACHE_MS = 60_000;

/** How many claims are left on a programme's promotion code, for the perk page. */
@Injectable()
export class PerksService {
  private readonly logger = new Logger(PerksService.name);
  private readonly stripe: Stripe | null;
  private readonly cache = new Map<string, { remaining: number | null; at: number }>();

  constructor(configService: ConfigService) {
    const key = configService.get('STRIPE_SECRET_KEY');
    this.stripe = typeof key === 'string' && key ? new Stripe(key, { apiVersion: '2025-08-27.basil' }) : null;
  }

  async remaining(rawCode: string): Promise<{ code: string; remaining: number | null } | null> {
    const code = rawCode.trim().toUpperCase();
    if (!isPerkCode(code)) return null;

    const cached = this.cache.get(code);
    if (cached && Date.now() - cached.at < CACHE_MS) return { code, remaining: cached.remaining };

    let remaining: number | null = null;
    if (this.stripe) {
      try {
        const { data } = await this.stripe.promotionCodes.list({ code, limit: 1 });
        const promotion = data[0];
        if (promotion) {
          const max = promotion.max_redemptions ?? PERK_CLAIMS;
          remaining = promotion.active ? Math.max(0, max - promotion.times_redeemed) : 0;
        }
      } catch (error) {
        this.logger.warn(`Perk code ${code} could not be read: ${String(error)}`);
      }
    }
    this.cache.set(code, { remaining, at: Date.now() });
    return { code, remaining };
  }
}
