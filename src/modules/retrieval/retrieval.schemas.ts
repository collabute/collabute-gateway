import { z } from 'zod';
import { RETRIEVAL_DEFAULTS } from './retrieval.types';

const isoDateSchema = z.string().datetime({ offset: true });

export const retrievalItemTypeSchema = z.enum([
  'meeting',
  'decision',
  'topic',
  'task',
  'outcome',
  'feedback',
  'insight',
]);

export const retrievalContextScopeSchema = z.enum(['home', 'meeting']);

export const retrievalSearchRequestSchema = z
  .object({
    query: z.string().trim().min(1),
    contextScope: retrievalContextScopeSchema,
    meetingId: z.string().trim().min(1).optional(),
    topK: z.number().int().min(1).max(RETRIEVAL_DEFAULTS.maxTopK).optional(),
    includeGraph: z.boolean().optional(),
    filters: z
      .object({
        types: z.array(retrievalItemTypeSchema).min(1).optional(),
        since: isoDateSchema.optional(),
        until: isoDateSchema.optional(),
      })
      .optional(),
  })
  .superRefine((value, ctx) => {
    if (value.contextScope === 'meeting' && !value.meetingId) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'meetingId is required when contextScope is "meeting"',
        path: ['meetingId'],
      });
    }

    if (value.filters?.since && value.filters?.until) {
      const since = Date.parse(value.filters.since);
      const until = Date.parse(value.filters.until);
      if (!Number.isNaN(since) && !Number.isNaN(until) && since > until) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: 'filters.since must be <= filters.until',
          path: ['filters', 'since'],
        });
      }
    }
  });

export const retrievalConnectionsQuerySchema = z.object({
  limit: z.number().int().min(1).max(RETRIEVAL_DEFAULTS.maxTopK).optional(),
});

export type RetrievalSearchRequestDto = z.infer<typeof retrievalSearchRequestSchema>;
export type RetrievalConnectionsQueryDto = z.infer<typeof retrievalConnectionsQuerySchema>;
