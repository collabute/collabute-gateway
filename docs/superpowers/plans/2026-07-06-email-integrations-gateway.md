# Email Integrations (Gateway) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Send Collabute-branded emails when a user connects or disconnects a Google, Microsoft, or Notion integration, plus a proactive health-check that catches silent Google/Microsoft token revocation before the user notices anything is broken.

**Architecture:** Two new `UserNotificationType` values (`INTEGRATION_CONNECTED`, `INTEGRATION_DISCONNECTED`) flow through the *existing* preference-gated pipeline established in Phase 1-3 (`InboxService.create()` → `EmailService.sendForNotification()` → the same Inngest `notification/email.send` event → `EMAIL_TEMPLATES` registry) — this is a different pipeline from Phase 4's always-on transactional path, chosen because integration events are a natural fit for the `INTEGRATIONS` preference category a user can turn off. A new shared `IntegrationNotificationService` centralizes the "resolve the connecting user's organization, then create the notification, never throw" logic so it isn't duplicated three times across Google/Microsoft/Notion. A new cron task extends the *existing* `cron-runner.job.ts` (Railway's every-15-minutes cron container, gated by an internal time window) rather than adding a new Inngest scheduled function — this deliberately avoids a circular module dependency explained in Task 8.

**Tech Stack:** NestJS, Drizzle ORM (Postgres), React Email, Inngest (existing notification pipeline only — this phase adds no new Inngest functions), Jest.

## Global Constraints

- Every email dispatch triggered by this phase must be fire-and-forget and must never throw into the OAuth connect/disconnect/refresh control path — an email failure must never block a legitimate integration operation (same "no-op silently" contract used in every prior phase).
- Test files must be `*.spec.ts` — this repo's jest `testRegex` only matches that suffix (confirmed repeatedly in Phases 1-4; a `*.test.ts` file is silently never run).
- `EMAIL_TEMPLATES` is `Partial<Record<UserNotificationType, EmailTemplate>>` — every enum value this phase adds must get a registered template, or it will silently no-op at send time.
- `CreateNotificationInput.organizationId` is a **required** `string` (see `src/product/inbox/inbox.types.ts:25`) — every call site must resolve a real organization id before calling `InboxService.create()`.
- Do NOT add an `INTEGRATION_EXPIRING` enum value this phase. The original project-wide design spec listed it, but investigation found no integration in this repo has a genuine "expiring soon, not yet dead" state: Google/Microsoft access tokens auto-refresh 5 minutes before expiry on every use (there is no lead-time window to warn during), and Notion tokens never expire at all. Adding an enum value nothing will ever set is dead schema surface — YAGNI. If a real use for it turns up in a future phase (e.g. for Slack/Teams), add it then.
- Several existing spec files instantiate their service under test with `new XyzService(mockA, mockB)` directly (NOT NestJS `TestingModule` DI) — e.g. `src/integrations/google-oauth/google-oauth.service.spec.ts:16`. Any task that adds a constructor parameter to one of these services MUST update every existing `new XyzService(...)` call site in that spec file to pass a mock for the new parameter, or the existing tests will fail to compile.

---

### Task 1: Add INTEGRATIONS category and INTEGRATION_CONNECTED/DISCONNECTED enum values

**Files:**
- Modify: `src/database/schema/enums.ts:93-111`
- Create: new migration under `drizzle/` (generated, not hand-written)

**Interfaces:**
- Produces: `UserNotificationType` now includes `'INTEGRATION_CONNECTED' | 'INTEGRATION_DISCONNECTED'`. `NOTIFICATION_CATEGORIES` now includes `'INTEGRATIONS'`. Every later task in this plan depends on these two enum values existing.

- [ ] **Step 1: Edit the enum and category arrays**

In `src/database/schema/enums.ts`, change:

```ts
export const userNotificationTypeEnum = pgEnum('UserNotificationType', [
  'TASK_APPROVED',
  'TASK_UPDATED',
  'TASK_CREATED',
  'MEETING_COMPLETED',
  'TRANSCRIPT_READY',
  'SYNC_COMPLETED',
  'MEETING_STARTING_SOON',
  'ACTION_ITEM_DETECTED',
  'TASK_COMMENTED',
  'TASK_DUE_SOON',
  'TASK_OVERDUE',
]);
```

to:

```ts
export const userNotificationTypeEnum = pgEnum('UserNotificationType', [
  'TASK_APPROVED',
  'TASK_UPDATED',
  'TASK_CREATED',
  'MEETING_COMPLETED',
  'TRANSCRIPT_READY',
  'SYNC_COMPLETED',
  'MEETING_STARTING_SOON',
  'ACTION_ITEM_DETECTED',
  'TASK_COMMENTED',
  'TASK_DUE_SOON',
  'TASK_OVERDUE',
  'INTEGRATION_CONNECTED',
  'INTEGRATION_DISCONNECTED',
]);
```

And change:

```ts
export const NOTIFICATION_CATEGORIES = [
  'MEETING_SUMMARY',
  'TICKET_UPDATE',
  'BLOCKER_ALERT',
] as const;
```

to:

```ts
export const NOTIFICATION_CATEGORIES = [
  'MEETING_SUMMARY',
  'TICKET_UPDATE',
  'BLOCKER_ALERT',
  'INTEGRATIONS',
] as const;
```

- [ ] **Step 2: Generate the migration**

Run: `pnpm run db:generate`

Expected: a new file appears under `drizzle/` (e.g. `drizzle/0066_<generated-name>.sql`) containing `ALTER TYPE "public"."UserNotificationType" ADD VALUE ...` statements for both new values. Open the generated SQL file and confirm it contains exactly two `ADD VALUE` statements for `INTEGRATION_CONNECTED` and `INTEGRATION_DISCONNECTED`, and nothing else unexpected (no accidental drop/rename of other enum values). `drizzle/meta/_journal.json` will also be updated automatically — do not hand-edit it.

- [ ] **Step 3: Apply the migration locally and verify**

Run: `pnpm run db:migrate`

Expected: migration applies without error. Then run:

```bash
pnpm test -- src/core/email/email-templates.registry.spec.ts src/product/inbox
```

Expected: all existing tests still pass (this step only adds enum values; it should not change behavior of any existing code path).

- [ ] **Step 4: Commit**

```bash
git add src/database/schema/enums.ts drizzle/
git commit -m "feat(db): add INTEGRATIONS category and INTEGRATION_CONNECTED/DISCONNECTED notification types"
```

---

### Task 2: Add the shared IntegrationEmail template and register it

**Files:**
- Create: `src/core/email/templates/integration-email.tsx`
- Create: `src/core/email/templates/integration-email.spec.ts`
- Modify: `src/core/email/email-templates.registry.ts`

**Interfaces:**
- Consumes: `BaseLayout` (`src/core/email/templates/base-layout.tsx`), `BRAND` (`src/core/email/templates/brand-tokens.ts`) — both already exist from Phase 1, reused unmodified.
- Produces: `IntegrationEmail(props: IntegrationEmailProps): ReactElement` with `IntegrationEmailProps { heading: string; description?: string; actionUrl?: string; preferenceUrl: string }` — same shape as the existing `TaskUpdateEmail` (`src/core/email/templates/task-update.tsx`), so Task 5/6/7's callers can pass a title/description exactly like every other notification type in this codebase. `EMAIL_TEMPLATES.INTEGRATION_CONNECTED` and `EMAIL_TEMPLATES.INTEGRATION_DISCONNECTED` are both registered after this task — every later task's emails render through these two registry entries.

- [ ] **Step 1: Write the failing test**

Create `src/core/email/templates/integration-email.spec.ts`:

```ts
import { render } from '@react-email/render';
import { IntegrationEmail } from './integration-email';

describe('IntegrationEmail', () => {
  it('renders heading and description with no action button when actionUrl is absent', async () => {
    const react = IntegrationEmail({
      heading: 'Google Calendar connected',
      description: 'Your Google account is now connected to Collabute.',
      preferenceUrl: 'https://gateway.collabute.com/email-preferences?token=abc',
    });

    const html = await render(react);
    expect(html).toContain('Google Calendar connected');
    expect(html).toContain('Your Google account is now connected to Collabute.');
    expect(html).not.toContain('<a'.concat(''));
  });

  it('renders an action button when actionUrl is provided', async () => {
    const react = IntegrationEmail({
      heading: 'Notion disconnected',
      description: 'Reconnect it in Settings to keep using it.',
      actionUrl: 'https://app.collabute.com/settings/integrations',
      preferenceUrl: 'https://gateway.collabute.com/email-preferences?token=abc',
    });

    const html = await render(react);
    expect(html).toContain('Notion disconnected');
    expect(html).toContain('https://app.collabute.com/settings/integrations');
  });
});
```

