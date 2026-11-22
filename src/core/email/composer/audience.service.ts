import { Injectable, Logger } from '@nestjs/common';
import { ListSuppressedDestinationsCommand, SESv2Client } from '@aws-sdk/client-sesv2';
import { and, eq, inArray, isNotNull, sql } from 'drizzle-orm';
import { ConfigService } from '@/core/config/config.service';
import { DrizzleService } from '@/database/drizzle.service';
import {
  member,
  organizationBilling,
  userBilling,
  users,
  type EmailAudienceDefinition,
} from '@/database/schema';
import { EmailAnalyticsQueries } from '@/core/email/analytics/email-analytics.queries';
import { PlatformAdminService } from '@/product/platform-admin/platform-admin.service';

export interface AudienceRecipient {
  userId: string;
  email: string;
  firstName: string | null;
}

export interface AudienceExclusions {
  productTipsOff: number;
  suppressed: number;
  hardBounced: number;
  complained: number;
  internal: number;
  notUsers: number;
  invalid: number;
}

export interface ResolvedAudience {
  matched: number;
  recipients: AudienceRecipient[];
  excluded: AudienceExclusions;
  suppressionListChecked: boolean;
}

/** Addresses a send must skip, with the reason checked first winning. */
export interface ExclusionLists {
  productTipsOff: Set<string>;
  suppressed: Set<string>;
  hardBounced: Set<string>;
  complained: Set<string>;
  suppressionListChecked: boolean;
}

const INTERNAL_DOMAINS = ['collabute.com', 'collabute.ai'];
const TEST_DOMAINS = ['example.com', 'example.org', 'test.com', 'mailinator.com'];
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const SUPPRESSION_CACHE_MS = 5 * 60 * 1000;

export function firstNameOf(name: string | null | undefined): string | null {
  const first = name?.trim().split(/\s+/)[0];
  if (!first || first.includes('@')) return null;
  return first.charAt(0).toUpperCase() + first.slice(1);
}

export function isInternalAddress(email: string): boolean {
  const [local, domain] = email.split('@');
  if (!domain) return true;
  if (INTERNAL_DOMAINS.includes(domain) || TEST_DOMAINS.includes(domain)) return true;
  return /\+(test|qa|demo)\b/.test(local);
}

/** Parses a pasted list: commas, semicolons, spaces or new lines; "Name <a@b.c>" works too. */
export function parsePastedEmails(emails: string[]): { valid: string[]; invalid: number } {
  const valid = new Set<string>();
  let invalid = 0;
  for (const entry of emails.flatMap((value) => value.split(/[,;\n\r\t]+/))) {
    const trimmed = entry.trim();
    if (!trimmed) continue;
    const bracketed = /<([^>]+)>/.exec(trimmed)?.[1];
    const words = (bracketed ?? trimmed).split(/\s+/).map((word) => word.toLowerCase());
    const found = words.filter((word) => EMAIL_PATTERN.test(word));
    if (found.length === 0) invalid += 1;
    for (const address of found) valid.add(address);
  }
  return { valid: [...valid], invalid };
}

/** Drops excluded addresses and counts why. Pure, for tests. */
export function applyExclusions(
  candidates: AudienceRecipient[],
  lists: ExclusionLists,
  options: { marketing: boolean; skipInternal: boolean },
): { recipients: AudienceRecipient[]; excluded: Omit<AudienceExclusions, 'notUsers' | 'invalid'> } {
  const excluded = { productTipsOff: 0, suppressed: 0, hardBounced: 0, complained: 0, internal: 0 };
  const recipients: AudienceRecipient[] = [];
  const seen = new Set<string>();
  for (const candidate of candidates) {
    const email = candidate.email.trim().toLowerCase();
    if (seen.has(email)) continue;
    seen.add(email);
    if (lists.complained.has(email)) excluded.complained += 1;
    else if (lists.hardBounced.has(email)) excluded.hardBounced += 1;
    else if (lists.suppressed.has(email)) excluded.suppressed += 1;
    else if (options.marketing && lists.productTipsOff.has(email)) excluded.productTipsOff += 1;
    else if (options.skipInternal && isInternalAddress(email)) excluded.internal += 1;
    else recipients.push({ ...candidate, email });
  }
  return { recipients, excluded };
}

@Injectable()
export class AudienceService {
  private readonly logger = new Logger(AudienceService.name);
  private readonly ses: SESv2Client;
  private suppressionCache: { expiresAt: number; addresses: Set<string> } | null = null;

  constructor(
    private readonly drizzle: DrizzleService,
    private readonly queries: EmailAnalyticsQueries,
    private readonly platformAdmin: PlatformAdminService,
    configService: ConfigService,
  ) {
    const region =
      configService.get('SES_REGION')?.trim() || configService.get('AWS_REGION')?.trim() || 'us-east-1';
    this.ses = new SESv2Client({ region });
  }

  async resolve(audience: EmailAudienceDefinition): Promise<ResolvedAudience> {
    const { candidates, notUsers, invalid } = await this.candidates(audience);
    const lists = await this.exclusionLists();
    const { recipients, excluded } = applyExclusions(candidates, lists, {
      marketing: true,
      skipInternal: audience.kind !== 'list',
    });
    return {
      matched: candidates.length,
      recipients,
      excluded: { ...excluded, notUsers, invalid },
      suppressionListChecked: lists.suppressionListChecked,
    };
  }

  async exclusionLists(): Promise<ExclusionLists> {
    const [exclusions, suppression] = await Promise.all([
      this.queries.exclusions(),
      this.suppressionList(),
    ]);
    return {
      productTipsOff: new Set(exclusions.productTipsOff),
      hardBounced: new Set(exclusions.hardBounced),
      complained: new Set(exclusions.complained),
      suppressed: suppression ?? new Set(),
      suppressionListChecked: suppression !== null,
    };
  }

