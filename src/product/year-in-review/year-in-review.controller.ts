import { Controller, Get, Header, NotFoundException, Param, Query } from '@nestjs/common';
import { z } from 'zod';
import { CurrentUser } from '@/core/common/decorators/current-user.decorator';
import type { RequestUser } from '@/identity/session/types';
import { YearInReviewService } from './year-in-review.service';
import type { YearInReview2026 } from './year-in-review.types';

/** Only 2026 has a year in review. */
export const yearInReviewYearSchema = z.literal('2026');
/** A hint for users with no saved zone; an unknown zone falls back to UTC. */
export const yearInReviewTimezoneSchema = z.string().trim().min(1).max(64).optional();

/** Signed-in only (global auth guard). Each user sees only their own stats. */
@Controller('api/year-in-review')
export class YearInReviewController {
  constructor(private readonly yearInReview: YearInReviewService) {}

  @Get(':year')
  @Header('Cache-Control', 'private, no-store')
  get(
    @CurrentUser() user: RequestUser,
    @Param('year') year: string,
    @Query('tz') tz?: unknown,
  ): Promise<YearInReview2026> {
    if (!yearInReviewYearSchema.safeParse(year).success) {
      throw new NotFoundException('No year in review for that year');
    }
    const timezone = yearInReviewTimezoneSchema.safeParse(tz);
    return this.yearInReview.get(user.id, timezone.success ? timezone.data : undefined);
  }
}