Note: the first test's `expect(html).not.toContain('<a'.concat(''))` is a deliberately weak placeholder-style assertion — replace it in Step 3 once you've rendered the no-`actionUrl` case once and can see what markup is actually absent (there IS a `<a>` tag for the preference-center link in every email via `BaseLayout`, so asserting "no anchor tags at all" would be wrong). Instead assert the button text itself is absent, e.g. `expect(html).not.toContain('Reconnect')` paired with never passing that word in the no-actionUrl case — write the real assertion once you see the rendered HTML in Step 2.

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm test -- src/core/email/templates/integration-email.spec.ts`
Expected: FAIL with "Cannot find module './integration-email'"

- [ ] **Step 3: Write the implementation**

Create `src/core/email/templates/integration-email.tsx`:

```tsx
import { Button, Text } from '@react-email/components';
import { BaseLayout } from './base-layout';
import { BRAND } from './brand-tokens';

export interface IntegrationEmailProps {
  heading: string;
  description?: string;
  actionUrl?: string;
  preferenceUrl: string;
}

export function IntegrationEmail({
  heading,
  description,
  actionUrl,
  preferenceUrl,
}: IntegrationEmailProps) {
  return (
    <BaseLayout previewText={heading} heading={heading} preferenceUrl={preferenceUrl}>
      {description ? <Text style={{ color: BRAND.foreground }}>{description}</Text> : null}
      {actionUrl ? (
        <Button
          href={actionUrl}
          style={{
            backgroundColor: BRAND.primary,
            color: '#ffffff',
            padding: '12px 20px',
            borderRadius: '6px',
            fontSize: '14px',
          }}
        >
          Manage integrations
        </Button>
      ) : null}
    </BaseLayout>
  );
}
```

Now fix the test's placeholder assertion from Step 1: replace

```ts
    expect(html).not.toContain('<a'.concat(''));
```

with

```ts
    expect(html).not.toContain('Manage integrations');
```

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm test -- src/core/email/templates/integration-email.spec.ts`
Expected: PASS (2/2)

- [ ] **Step 5: Register both notification types in the registry**

In `src/core/email/email-templates.registry.ts`, add the import:

```ts
import { IntegrationEmail } from './templates/integration-email';
```

Add two new entries to `EMAIL_TEMPLATES` (after the `TASK_OVERDUE` entry, before the closing `};`):

```ts
  INTEGRATION_CONNECTED: (input, preferenceUrl) => ({
    subject: input.title,
    react: IntegrationEmail({
      heading: input.title,
      description: input.description,
      actionUrl: input.actionUrl,
      preferenceUrl,
    }),
  }),
  INTEGRATION_DISCONNECTED: (input, preferenceUrl) => ({
    subject: input.title,
    react: IntegrationEmail({
      heading: input.title,
      description: input.description,
      actionUrl: input.actionUrl,
      preferenceUrl,
    }),
  }),
```

- [ ] **Step 6: Write a registry test for both new entries**

Add to `src/core/email/email-templates.registry.spec.ts` (following the exact style of the existing `TASK_CREATED` test at line 127):

```ts
  it('has an INTEGRATION_CONNECTED template that renders the connected integration name', async () => {
    const template = EMAIL_TEMPLATES.INTEGRATION_CONNECTED;
    expect(template).toBeDefined();

    const { subject, react } = template!(
      {
        userId: 'user_1',
        organizationId: 'org_1',
        type: 'INTEGRATION_CONNECTED',
        category: 'INTEGRATIONS',
        title: 'Google Calendar connected',
        description: 'Your Google account is now connected to Collabute.',
      },
      'https://gateway.collabute.com/email-preferences?token=abc',
    );

    expect(subject).toBe('Google Calendar connected');
    const html = await render(react);
    expect(html).toContain('Google Calendar connected');
    expect(html).toContain('Your Google account is now connected to Collabute.');
  });

  it('has an INTEGRATION_DISCONNECTED template that renders the disconnected integration name', async () => {
    const template = EMAIL_TEMPLATES.INTEGRATION_DISCONNECTED;
    expect(template).toBeDefined();

    const { subject, react } = template!(
      {
        userId: 'user_1',
        organizationId: 'org_1',
        type: 'INTEGRATION_DISCONNECTED',
        category: 'INTEGRATIONS',
        title: 'Notion disconnected',
        description: 'Your Notion account was disconnected from Collabute.',
      },
      'https://gateway.collabute.com/email-preferences?token=abc',
    );

    expect(subject).toBe('Notion disconnected');
    const html = await render(react);
    expect(html).toContain('Notion disconnected');
    expect(html).toContain('Your Notion account was disconnected from Collabute.');
  });
```

Note `render` and `UserNotificationType` are already imported at the top of this file (see existing tests) — no new imports needed for this step.

- [ ] **Step 7: Run tests to verify they pass**

Run: `pnpm test -- src/core/email/templates/integration-email.spec.ts src/core/email/email-templates.registry.spec.ts`
Expected: PASS (all tests in both files)

- [ ] **Step 8: Commit**

```bash
git add src/core/email/templates/integration-email.tsx src/core/email/templates/integration-email.spec.ts src/core/email/email-templates.registry.ts src/core/email/email-templates.registry.spec.ts
git commit -m "feat(email): add IntegrationEmail template, register INTEGRATION_CONNECTED/DISCONNECTED"
```

---

### Task 3: Add resolveUserOrganizationId helper

**Files:**
- Create: `src/identity/organization/resolve-user-organization.ts`
- Create: `src/identity/organization/resolve-user-organization.spec.ts`

**Interfaces:**
- Consumes: `DrizzleService` (`src/database/drizzle.service.ts`), `member` table (`src/database/schema/auth.ts:91-106`, columns `id`, `organizationId`, `userId`, `role` (`text`, default `'member'`), `createdAt`).
- Produces: `resolveUserOrganizationId(drizzle: DrizzleService, userId: string): Promise<string | null>` — Task 4's `IntegrationNotificationService` depends on this exact signature.

**Why this exists:** Google/Microsoft/Notion OAuth connections are stored per-user with no `organizationId` column at all (confirmed: `googleOAuthTokens`, `microsoftOAuthTokens`, `notionConnections` schemas). `InboxService.create()` requires a non-null `organizationId`. This resolves it deterministically from the user's memberships — picking the highest-privilege, oldest membership as a stable tiebreaker (same tiebreak *shape* as `pickPreferredMembership` in `src/identity/session/services/session-enricher.service.ts:286`, but without that function's paid-subscription join, which is irrelevant here and would require pulling in billing tables this helper has no other reason to touch).

- [ ] **Step 1: Write the failing test**

Create `src/identity/organization/resolve-user-organization.spec.ts`:

```ts
import { resolveUserOrganizationId } from './resolve-user-organization';

function makeDrizzleMock(rows: Array<{ organizationId: string; role: string; createdAt: Date }>) {
  return {
    db: {
      select: () => ({
        from: () => ({
          where: () => Promise.resolve(rows),
        }),
      }),
    },
  };
}

describe('resolveUserOrganizationId', () => {
  it('returns null when the user has no memberships', async () => {
    const drizzle = makeDrizzleMock([]);
    const result = await resolveUserOrganizationId(drizzle as never, 'user_1');
    expect(result).toBeNull();
  });

  it('returns the only organization when there is exactly one membership', async () => {
    const drizzle = makeDrizzleMock([
      { organizationId: 'org_1', role: 'member', createdAt: new Date('2026-01-01') },
    ]);
    const result = await resolveUserOrganizationId(drizzle as never, 'user_1');
    expect(result).toBe('org_1');
  });

  it('prefers owner over admin over member when multiple memberships exist', async () => {
    const drizzle = makeDrizzleMock([
      { organizationId: 'org_member', role: 'member', createdAt: new Date('2026-01-01') },
      { organizationId: 'org_owner', role: 'owner', createdAt: new Date('2026-01-02') },
      { organizationId: 'org_admin', role: 'admin', createdAt: new Date('2026-01-03') },
    ]);
    const result = await resolveUserOrganizationId(drizzle as never, 'user_1');
    expect(result).toBe('org_owner');
  });

  it('breaks ties between equal-role memberships using the oldest createdAt', async () => {
    const drizzle = makeDrizzleMock([
      { organizationId: 'org_newer', role: 'member', createdAt: new Date('2026-02-01') },
      { organizationId: 'org_older', role: 'member', createdAt: new Date('2026-01-01') },
    ]);
    const result = await resolveUserOrganizationId(drizzle as never, 'user_1');
    expect(result).toBe('org_older');
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm test -- src/identity/organization/resolve-user-organization.spec.ts`
Expected: FAIL with "Cannot find module './resolve-user-organization'"

