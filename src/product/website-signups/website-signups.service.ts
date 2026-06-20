import { Injectable, Logger } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import { DrizzleService } from '@/database/drizzle.service';
import { websiteSignupRecords } from '@/database/schema';
import type { CreateWebsiteSignupDto, WebsiteSignupStatus } from './website-signups.types';

@Injectable()
export class WebsiteSignupsService {
  private readonly logger = new Logger(WebsiteSignupsService.name);

  constructor(private readonly drizzle: DrizzleService) {}

  async createSignup(input: CreateWebsiteSignupDto): Promise<WebsiteSignupStatus> {
    if (input.website.trim().length > 0) {
      return 'created';
    }

    const normalizedEmail = input.email.trim().toLowerCase();

    const [created] = await this.drizzle.db
      .insert(websiteSignupRecords)
      .values({
        email: normalizedEmail,
        source: input.source,
        detectedPlatform: input.detectedPlatform,
        requestedPlatform: input.requestedPlatform,
        pageUrl: input.pageUrl,
        referrer: input.referrer,
      })
      .onConflictDoNothing({ target: websiteSignupRecords.email })
      .returning({ id: websiteSignupRecords.id });

    if (created) {
      this.logger.log(`Created website signup record for ${normalizedEmail}`);
      return 'created';
    }

    await this.drizzle.db
      .update(websiteSignupRecords)
      .set({
        source: input.source,
        detectedPlatform: input.detectedPlatform,
        requestedPlatform: input.requestedPlatform,
        pageUrl: input.pageUrl,
        referrer: input.referrer,
        updatedAt: new Date(),
      })
      .where(eq(websiteSignupRecords.email, normalizedEmail));

    this.logger.log(`Updated website signup record for ${normalizedEmail}`);
    return 'updated';
  }
}
