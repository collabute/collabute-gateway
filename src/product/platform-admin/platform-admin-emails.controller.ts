import { BadRequestException, Controller, Get, NotFoundException, Param, Query, UseGuards } from '@nestjs/common';
import { z } from 'zod';
import { EmailAnalyticsQueries, resolveRange } from '@/core/email/analytics/email-analytics.queries';
import { EMAIL_STATUSES } from '@/core/email/analytics/ses-event';
import { PlatformAdminGuard } from './platform-admin.guard';

const optionalText = z
  .string()
  .trim()
  .max(320)
  .optional()
  .transform((value) => value || undefined);

const rangeSchema = z.object({ from: optionalText, to: optionalText });
const pageSchema = z.object({
  page: z.coerce.number().int().min(0).max(10_000).default(0),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
});
const listSchema = rangeSchema.merge(pageSchema).extend({
  status: z.enum(EMAIL_STATUSES).optional(),
  template: optionalText,
  q: optionalText,
  recipient: optionalText,
});
const recipientsSchema = rangeSchema.merge(pageSchema).extend({ q: optionalText });

function parse<T extends z.ZodTypeAny>(schema: T, query: unknown): z.infer<T> {
  const parsed = schema.safeParse(query ?? {});
  if (!parsed.success) throw new BadRequestException('Invalid filters.');
  return parsed.data;
}

/** Email analytics for the platform admin dashboard. */
@Controller('api/platform-admin/emails')
@UseGuards(PlatformAdminGuard)
export class PlatformAdminEmailsController {
  constructor(private readonly queries: EmailAnalyticsQueries) {}

  @Get('overview')
  overview(@Query() query: unknown) {
    const { from, to } = parse(rangeSchema, query);
    return this.queries.overview(resolveRange(from, to));
  }

  @Get('templates')
  templates(@Query() query: unknown) {
    const { from, to } = parse(rangeSchema, query);
    return this.queries.templates(resolveRange(from, to));
  }

  @Get('recipients')
  recipients(@Query() query: unknown) {
    const { from, to, q, page, pageSize } = parse(recipientsSchema, query);
    return this.queries.recipients(resolveRange(from, to), q, page, pageSize);
  }

  /** Addresses to leave out of a bulk send: product emails off, hard bounces, complaints. */
  @Get('exclusions')
  exclusions() {
    return this.queries.exclusions();
  }

  @Get()
  list(@Query() query: unknown) {
    const { from, to, status, template, q, recipient, page, pageSize } = parse(listSchema, query);
    return this.queries.list(
      { range: resolveRange(from, to), status, template, search: q, recipient },
      page,
      pageSize,
    );
  }

  @Get(':id')
  async detail(@Param('id') id: string) {
    const email = await this.queries.detail(id);
    if (!email) throw new NotFoundException('Email not found.');
    return email;
  }
}