- [ ] **Step 3: Write the implementation**

Create `src/identity/organization/resolve-user-organization.ts`:

```ts
import { eq } from 'drizzle-orm';
import type { DrizzleService } from '@/database/drizzle.service';
import { member } from '@/database/schema';

const ROLE_PRIORITY: Record<string, number> = { owner: 0, admin: 1, member: 2 };

interface MembershipRow {
  organizationId: string;
  role: string;
  createdAt: Date;
}

/**
 * Deterministically resolve a bare userId to one of their organization
 * memberships. Used by integration notification call sites that only have a
 * userId on hand (OAuth token tables carry no organizationId column).
 *
 * Preference order: higher-privilege role (owner > admin > member), then
 * oldest membership as a stable tiebreaker. This intentionally does not
 * consider billing/subscription status (unlike
 * `pickPreferredMembership` in session-enricher.service.ts) since this
 * helper only tags which org a notification belongs to, not which org's
 * feature set the user should see.
 */
export async function resolveUserOrganizationId(
  drizzle: DrizzleService,
  userId: string,
): Promise<string | null> {
  const rows: MembershipRow[] = await drizzle.db
    .select({
      organizationId: member.organizationId,
      role: member.role,
      createdAt: member.createdAt,
    })
    .from(member)
    .where(eq(member.userId, userId));

  if (rows.length === 0) {
    return null;
  }

  const [preferred] = [...rows].sort((a, b) => {
    const roleRank = (ROLE_PRIORITY[a.role] ?? 3) - (ROLE_PRIORITY[b.role] ?? 3);
    if (roleRank !== 0) return roleRank;
    return a.createdAt.getTime() - b.createdAt.getTime();
  });

  return preferred.organizationId;
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm test -- src/identity/organization/resolve-user-organization.spec.ts`
Expected: PASS (4/4)

- [ ] **Step 5: Commit**

```bash
git add src/identity/organization/resolve-user-organization.ts src/identity/organization/resolve-user-organization.spec.ts
git commit -m "feat(identity): add resolveUserOrganizationId helper for userId-only call sites"
```

---

### Task 4: Add IntegrationNotificationService

**Files:**
- Create: `src/integrations/shared/integration-notification.service.ts`
- Create: `src/integrations/shared/integration-notification.service.spec.ts`
- Create: `src/integrations/shared/integration-notification.module.ts`

**Interfaces:**
- Consumes: `DrizzleService`, `InboxService` (`src/product/inbox/inbox.service.ts`, exported by `InboxModule`), `resolveUserOrganizationId` (Task 3).
- Produces: `IntegrationNotificationService.notifyConnected(userId: string, integration: IntegrationName): void` and `.notifyDisconnected(userId: string, integration: IntegrationName): void`, where `type IntegrationName = 'google' | 'microsoft' | 'notion'`. Both methods return `void` synchronously (they fire-and-forget internally) — Tasks 5, 6, and 7 call these two methods directly from inside `GoogleOAuthService`/`MicrosoftOAuthService`/`NotionOauthService` without awaiting or wrapping them, since the fire-and-forget + catch-and-log happens inside this service.
- `IntegrationNotificationModule` exports `IntegrationNotificationService` and imports `DatabaseModule` + `InboxModule` — Tasks 5/6/7's respective modules (`GoogleOAuthModule`, `MicrosoftOAuthModule`, `NotionModule`) each import this module.

- [ ] **Step 1: Write the failing test**

Create `src/integrations/shared/integration-notification.service.spec.ts`:

```ts
import { IntegrationNotificationService } from './integration-notification.service';

jest.mock('@/identity/organization/resolve-user-organization', () => ({
  resolveUserOrganizationId: jest.fn(),
}));

import { resolveUserOrganizationId } from '@/identity/organization/resolve-user-organization';

describe('IntegrationNotificationService', () => {
  const drizzleMock = { db: {} };

  function flushMicrotasks(): Promise<void> {
    return new Promise((resolve) => setImmediate(resolve));
  }

  it('creates an INTEGRATION_CONNECTED notification when the organization resolves', async () => {
    (resolveUserOrganizationId as jest.Mock).mockResolvedValue('org_1');
    const inboxMock = { create: jest.fn().mockResolvedValue({ notification: {} }) };
    const service = new IntegrationNotificationService(drizzleMock as never, inboxMock as never);

    service.notifyConnected('user_1', 'google');
    await flushMicrotasks();

    expect(inboxMock.create).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 'user_1',
        organizationId: 'org_1',
        type: 'INTEGRATION_CONNECTED',
        category: 'INTEGRATIONS',
        title: 'Google Calendar connected',
        metadata: { integration: 'google' },
      }),
    );
  });

  it('creates an INTEGRATION_DISCONNECTED notification when the organization resolves', async () => {
    (resolveUserOrganizationId as jest.Mock).mockResolvedValue('org_1');
    const inboxMock = { create: jest.fn().mockResolvedValue({ notification: {} }) };
    const service = new IntegrationNotificationService(drizzleMock as never, inboxMock as never);

    service.notifyDisconnected('user_1', 'notion');
    await flushMicrotasks();

    expect(inboxMock.create).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 'user_1',
        organizationId: 'org_1',
        type: 'INTEGRATION_DISCONNECTED',
        category: 'INTEGRATIONS',
        title: 'Notion disconnected',
        metadata: { integration: 'notion' },
      }),
    );
  });

  it('does not call inbox.create when the organization cannot be resolved', async () => {
    (resolveUserOrganizationId as jest.Mock).mockResolvedValue(null);
    const inboxMock = { create: jest.fn() };
    const service = new IntegrationNotificationService(drizzleMock as never, inboxMock as never);

    service.notifyConnected('user_1', 'microsoft');
    await flushMicrotasks();

    expect(inboxMock.create).not.toHaveBeenCalled();
  });

  it('never throws when inbox.create rejects', async () => {
    (resolveUserOrganizationId as jest.Mock).mockResolvedValue('org_1');
    const inboxMock = { create: jest.fn().mockRejectedValue(new Error('db down')) };
    const service = new IntegrationNotificationService(drizzleMock as never, inboxMock as never);

    expect(() => service.notifyConnected('user_1', 'google')).not.toThrow();
    await flushMicrotasks();
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm test -- src/integrations/shared/integration-notification.service.spec.ts`
Expected: FAIL with "Cannot find module './integration-notification.service'"

- [ ] **Step 3: Write the implementation**

Create `src/integrations/shared/integration-notification.service.ts`:

```ts
import { Injectable, Logger } from '@nestjs/common';
import { DrizzleService } from '@/database/drizzle.service';
import { InboxService } from '@/product/inbox/inbox.service';
import { resolveUserOrganizationId } from '@/identity/organization/resolve-user-organization';

export type IntegrationName = 'google' | 'microsoft' | 'notion';

const INTEGRATION_LABELS: Record<IntegrationName, string> = {
  google: 'Google Calendar',
  microsoft: 'Outlook Calendar',
  notion: 'Notion',
};

type IntegrationEventType = 'INTEGRATION_CONNECTED' | 'INTEGRATION_DISCONNECTED';

@Injectable()
export class IntegrationNotificationService {
  private readonly logger = new Logger(IntegrationNotificationService.name);

  constructor(
    private readonly drizzle: DrizzleService,
    private readonly inbox: InboxService,
  ) {}

  notifyConnected(userId: string, integration: IntegrationName): void {
    const label = INTEGRATION_LABELS[integration];
    void this.send(
      userId,
      integration,
      'INTEGRATION_CONNECTED',
      `${label} connected`,
      `Your ${label} account is now connected to Collabute.`,
    );
  }

  notifyDisconnected(userId: string, integration: IntegrationName): void {
    const label = INTEGRATION_LABELS[integration];
    void this.send(
      userId,
      integration,
      'INTEGRATION_DISCONNECTED',
      `${label} disconnected`,
      `Your ${label} account was disconnected from Collabute. Reconnect it in Settings to keep using it.`,
    );
  }

  private async send(
    userId: string,
    integration: IntegrationName,
    type: IntegrationEventType,
    title: string,
    description: string,
  ): Promise<void> {
    try {
      const organizationId = await resolveUserOrganizationId(this.drizzle, userId);
      if (!organizationId) {
        this.logger.warn(
          `Skipped ${type} notification for user ${userId}: no organization membership found`,
        );
        return;
      }

      await this.inbox.create({
        userId,
        organizationId,
        type,
        category: 'INTEGRATIONS',
        title,
        description,
        sourceType: 'SYSTEM',
        metadata: { integration },
      });
    } catch (error) {
      this.logger.error(
        `Failed to send ${type} notification for user ${userId}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
}
```

Create `src/integrations/shared/integration-notification.module.ts`:

```ts
import { Module } from '@nestjs/common';
import { DatabaseModule } from '@/database/database.module';
import { InboxModule } from '@/product/inbox/inbox.module';
import { IntegrationNotificationService } from './integration-notification.service';

