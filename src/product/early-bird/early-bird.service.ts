import { Injectable, Logger } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import { DrizzleService } from '@/database/drizzle.service';
import { earlyBirdSignups } from '@/database/schema';
import type { CreateEarlyBirdSignupDto, EarlyBirdSignupStatus } from './early-bird.types';

@Injectable()
export class EarlyBirdService {
  private readonly logger = new Logger(EarlyBirdService.name);

  constructor(private readonly drizzle: DrizzleService) {}

  async createSignup(input: CreateEarlyBirdSignupDto): Promise<EarlyBirdSignupStatus> {
    if (input.website.trim().length > 0) {
      return 'subscribed';
    }

    const normalizedEmail = input.email.trim().toLowerCase();

    const [created] = await this.drizzle.db
      .insert(earlyBirdSignups)
      .values({
        email: normalizedEmail,
        requestedPlatform: input.requestedPlatform,
        detectedPlatform: input.detectedPlatform,
        source: input.source,
      })
      .onConflictDoNothing({ target: earlyBirdSignups.email })
      .returning({ id: earlyBirdSignups.id });

    if (created) {
      this.logger.log(`Created early bird signup for ${normalizedEmail}`);
      return 'subscribed';
    }

    await this.drizzle.db
      .update(earlyBirdSignups)
      .set({
        requestedPlatform: input.requestedPlatform,
        detectedPlatform: input.detectedPlatform,
        source: input.source,
        updatedAt: new Date(),
      })
      .where(eq(earlyBirdSignups.email, normalizedEmail));

    this.logger.log(`Early bird signup already exists for ${normalizedEmail}`);
    return 'already_joined';
  }
}
