import { Module } from '@nestjs/common';
import { YearInReviewController } from './year-in-review.controller';
import { YearInReviewService } from './year-in-review.service';

export type * from './year-in-review.types';

/** GET /api/year-in-review/:year — "Your 2026 in Collabute" stats for the signed-in user. */
@Module({
  controllers: [YearInReviewController],
  providers: [YearInReviewService],
})
export class YearInReviewModule {}