@Module({
  imports: [DatabaseModule, InboxModule],
  providers: [IntegrationNotificationService],
  exports: [IntegrationNotificationService],
})
export class IntegrationNotificationModule {}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm test -- src/integrations/shared/integration-notification.service.spec.ts`
Expected: PASS (4/4)

- [ ] **Step 5: Verify no circular module dependency**

Run: `pnpm build`

Expected: build succeeds. `IntegrationNotificationModule` imports `InboxModule`, which imports `EmailModule`, which imports `InngestModule` — none of those import anything under `src/integrations/`, so this should not create a cycle. If `pnpm build` fails with a NestJS circular-dependency error instead, report BLOCKED with the exact error — do not attempt a `forwardRef()` fix without checking with the plan owner first, since the fix location matters (see Task 8's constraint about not letting `InngestModule` import any `src/integrations/*` module directly).

- [ ] **Step 6: Commit**

```bash
git add src/integrations/shared/
git commit -m "feat(integrations): add shared IntegrationNotificationService"
```

---

### Task 5: Wire Google connect/disconnect notifications

**Files:**
- Modify: `src/integrations/google-oauth/google-oauth.service.ts:57-65` (constructor), `:221-263` (`saveTokens`), `:379-388` (`disconnect`)
- Modify: `src/integrations/google-oauth/google-oauth.module.ts`
- Modify: `src/integrations/google-oauth/google-oauth.service.spec.ts` (update existing direct-instantiation call sites)
- Test: `src/integrations/google-oauth/google-oauth.service.spec.ts`

**Interfaces:**
- Consumes: `IntegrationNotificationService` (Task 4), specifically `.notifyConnected(userId, 'google')` and `.notifyDisconnected(userId, 'google')`.

- [ ] **Step 1: Write the failing tests**

Add to `src/integrations/google-oauth/google-oauth.service.spec.ts` (find the exact existing `describe` block and add these as new `it(...)` cases — do not create a new file):

```ts
  it('fires a connected notification only when inserting a brand-new connection', async () => {
    const drizzleMock = {
      db: {
        select: jest.fn(() => ({
          from: jest.fn(() => ({
            where: jest.fn(() => ({ limit: jest.fn().mockResolvedValue([]) })),
          })),
        })),
        insert: jest.fn(() => ({ values: jest.fn().mockResolvedValue(undefined) })),
        update: jest.fn(() => ({ set: jest.fn(() => ({ where: jest.fn().mockResolvedValue(undefined) })) })),
      },
    };
    const notificationsMock = { notifyConnected: jest.fn(), notifyDisconnected: jest.fn() };
    const service = new GoogleOAuthService(drizzleMock as never, configMock as never, notificationsMock as never);

    await service.saveTokens('user_1', {
      access_token: 'at',
      refresh_token: 'rt',
      expires_in: 3600,
      token_type: 'Bearer',
      scope: 'scope',
    });

    expect(notificationsMock.notifyConnected).toHaveBeenCalledWith('user_1', 'google');
  });

  it('does not fire a connected notification when updating an existing connection', async () => {
    const drizzleMock = {
      db: {
        select: jest.fn(() => ({
          from: jest.fn(() => ({
            where: jest.fn(() => ({ limit: jest.fn().mockResolvedValue([{ id: 'row_1' }]) })),
          })),
        })),
        insert: jest.fn(() => ({ values: jest.fn().mockResolvedValue(undefined) })),
        update: jest.fn(() => ({ set: jest.fn(() => ({ where: jest.fn().mockResolvedValue(undefined) })) })),
      },
    };
    const notificationsMock = { notifyConnected: jest.fn(), notifyDisconnected: jest.fn() };
    const service = new GoogleOAuthService(drizzleMock as never, configMock as never, notificationsMock as never);

    await service.saveTokens('user_1', {
      access_token: 'at',
      refresh_token: 'rt',
      expires_in: 3600,
      token_type: 'Bearer',
      scope: 'scope',
    });

    expect(notificationsMock.notifyConnected).not.toHaveBeenCalled();
  });

  it('fires a disconnected notification on disconnect', async () => {
    const drizzleMock = {
      db: {
        delete: jest.fn(() => ({ where: jest.fn().mockResolvedValue(undefined) })),
      },
    };
    const notificationsMock = { notifyConnected: jest.fn(), notifyDisconnected: jest.fn() };
    const service = new GoogleOAuthService(drizzleMock as never, configMock as never, notificationsMock as never);
    jest.spyOn(service as never, 'cleanupMeetingServiceData').mockResolvedValue(undefined);

    await service.disconnect('user_1');

    expect(notificationsMock.notifyDisconnected).toHaveBeenCalledWith('user_1', 'google');
  });
```

Now find EVERY existing `new GoogleOAuthService(drizzleMock as never, configMock as never)` call already in this file (there are several, e.g. lines 16 and 35 shown earlier) and add a third argument, a fresh no-op mock, e.g. `{ notifyConnected: jest.fn(), notifyDisconnected: jest.fn() } as never`. Do this for every pre-existing call site — the constructor signature is about to change in Step 3, and every existing test that constructs this service directly will fail to type-check otherwise.

- [ ] **Step 2: Run tests to verify the new ones fail**

Run: `pnpm test -- src/integrations/google-oauth/google-oauth.service.spec.ts`
Expected: FAIL — the 3 new tests fail because `saveTokens`/`disconnect` don't call `notifyConnected`/`notifyDisconnected` yet (existing tests should still pass since the mock's extra 3rd constructor arg is simply unused until Step 3).

- [ ] **Step 3: Wire the service**

In `src/integrations/google-oauth/google-oauth.service.ts`, add the import:

```ts
import { IntegrationNotificationService } from '@/integrations/shared/integration-notification.service';
```

Change the constructor:

```ts
  constructor(
    private readonly drizzle: DrizzleService,
    private readonly config: ConfigService,
    private readonly integrationNotifications: IntegrationNotificationService,
  ) {
```

(keep the existing constructor body below it unchanged).

In `saveTokens`, change the `else` branch (the "Insert new tokens" branch) from:

```ts
    } else {
      // Insert new tokens
      if (!tokens.refresh_token) {
        throw new Error('Refresh token is required for new connections');
      }

      await db.insert(googleOAuthTokens).values({
        userId,
        accessToken: tokens.access_token,
        refreshToken: tokens.refresh_token,
        expiresAt,
        scopes: tokens.scope,
        email,
      });

      this.logger.log(`Saved new tokens for user ${userId}`);
    }
```

to:

```ts
    } else {
      // Insert new tokens
      if (!tokens.refresh_token) {
        throw new Error('Refresh token is required for new connections');
      }

      await db.insert(googleOAuthTokens).values({
        userId,
        accessToken: tokens.access_token,
        refreshToken: tokens.refresh_token,
        expiresAt,
        scopes: tokens.scope,
        email,
      });

      this.integrationNotifications.notifyConnected(userId, 'google');
      this.logger.log(`Saved new tokens for user ${userId}`);
    }
```

In `disconnect`, change:

```ts
  async disconnect(userId: string): Promise<void> {
    const db = this.drizzle.db;

    await db.delete(googleOAuthTokens).where(eq(googleOAuthTokens.userId, userId));

    // Calendar cleanup is non-critical and should not block disconnect UX.
    void this.cleanupMeetingServiceData(userId);

    this.logger.log(`Disconnected Google account for user ${userId}`);
  }
```

to:

```ts
  async disconnect(userId: string): Promise<void> {
    const db = this.drizzle.db;

    await db.delete(googleOAuthTokens).where(eq(googleOAuthTokens.userId, userId));

    // Calendar cleanup is non-critical and should not block disconnect UX.
    void this.cleanupMeetingServiceData(userId);

    this.integrationNotifications.notifyDisconnected(userId, 'google');
    this.logger.log(`Disconnected Google account for user ${userId}`);
  }
```

This single change covers both disconnect call sites automatically: the manual controller-initiated disconnect (`google-oauth.controller.ts:190`) and the reactive auto-disconnect inside `getAccessToken()` (`google-oauth.service.ts:311`, which calls `this.disconnect(userId)` on refresh failure) — both funnel through this one method.

In `src/integrations/google-oauth/google-oauth.module.ts`, add the import and module:

```ts
import { Module } from '@nestjs/common';
import { GoogleOAuthController } from './google-oauth.controller';
import { GoogleOAuthService } from './google-oauth.service';
import { ConfigModule } from '@/core/config/config.module';
import { DatabaseModule } from '@/database/database.module';
import { IntegrationNotificationModule } from '@/integrations/shared/integration-notification.module';

@Module({
  imports: [ConfigModule, DatabaseModule, IntegrationNotificationModule],
  controllers: [GoogleOAuthController],
  providers: [GoogleOAuthService],
  exports: [GoogleOAuthService],
})
export class GoogleOAuthModule {}
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `pnpm test -- src/integrations/google-oauth`
Expected: PASS (all tests in `google-oauth.service.spec.ts` and `google-oauth.controller.spec.ts`)

- [ ] **Step 5: Verify the app still builds**

Run: `pnpm build`
Expected: succeeds (confirms the new constructor param and module import are wired correctly end-to-end).

- [ ] **Step 6: Commit**

```bash
git add src/integrations/google-oauth/
git commit -m "feat(google-oauth): send connected/disconnected notifications"
```

---

### Task 6: Wire Microsoft connect/disconnect notifications

**Files:**
- Modify: `src/integrations/microsoft-oauth/microsoft-oauth.service.ts:56-65` (constructor), `:201-240` (`saveTokens`), `:339-346` (`disconnect`)
- Modify: `src/integrations/microsoft-oauth/microsoft-oauth.module.ts`
- Modify: `src/integrations/microsoft-oauth/microsoft-oauth.service.spec.ts` (update existing direct-instantiation call sites)
- Test: `src/integrations/microsoft-oauth/microsoft-oauth.service.spec.ts`

**Interfaces:**
- Consumes: `IntegrationNotificationService` (Task 4), same as Task 5 but with `'microsoft'` as the integration name.

This task is structurally identical to Task 5 — same insert-vs-update distinction in `saveTokens`, same single `disconnect()` method covering both the manual and reactive-refresh-failure paths. Read Task 5 in full before starting this one; only the specifics below differ.

- [ ] **Step 1: Write the failing tests**

Add to `src/integrations/microsoft-oauth/microsoft-oauth.service.spec.ts` (open this file first to see its exact existing mock shape and constructor call sites — it has 3 constructor args already: `drizzle`, `config`, `tokenEncryption`, so your new 4th arg goes after those):

```ts
  it('fires a connected notification only when inserting a brand-new connection', async () => {
    const drizzleMock = {
      db: {
        select: jest.fn(() => ({
          from: jest.fn(() => ({
            where: jest.fn(() => ({ limit: jest.fn().mockResolvedValue([]) })),
          })),
        })),
        insert: jest.fn(() => ({ values: jest.fn().mockResolvedValue(undefined) })),
      },
    };
    const notificationsMock = { notifyConnected: jest.fn(), notifyDisconnected: jest.fn() };
    const service = new MicrosoftOAuthService(
      drizzleMock as never,
      configMock as never,
      tokenEncryptionMock as never,
      notificationsMock as never,
    );

    await service.saveTokens('user_1', {
      access_token: 'at',
      refresh_token: 'rt',
      expires_in: 3600,
      token_type: 'Bearer',
      scope: 'offline_access User.Read Calendars.ReadWrite',
    });

    expect(notificationsMock.notifyConnected).toHaveBeenCalledWith('user_1', 'microsoft');
  });

  it('does not fire a connected notification when updating an existing connection', async () => {
    const drizzleMock = {
      db: {
        select: jest.fn(() => ({
          from: jest.fn(() => ({
            where: jest.fn(() => ({ limit: jest.fn().mockResolvedValue([{ id: 'row_1' }]) })),
          })),
        })),
        update: jest.fn(() => ({ set: jest.fn(() => ({ where: jest.fn().mockResolvedValue(undefined) })) })),
      },
    };
    const notificationsMock = { notifyConnected: jest.fn(), notifyDisconnected: jest.fn() };
    const service = new MicrosoftOAuthService(
      drizzleMock as never,
      configMock as never,
      tokenEncryptionMock as never,
      notificationsMock as never,
    );

    await service.saveTokens('user_1', {
      access_token: 'at',
      refresh_token: 'rt',
      expires_in: 3600,
      token_type: 'Bearer',
      scope: 'offline_access User.Read Calendars.ReadWrite',
    });

    expect(notificationsMock.notifyConnected).not.toHaveBeenCalled();
  });

  it('fires a disconnected notification on disconnect', async () => {
    const drizzleMock = {
      db: {
        delete: jest.fn(() => ({ where: jest.fn().mockResolvedValue(undefined) })),
      },
    };
    const notificationsMock = { notifyConnected: jest.fn(), notifyDisconnected: jest.fn() };
    const service = new MicrosoftOAuthService(
      drizzleMock as never,
      configMock as never,
      tokenEncryptionMock as never,
      notificationsMock as never,
    );
    jest.spyOn(service as never, 'cleanupMeetingServiceData').mockResolvedValue(undefined);

    await service.disconnect('user_1');

    expect(notificationsMock.notifyDisconnected).toHaveBeenCalledWith('user_1', 'microsoft');
  });
```

Adjust the mock variable names (`drizzleMock`, `configMock`, `tokenEncryptionMock`) to match whatever this spec file's existing top-level mocks are actually named — read the file first. Update every pre-existing `new MicrosoftOAuthService(...)` call site in this file to pass a 4th argument (a fresh `{ notifyConnected: jest.fn(), notifyDisconnected: jest.fn() }` mock), same as Task 5's Step 1 instruction for Google.

- [ ] **Step 2: Run tests to verify the new ones fail**

Run: `pnpm test -- src/integrations/microsoft-oauth/microsoft-oauth.service.spec.ts`
Expected: FAIL (3 new tests fail; existing ones still pass)

- [ ] **Step 3: Wire the service**

Add the import to `microsoft-oauth.service.ts`:

```ts
import { IntegrationNotificationService } from '@/integrations/shared/integration-notification.service';
```

Change the constructor:

```ts
  constructor(
    private readonly drizzle: DrizzleService,
    private readonly config: ConfigService,
    private readonly tokenEncryption: TokenEncryptionService,
    private readonly integrationNotifications: IntegrationNotificationService,
  ) {
```

In `saveTokens`, the insert branch currently reads:

```ts
    if (!tokens.refresh_token) {
      throw new Error('Refresh token is required for new Microsoft connections');
    }

    await db.insert(microsoftOAuthTokens).values({
      userId,
      accessToken: tokens.access_token,
      refreshToken: tokens.refresh_token,
      expiresAt,
      scopes: tokens.scope,
      email,
    });
  }
```

Change it to:

```ts
    if (!tokens.refresh_token) {
      throw new Error('Refresh token is required for new Microsoft connections');
    }

    await db.insert(microsoftOAuthTokens).values({
      userId,
      accessToken: tokens.access_token,
      refreshToken: tokens.refresh_token,
      expiresAt,
      scopes: tokens.scope,
      email,
    });

    this.integrationNotifications.notifyConnected(userId, 'microsoft');
  }
```

In `disconnect`, change:

```ts
  async disconnect(userId: string): Promise<void> {
    await this.drizzle.db
      .delete(microsoftOAuthTokens)
      .where(eq(microsoftOAuthTokens.userId, userId));

    void this.cleanupMeetingServiceData(userId);
    this.logger.log(`Disconnected Microsoft account for user ${userId}`);
  }
```

to:

```ts
  async disconnect(userId: string): Promise<void> {
    await this.drizzle.db
      .delete(microsoftOAuthTokens)
      .where(eq(microsoftOAuthTokens.userId, userId));

    void this.cleanupMeetingServiceData(userId);
    this.integrationNotifications.notifyDisconnected(userId, 'microsoft');
    this.logger.log(`Disconnected Microsoft account for user ${userId}`);
  }
```

In `src/integrations/microsoft-oauth/microsoft-oauth.module.ts`, add the import and wire it:

```ts
import { Module } from '@nestjs/common';
import { TokenEncryptionService } from '@/core/common/services/token-encryption.service';
import { ConfigModule } from '@/core/config/config.module';
import { DatabaseModule } from '@/database/database.module';
import { IntegrationNotificationModule } from '@/integrations/shared/integration-notification.module';
import { MicrosoftOAuthController } from './microsoft-oauth.controller';
import { MicrosoftOAuthService } from './microsoft-oauth.service';

@Module({
  imports: [ConfigModule, DatabaseModule, IntegrationNotificationModule],
  controllers: [MicrosoftOAuthController],
  providers: [TokenEncryptionService, MicrosoftOAuthService],
  exports: [MicrosoftOAuthService],
})
export class MicrosoftOAuthModule {}
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `pnpm test -- src/integrations/microsoft-oauth`
Expected: PASS

- [ ] **Step 5: Verify the app still builds**

Run: `pnpm build`
Expected: succeeds

- [ ] **Step 6: Commit**

```bash
git add src/integrations/microsoft-oauth/
git commit -m "feat(microsoft-oauth): send connected/disconnected notifications"
```

---

### Task 7: Wire Notion connect/disconnect notifications

**Files:**
- Modify: `src/integrations/notion/notion-oauth.service.ts:22-37` (constructor), `:198-215` (`saveConnection`), `:146-149` (`disconnect`)
- Modify: `src/integrations/notion/notion.module.ts`
- Modify: `src/integrations/notion/notion-oauth.service.spec.ts` (update existing direct-instantiation call sites)
- Test: `src/integrations/notion/notion-oauth.service.spec.ts`

**Interfaces:**
- Consumes: `IntegrationNotificationService` (Task 4), same as Tasks 5/6 but with `'notion'`.

**Key difference from Google/Microsoft:** Notion's `saveConnection` uses a single `INSERT ... ON CONFLICT DO UPDATE` upsert (no separate insert/update branches like Google/Microsoft) — an explicit existence check must be added first to distinguish "new connection" from "reconnect."

- [ ] **Step 1: Write the failing tests**

Add to `src/integrations/notion/notion-oauth.service.spec.ts` (read the file first for its exact existing mock/constructor shape — it takes `drizzle`, `config`, `tokenEncryption`):

```ts
  it('fires a connected notification only when there was no prior connection', async () => {
    const drizzleMock = {
      db: {
        select: jest.fn(() => ({
          from: jest.fn(() => ({
            where: jest.fn(() => ({ limit: jest.fn().mockResolvedValue([]) })),
          })),
        })),
        insert: jest.fn(() => ({
          values: jest.fn(() => ({ onConflictDoUpdate: jest.fn().mockResolvedValue(undefined) })),
        })),
      },
    };
    const tokenEncryptionMock = { encrypt: jest.fn((v: string) => `enc:${v}`), decrypt: jest.fn() };
    const notificationsMock = { notifyConnected: jest.fn(), notifyDisconnected: jest.fn() };
    const service = new NotionOauthService(
      drizzleMock as never,
      configMock as never,
      tokenEncryptionMock as never,
      notificationsMock as never,
    );

    await service.handleCallback.call(service, { code: undefined, state: undefined });
    // handleCallback requires a real state row round-trip; test saveConnection's
    // notification behavior directly instead via the private method access below.
  });
```

Replace the test above (it's incomplete as sketched, deliberately — `handleCallback` needs a full state-row mock that's a distraction from what this task tests) with this concrete version that exercises `saveConnection` directly:

```ts
  it('fires a connected notification only when there was no prior connection', async () => {
    const drizzleMock = {
      db: {
        select: jest.fn(() => ({
          from: jest.fn(() => ({
            where: jest.fn(() => ({ limit: jest.fn().mockResolvedValue([]) })),
          })),
        })),
        insert: jest.fn(() => ({
          values: jest.fn(() => ({ onConflictDoUpdate: jest.fn().mockResolvedValue(undefined) })),
        })),
      },
    };
    const tokenEncryptionMock = { encrypt: jest.fn((v: string) => `enc:${v}`), decrypt: jest.fn() };
    const notificationsMock = { notifyConnected: jest.fn(), notifyDisconnected: jest.fn() };
    const service = new NotionOauthService(
      drizzleMock as never,
      configMock as never,
      tokenEncryptionMock as never,
      notificationsMock as never,
    );

    await (service as unknown as { saveConnection: (userId: string, tokens: unknown) => Promise<void> })
      .saveConnection('user_1', { access_token: 'token', bot_id: 'bot_1' });

    expect(notificationsMock.notifyConnected).toHaveBeenCalledWith('user_1', 'notion');
  });

  it('does not fire a connected notification when a connection already existed', async () => {
    const drizzleMock = {
      db: {
        select: jest.fn(() => ({
          from: jest.fn(() => ({
            where: jest.fn(() => ({ limit: jest.fn().mockResolvedValue([{ userId: 'user_1' }]) })),
          })),
        })),
        insert: jest.fn(() => ({
          values: jest.fn(() => ({ onConflictDoUpdate: jest.fn().mockResolvedValue(undefined) })),
        })),
      },
    };
    const tokenEncryptionMock = { encrypt: jest.fn((v: string) => `enc:${v}`), decrypt: jest.fn() };
    const notificationsMock = { notifyConnected: jest.fn(), notifyDisconnected: jest.fn() };
    const service = new NotionOauthService(
      drizzleMock as never,
      configMock as never,
      tokenEncryptionMock as never,
      notificationsMock as never,
    );

    await (service as unknown as { saveConnection: (userId: string, tokens: unknown) => Promise<void> })
      .saveConnection('user_1', { access_token: 'token', bot_id: 'bot_1' });

    expect(notificationsMock.notifyConnected).not.toHaveBeenCalled();
  });

  it('fires a disconnected notification on disconnect', async () => {
    const drizzleMock = {
      db: { delete: jest.fn(() => ({ where: jest.fn().mockResolvedValue(undefined) })) },
    };
    const tokenEncryptionMock = { encrypt: jest.fn(), decrypt: jest.fn() };
    const notificationsMock = { notifyConnected: jest.fn(), notifyDisconnected: jest.fn() };
    const service = new NotionOauthService(
      drizzleMock as never,
      configMock as never,
      tokenEncryptionMock as never,
      notificationsMock as never,
    );

    await service.disconnect('user_1');

    expect(notificationsMock.notifyDisconnected).toHaveBeenCalledWith('user_1', 'notion');
  });
```

(Delete the first, incomplete sketch — only the three `it(...)` blocks above the "Replace the test above" note should remain in the final file; that first block was explanatory scaffolding for this plan document, not something to actually add to the spec file. Add only the 3 concrete tests.)

Update every pre-existing `new NotionOauthService(...)` call site in this file to pass a 4th argument mock, same as Tasks 5/6.

- [ ] **Step 2: Run tests to verify the new ones fail**

Run: `pnpm test -- src/integrations/notion/notion-oauth.service.spec.ts`
Expected: FAIL (3 new tests fail with "saveConnection is not a function" or similar until Step 3; existing tests still pass)

- [ ] **Step 3: Wire the service**

Add the import to `notion-oauth.service.ts`:

```ts
import { IntegrationNotificationService } from '@/integrations/shared/integration-notification.service';
```

Change the constructor:

```ts
  constructor(
    private readonly drizzle: DrizzleService,
    private readonly config: ConfigService,
    private readonly tokenEncryption: TokenEncryptionService,
    private readonly integrationNotifications: IntegrationNotificationService,
  ) {
```

Change `saveConnection` from:

```ts
  private async saveConnection(userId: string, tokens: NotionTokenResponse): Promise<void> {
    const encryptedToken = this.tokenEncryption.encrypt(tokens.access_token);
    const values = {
      accessToken: encryptedToken,
      botId: tokens.bot_id ?? null,
      workspaceId: tokens.workspace_id ?? null,
      workspaceName: tokens.workspace_name ?? null,
      workspaceIcon: tokens.workspace_icon ?? null,
    };

    await this.drizzle.db
      .insert(notionConnections)
      .values({ userId, ...values })
      .onConflictDoUpdate({
        target: notionConnections.userId,
        set: values,
      });
  }
```

to:

```ts
  private async saveConnection(userId: string, tokens: NotionTokenResponse): Promise<void> {
    const [existing] = await this.drizzle.db
      .select({ userId: notionConnections.userId })
      .from(notionConnections)
      .where(eq(notionConnections.userId, userId))
      .limit(1);

    const encryptedToken = this.tokenEncryption.encrypt(tokens.access_token);
    const values = {
      accessToken: encryptedToken,
      botId: tokens.bot_id ?? null,
      workspaceId: tokens.workspace_id ?? null,
      workspaceName: tokens.workspace_name ?? null,
      workspaceIcon: tokens.workspace_icon ?? null,
    };

    await this.drizzle.db
      .insert(notionConnections)
      .values({ userId, ...values })
      .onConflictDoUpdate({
        target: notionConnections.userId,
        set: values,
      });

    if (!existing) {
      this.integrationNotifications.notifyConnected(userId, 'notion');
    }
  }
```

Note `and`/`gt`/`isNull` are already imported from `drizzle-orm` in this file for the OAuth state queries — you need `eq` too, which is already imported (used elsewhere in this file, e.g. `getStatus`). No new import needed for `eq`.

Change `disconnect` from:

```ts
  /** Notion has no token revocation endpoint; deleting the row is disconnect. */
  async disconnect(userId: string): Promise<void> {
    await this.drizzle.db.delete(notionConnections).where(eq(notionConnections.userId, userId));
    this.logger.log(`Disconnected Notion for user ${userId}`);
  }