  /** The SES account suppression list (bounces and complaints SES itself blocks). Null if unreadable. */
  private async suppressionList(): Promise<Set<string> | null> {
    if (this.suppressionCache && this.suppressionCache.expiresAt > Date.now()) {
      return this.suppressionCache.addresses;
    }
    try {
      const addresses = new Set<string>();
      let nextToken: string | undefined;
      do {
        const page = await this.ses.send(
          new ListSuppressedDestinationsCommand({ PageSize: 1000, NextToken: nextToken }),
        );
        for (const entry of page.SuppressedDestinationSummaries ?? []) {
          if (entry.EmailAddress) addresses.add(entry.EmailAddress.toLowerCase());
        }
        nextToken = page.NextToken;
      } while (nextToken);
      this.suppressionCache = { expiresAt: Date.now() + SUPPRESSION_CACHE_MS, addresses };
      return addresses;
    } catch (error) {
      this.logger.warn(
        `SES suppression list unavailable: ${error instanceof Error ? error.message : String(error)}`,
      );
      return null;
    }
  }

  private async candidates(
    audience: EmailAudienceDefinition,
  ): Promise<{ candidates: AudienceRecipient[]; notUsers: number; invalid: number }> {
    const base = {
      userId: users.id,
      email: users.email,
      name: users.name,
      verified: users.emailVerified,
    };
    const toRecipients = (rows: Array<{ userId: string; email: string; name: string | null; verified: boolean }>) => {
      const verified = rows.filter((row) => row.verified && EMAIL_PATTERN.test(row.email));
      return {
        candidates: verified.map((row) => ({
          userId: row.userId,
          email: row.email.toLowerCase(),
          firstName: firstNameOf(row.name),
        })),
        invalid: rows.length - verified.length,
      };
    };

    switch (audience.kind) {
      case 'all': {
        const rows = await this.drizzle.db.select(base).from(users);
        return { ...toRecipients(rows), notUsers: 0 };
      }
      case 'plan': {
        const plans = new Set(audience.plans ?? []);
        const tier = sql<string>`case
          when ${userBilling.lifetimeTier} = 'ultra' or (${userBilling.compTier} = 'ultra' and ${userBilling.compUntil} > now())
            or (${userBilling.status} in ('active','trialing','past_due','unpaid') and ${userBilling.currentTier} = 'ultra') then 'ultra'
          when ${userBilling.lifetimeTier} = 'pro' or (${userBilling.compTier} = 'pro' and ${userBilling.compUntil} > now())
            or (${userBilling.status} in ('active','trialing','past_due','unpaid') and ${userBilling.currentTier} = 'pro') then 'pro'
          when ${userBilling.lifetimeTier} = 'lite' or (${userBilling.compTier} = 'lite' and ${userBilling.compUntil} > now())
            or (${userBilling.status} in ('active','trialing','past_due','unpaid') and ${userBilling.currentTier} = 'lite') then 'lite'
          else 'free' end`;
        const personal = await this.drizzle.db
          .select({ ...base, tier })
          .from(users)
          .leftJoin(userBilling, eq(userBilling.userId, users.id));
        const team = plans.has('team')
          ? await this.drizzle.db
              .selectDistinct(base)
              .from(organizationBilling)
              .innerJoin(member, eq(member.organizationId, organizationBilling.organizationId))
              .innerJoin(users, eq(users.id, member.userId))
              .where(
                and(
                  inArray(organizationBilling.status, ['active', 'trialing', 'past_due']),
                  sql`${organizationBilling.currentTier} <> 'free'`,
                ),
              )
          : [];
        const rows = [...personal.filter((row) => plans.has(row.tier)), ...team];
        return { ...toRecipients(rows), notUsers: 0 };
      }
      case 'paying':
      case 'trial':
      case 'coupon': {
        const want = audience.kind === 'coupon' ? 'comped' : audience.kind;
        const statuses = await this.platformAdmin.stripeCustomerBillingStatuses();
        const customerIds = [...(statuses ?? new Map()).entries()]
          .filter(([, status]) => status === want)
          .map(([customerId]) => customerId);
        if (customerIds.length === 0) return { candidates: [], notUsers: 0, invalid: 0 };
        const [personal, team] = await Promise.all([
          this.drizzle.db
            .select(base)
            .from(userBilling)
            .innerJoin(users, eq(users.id, userBilling.userId))
            .where(inArray(userBilling.stripeCustomerId, customerIds)),
          this.drizzle.db
            .selectDistinct(base)
            .from(organizationBilling)
            .innerJoin(member, eq(member.organizationId, organizationBilling.organizationId))
            .innerJoin(users, eq(users.id, member.userId))
            .where(
              and(
                isNotNull(organizationBilling.stripeCustomerId),
                inArray(organizationBilling.stripeCustomerId, customerIds),
              ),
            ),
        ]);
        return { ...toRecipients([...personal, ...team]), notUsers: 0 };
      }
      case 'list': {
        const { valid, invalid } = parsePastedEmails(audience.emails ?? []);
        if (valid.length === 0) return { candidates: [], notUsers: 0, invalid };
        const rows = await this.drizzle.db
          .select(base)
          .from(users)
          .where(inArray(sql`lower(${users.email})`, valid));
        const found = toRecipients(rows);
        const matchedEmails = new Set(rows.map((row) => row.email.toLowerCase()));
        return {
          candidates: found.candidates,
          notUsers: valid.filter((email) => !matchedEmails.has(email)).length,
          invalid: invalid + found.invalid,
        };
      }
    }
  }
}