```

to:

```ts
  /** Notion has no token revocation endpoint; deleting the row is disconnect. */
  async disconnect(userId: string): Promise<void> {
    await this.drizzle.db.delete(notionConnections).where(eq(notionConnections.userId, userId));
    this.integrationNotifications.notifyDisconnected(userId, 'notion');
    this.logger.log(`Disconnected Notion for user ${userId}`);
  }
```

This covers both the manual disconnect controller call AND `handleRevokedToken()` (which just calls `this.disconnect(userId)` — no separate wiring needed there).

In `src/integrations/notion/notion.module.ts`, add the import and wire it:

```ts
import { Module } from '@nestjs/common';
import { TokenEncryptionService } from '@/core/common/services/token-encryption.service';
import { IntegrationNotificationModule } from '@/integrations/shared/integration-notification.module';
import { InternalNotionController } from './internal-notion.controller';
import { NotionApiService } from './notion-api.service';
import { NotionMarkdownService } from './notion-markdown.service';
import { NotionOauthService } from './notion-oauth.service';
import { NotionController } from './notion.controller';

@Module({
  imports: [IntegrationNotificationModule],
  controllers: [NotionController, InternalNotionController],
  providers: [TokenEncryptionService, NotionOauthService, NotionApiService, NotionMarkdownService],
  exports: [NotionOauthService, NotionApiService],
})
export class NotionModule {}
```

Note this module didn't previously import `DatabaseModule`/`ConfigModule` directly (it likely receives `DrizzleService`/`ConfigService` from a globally-registered module elsewhere in the app — do not add those imports speculatively; only add `IntegrationNotificationModule`, which is the only new dependency this task introduces). If `pnpm build` in Step 5 reports an unresolved dependency for `DrizzleService` or `ConfigService` inside this module, that's a pre-existing condition unrelated to this task — report it as a BLOCKED finding rather than guessing at unrelated module imports.

- [ ] **Step 4: Run tests to verify they pass**

Run: `pnpm test -- src/integrations/notion`
Expected: PASS

- [ ] **Step 5: Verify the app still builds**

Run: `pnpm build`
Expected: succeeds

- [ ] **Step 6: Commit**

```bash
git add src/integrations/notion/
git commit -m "feat(notion): send connected/disconnected notifications"
```

---

### Task 8: Proactive Google/Microsoft OAuth health-check cron

**Files:**
- Modify: `src/integrations/google-oauth/google-oauth.service.ts` (add `listConnectedUserIds`)
- Modify: `src/integrations/microsoft-oauth/microsoft-oauth.service.ts` (add `listConnectedUserIds`)
- Modify: `src/jobs/cron-runner.job.ts`
- Modify: `railway.cron.json`
- Test: `src/integrations/google-oauth/google-oauth.service.spec.ts`, `src/integrations/microsoft-oauth/microsoft-oauth.service.spec.ts`, new `src/jobs/cron-runner.job.spec.ts` if one doesn't already exist (check first — if `cron-runner.job.ts` has no existing spec file, this task does not need to create a full one; instead verify the new time-gate helper via a small standalone test file described in Step 2, since the rest of `main()` is a thin orchestration function this repo has evidently chosen not to unit test)

**Interfaces:**
- Consumes: `GoogleOAuthService.getAccessToken(userId)` (already exists — refresh failure already triggers `disconnect()` → `IntegrationNotificationService.notifyDisconnected()` from Task 5/6, so this cron needs no notification-sending logic of its own), same for Microsoft.
- Produces: `GoogleOAuthService.listConnectedUserIds(): Promise<string[]>`, `MicrosoftOAuthService.listConnectedUserIds(): Promise<string[]>`.

**Why this is a `cron-runner.job.ts` task, not a new Inngest scheduled function:** `InngestController` (`src/jobs/inngest/inngest.controller.ts`) is the single place all Inngest functions are registered, and it already depends on `EmailSenderWorker` from `InngestModule`, which `EmailModule` (which `InboxModule`, which `IntegrationNotificationModule` now imports — Task 4) itself imports (`src/core/email/email.module.ts:2`, `imports: [InngestModule]`). If `InngestModule` were made to import `GoogleOAuthModule`/`MicrosoftOAuthModule` (to inject those services into a new scheduled function), it would close a circular module dependency: `InngestModule → GoogleOAuthModule → IntegrationNotificationModule → InboxModule → EmailModule → InngestModule`. `cron-runner.job.ts` sidesteps this entirely — it boots the *entire* `AppModule` via `NestFactory.createApplicationContext()` and resolves services with `app.get(...)`, which is how NestJS already handles the whole app's real dependency graph without this local single-controller constraint. It also already runs on a real, existing Railway cron schedule (`railway.cron.json`, currently every 15 minutes) with an established "which of several tasks actually run this invocation" env-var switch (`COLLABUTE_CRON_TASKS`) and an established time-window gating idiom (`parseWindowMinute`, used by `daily-briefings`) — this task reuses that exact idiom instead of inventing a new "every 6 hours" cron trigger, since the underlying process already ticks every 15 minutes regardless.

- [ ] **Step 1: Add listConnectedUserIds to both OAuth services**

Add the failing test first. Append to `src/integrations/google-oauth/google-oauth.service.spec.ts`:

```ts
  it('lists all connected user ids', async () => {
    const drizzleMock = {
      db: {
        select: jest.fn(() => ({
          from: jest.fn().mockResolvedValue([{ userId: 'user_1' }, { userId: 'user_2' }]),
        })),
      },
    };
    const notificationsMock = { notifyConnected: jest.fn(), notifyDisconnected: jest.fn() };
    const service = new GoogleOAuthService(drizzleMock as never, configMock as never, notificationsMock as never);

    const result = await service.listConnectedUserIds();

    expect(result).toEqual(['user_1', 'user_2']);
  });
```

Append the equivalent to `src/integrations/microsoft-oauth/microsoft-oauth.service.spec.ts` (with the appropriate 4-arg constructor for this file, per Task 6):

```ts
  it('lists all connected user ids', async () => {
    const drizzleMock = {
      db: {
        select: jest.fn(() => ({
          from: jest.fn().mockResolvedValue([{ userId: 'user_1' }, { userId: 'user_2' }]),
        })),
      },
    };
    const notificationsMock = { notifyConnected: jest.fn(), notifyDisconnected: jest.fn() };
    const service = new MicrosoftOAuthService(
      drizzleMock as never,
      configMock as never,
      tokenEncryptionMock as never,
      notificationsMock as never,
    );

    const result = await service.listConnectedUserIds();

    expect(result).toEqual(['user_1', 'user_2']);
  });
```

Run: `pnpm test -- src/integrations/google-oauth/google-oauth.service.spec.ts src/integrations/microsoft-oauth/microsoft-oauth.service.spec.ts`
Expected: FAIL (both new tests — `listConnectedUserIds is not a function`)

Add to `GoogleOAuthService` (near `getTokenRecord`, in `google-oauth.service.ts`):

```ts
  /** All userIds with a stored Google connection, for the proactive health-check cron. */
  async listConnectedUserIds(): Promise<string[]> {
    const rows = await this.drizzle.db
      .select({ userId: googleOAuthTokens.userId })
      .from(googleOAuthTokens);

    return rows.map((row) => row.userId);
  }
```

Add to `MicrosoftOAuthService` (near `getTokenRecord`, in `microsoft-oauth.service.ts`):

```ts
  /** All userIds with a stored Microsoft connection, for the proactive health-check cron. */
  async listConnectedUserIds(): Promise<string[]> {
    const rows = await this.drizzle.db
      .select({ userId: microsoftOAuthTokens.userId })
      .from(microsoftOAuthTokens);

    return rows.map((row) => row.userId);
  }
```

Run: `pnpm test -- src/integrations/google-oauth/google-oauth.service.spec.ts src/integrations/microsoft-oauth/microsoft-oauth.service.spec.ts`
Expected: PASS

- [ ] **Step 2: Add and test the time-gate helper**

Create `src/jobs/oauth-health-check-window.ts`:

```ts
/**
 * Gates the oauth-health-check cron task so it only actually runs once
 * every `intervalHours`, even though the surrounding cron container invokes
 * every 15 minutes (see railway.cron.json). Mirrors the existing
 * windowStartMinute/windowEndMinute idiom used by daily-briefings in
 * cron-runner.job.ts, but as a simple hour-modulus check since this task
 * has no specific time-of-day requirement (unlike daily-briefings, which
 * must land in a user's morning).
 */
export function shouldRunOAuthHealthCheck(now: Date, intervalHours: number): boolean {
  if (intervalHours <= 0) return false;
  return now.getUTCHours() % intervalHours === 0 && now.getUTCMinutes() < 15;
}
```

Create `src/jobs/oauth-health-check-window.spec.ts`:

```ts
import { shouldRunOAuthHealthCheck } from './oauth-health-check-window';

describe('shouldRunOAuthHealthCheck', () => {
  it('returns true at the top of an interval-aligned hour, within the first 15 minutes', () => {
    expect(shouldRunOAuthHealthCheck(new Date('2026-07-06T06:05:00Z'), 6)).toBe(true);
    expect(shouldRunOAuthHealthCheck(new Date('2026-07-06T00:00:00Z'), 6)).toBe(true);
    expect(shouldRunOAuthHealthCheck(new Date('2026-07-06T12:14:59Z'), 6)).toBe(true);
  });

  it('returns false outside the first 15 minutes of an interval-aligned hour', () => {
    expect(shouldRunOAuthHealthCheck(new Date('2026-07-06T06:15:00Z'), 6)).toBe(false);
    expect(shouldRunOAuthHealthCheck(new Date('2026-07-06T06:45:00Z'), 6)).toBe(false);
  });

  it('returns false on a non-interval-aligned hour', () => {
    expect(shouldRunOAuthHealthCheck(new Date('2026-07-06T07:05:00Z'), 6)).toBe(false);
    expect(shouldRunOAuthHealthCheck(new Date('2026-07-06T01:00:00Z'), 6)).toBe(false);
  });

  it('returns false for a non-positive interval', () => {
    expect(shouldRunOAuthHealthCheck(new Date('2026-07-06T00:05:00Z'), 0)).toBe(false);
  });
});
```

Run: `pnpm test -- src/jobs/oauth-health-check-window.spec.ts`
Expected: PASS (4/4) — this is a pure function, no mocking needed, so it should pass immediately once written; there's no separate "fails first" step here since the test and implementation are trivial enough to write together, but still run it once to confirm.

- [ ] **Step 3: Wire the new task into cron-runner.job.ts**

In `src/jobs/cron-runner.job.ts`, add imports:

```ts
import { GoogleOAuthService } from '@/integrations/google-oauth/google-oauth.service';
import { MicrosoftOAuthService } from '@/integrations/microsoft-oauth/microsoft-oauth.service';
import { shouldRunOAuthHealthCheck } from './oauth-health-check-window';
```

Change:

```ts
type CronTaskName = 'proactive-decks' | 'daily-briefings';
type SupportedCronTaskName = CronTaskName | 'morning-briefings';

const DEFAULT_TASKS: CronTaskName[] = ['proactive-decks', 'daily-briefings'];
const SUPPORTED_TASKS = new Set<SupportedCronTaskName>([
  'proactive-decks',
  'daily-briefings',
  'morning-briefings',
]);
```

to:

```ts
type CronTaskName = 'proactive-decks' | 'daily-briefings' | 'oauth-health-check';
type SupportedCronTaskName = CronTaskName | 'morning-briefings';

const DEFAULT_TASKS: CronTaskName[] = ['proactive-decks', 'daily-briefings'];
const SUPPORTED_TASKS = new Set<SupportedCronTaskName>([
  'proactive-decks',
  'daily-briefings',
  'morning-briefings',
  'oauth-health-check',
]);

const OAUTH_HEALTH_CHECK_INTERVAL_HOURS = 6;
```

Note `oauth-health-check` is deliberately NOT added to `DEFAULT_TASKS` — it must be explicitly opted into via `COLLABUTE_CRON_TASKS` (Step 4 does this for the Railway config), matching how `daily-briefings`/`proactive-decks` are already explicitly listed rather than relying on defaults in production.

In `main()`, after the existing `if (tasks.includes('daily-briefings')) { ... }` block, add:

```ts
    if (tasks.includes('oauth-health-check')) {
      const now = new Date();
      if (shouldRunOAuthHealthCheck(now, OAUTH_HEALTH_CHECK_INTERVAL_HOURS)) {
        const googleOAuth = app.get(GoogleOAuthService);
        const microsoftOAuth = app.get(MicrosoftOAuthService);

        const googleUserIds = await googleOAuth.listConnectedUserIds();
        for (const userId of googleUserIds) {
          await googleOAuth.getAccessToken(userId).catch((error) => {
            logger.warn(`Google OAuth health check failed for user ${userId}: ${String(error)}`);
          });
        }

        const microsoftUserIds = await microsoftOAuth.listConnectedUserIds();
        for (const userId of microsoftUserIds) {
          await microsoftOAuth.getAccessToken(userId).catch((error) => {
            logger.warn(`Microsoft OAuth health check failed for user ${userId}: ${String(error)}`);
          });
        }

        logger.log(
          `OAuth health check complete: checked ${googleUserIds.length} Google, ${microsoftUserIds.length} Microsoft connections`,
        );
      } else {
        logger.log('Skipping oauth-health-check: outside this run\'s time window');
      }
    }
```

`getAccessToken()` already refreshes if needed and, on refresh failure, calls `this.disconnect(userId)` internally (Task 5/6 already wired that to send the `INTEGRATION_DISCONNECTED` email) — this loop's only job is to force that check to happen proactively for every connected user rather than waiting for the user to trigger it via a real feature call. The `.catch()` here is a defense-in-depth backstop in case `getAccessToken()` ever throws synchronously for an unrelated reason (it currently doesn't — its own internal try/catch already swallows refresh errors — but a cron sweeping potentially many users must never let one bad row abort the rest of the loop).

- [ ] **Step 4: Update railway.cron.json**

Change:

```json
    "environments": {
    "production": {
      "variables": {
        "COLLABUTE_CRON_TASKS": "proactive-decks,daily-briefings"
      }
    },
    "development": {
      "variables": {
        "COLLABUTE_CRON_TASKS": "proactive-decks,daily-briefings"
      }
    }
  }
```

to:

```json
    "environments": {
    "production": {
      "variables": {
        "COLLABUTE_CRON_TASKS": "proactive-decks,daily-briefings,oauth-health-check"
      }
    },
    "development": {
      "variables": {
        "COLLABUTE_CRON_TASKS": "proactive-decks,daily-briefings,oauth-health-check"
      }
    }
  }
```

- [ ] **Step 5: Verify build**

Run: `pnpm build`
Expected: succeeds. This does not create a circular dependency since `cron-runner.job.ts` is a standalone entrypoint script, not a NestJS module — it imports `AppModule` as a whole and resolves services from the fully-built container, the same mechanism it already uses for `MorningBriefingService`/`ProactiveDeckService`.

- [ ] **Step 6: Run the full test suite**

Run: `pnpm test`
Expected: same pre-existing baseline failure count as before this phase started (5 failing suites, unrelated to this work — confirmed in Phase 4's final review) plus all new tests from this plan passing. If the failure count is higher than baseline, investigate before proceeding — do not assume new failures are pre-existing without checking.

- [ ] **Step 7: Commit**

```bash
git add src/integrations/google-oauth/google-oauth.service.ts src/integrations/microsoft-oauth/microsoft-oauth.service.ts src/integrations/google-oauth/google-oauth.service.spec.ts src/integrations/microsoft-oauth/microsoft-oauth.service.spec.ts src/jobs/cron-runner.job.ts src/jobs/oauth-health-check-window.ts src/jobs/oauth-health-check-window.spec.ts railway.cron.json
git commit -m "feat(jobs): add proactive Google/Microsoft OAuth health-check cron task"
```

---

## Post-Plan Note (not a task — informational)

The original project-wide design spec also mentioned a small desktop-side copy update (adding `INTEGRATIONS` to the desktop's mirrored `NOTIFICATION_CATEGORIES` array and a label in the settings UI). That is a single-line, single-file change in a different repo (`collabute-desktop`) with no test cycle of its own worth a dedicated subagent task — it should be applied directly once this plan's Task 1 has merged (so the category name is confirmed final), at `collabute-desktop/src/shared/types/index.ts` (mirror the `NOTIFICATION_CATEGORIES` array) and `collabute-desktop/src/renderer/features/settings/lib/notification-preferences.ts` (add a label/description entry for `INTEGRATIONS`, following the existing entries' exact shape).
