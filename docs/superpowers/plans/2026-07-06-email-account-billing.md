# Email Notifications — Account/Team + Billing Phase Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Wire always-on (non-preference-gated) emails for role changed, removed from org, and billing events (checkout/subscription lifecycle, plus two new payment-failed/trial-ending cases) — entirely within `collabute-gateway`.

**Architecture:** All events in this phase are gateway-native (no cross-service producer wiring, unlike Meetings/Tasks phases). Unlike prior phases' events, these don't have a `UserNotificationType`/in-app-notification counterpart and must NOT create `userNotifications` rows or go through preference-gating — they're unconditional transactional email. Investigation found the Foundation-phase pipeline has no entry point for this: `EmailService` only exposes `sendForNotification`/`sendDigestEmail`, both gated by the `UserNotificationType`-keyed `EMAIL_TEMPLATES` registry. Task 1 adds a third path (`kind: 'transactional'` on the existing `EmailSendEventData`/Inngest event, a new `TRANSACTIONAL_TEMPLATES` registry keyed by a new `TransactionalEmailKind` type — NOT a database enum, no migration needed, since these never touch `userNotifications`).

**Discovery (key facts from scoping):**
- **Org invite is explicitly OUT OF SCOPE for this phase.** WorkOS's `sendInvitation()` cannot suppress its own email (confirmed against the installed SDK's types), and the invitee has no Collabute `userId` yet at invite time — the entire transactional pipeline designed here is `userId`-centric (recipient resolution AND the preference-center link both require a real user row), so invite emails don't fit this design without a deeper rework. Per explicit user decision, this phase leaves the invite flow untouched (WorkOS-only, as today) and covers only role-changed/removed + billing.
- Role changed / removed from org / all 4 existing billing events currently produce **zero** notification of any kind (not even in-app) — all net-new.
- No "find the org owner" helper exists anywhere in the codebase — Task 3 adds one (join `member`/`user` filtered on `role = 'owner'`).

## Global Constraints

- Test files MUST be named `*.spec.ts`.
- Transactional emails must NEVER create a `userNotifications` row and must NEVER be gated by `NotificationPreferencesService`/`NOTIFICATION_CATEGORIES` — they are unconditional. Do not route them through `InboxService.create()`.
- `buildPreferenceUrl(userId)` works unconditionally for any `userId` regardless of category — always generate and include a real preference-center link in every transactional email's footer (via the existing `BaseLayout`), even though the linked page won't show a toggle for these always-on categories (there's nothing to toggle; the link is still a normal, expected email footer element). Every recipient in THIS phase (role-changed/removed targets, billing owners) is a real, existing Collabute user with a real `userId` — the "no userId yet" problem that ruled out org-invite does not apply to anything in scope here.
- Every `sendTransactional(...)` call site needs a `dedupeKey` that's meaningfully unique to THAT occurrence, not just to the entity: use the Stripe `event.id`-adjacent stable identifier (`subscription.id`/`invoice.id`, since these handlers receive the entity object directly, not the raw webhook envelope) for Stripe-driven emails, suffixed with an event-kind literal so the same entity can still get multiple distinct lifecycle emails; use a minute-bucketed timestamp (`Math.floor(Date.now() / 60_000)`) for role-changed/removed (protects against accidental rapid double-fire without permanently suppressing a later legitimate re-occurrence of the same role transition).
- All commands run from `/Users/behroozshahabedin/Documents/builds/collabute-gateway` unless stated otherwise.

---

### Task 1: Transactional email infrastructure

**Files:**
- Modify: `collabute-gateway/src/core/email/email-sender.worker.ts`
- Modify: `collabute-gateway/src/core/email/email-sender.worker.spec.ts`
- Modify: `collabute-gateway/src/core/email/email.service.ts`
- Modify: `collabute-gateway/src/core/email/email.service.spec.ts`
- Create: `collabute-gateway/src/core/email/transactional-templates.registry.ts`
- Create: `collabute-gateway/src/core/email/transactional-templates.registry.spec.ts`

**Interfaces:**
- Produces: `TransactionalEmailKind = 'ROLE_CHANGED' | 'MEMBER_REMOVED' | 'SUBSCRIPTION_CHANGED' | 'PAYMENT_FAILED' | 'TRIAL_ENDING'`; `TRANSACTIONAL_TEMPLATES: Partial<Record<TransactionalEmailKind, (data: EmailSendEventData, preferenceUrl: string) => { subject: string; react: ReactElement }>>` (starts empty — later tasks each add one entry); `EmailService.sendTransactional(input: { userId: string; organizationId?: string; transactionalKind: TransactionalEmailKind; dedupeKey: string; title: string; description?: string; actionUrl?: string; metadata?: Record<string, unknown> }): Promise<void>` — consumed by Tasks 2-3.

- [ ] **Step 1: Write the failing tests**

Add to `email-sender.worker.spec.ts` (a new describe block):
```ts
describe('EmailSenderWorker — transactional emails', () => {
  it('renders a transactional template and sends via Resend', async () => {
    await worker.renderAndSend(
      {
        kind: 'transactional',
        dedupeKey: 'transactional:role-changed:member_1:12345',
        userId: 'user_1',
        organizationId: 'org_1',
        transactionalKind: 'ROLE_CHANGED',
        title: 'Your role was changed to admin',
        description: 'Your role in this organization has been updated to admin.',
      },
      'log_1',
    );

    expect(sendMock).toHaveBeenCalledWith(
      expect.objectContaining({ subject: expect.stringContaining('admin') }),
    );
  });

  it('throws when no transactional template is registered for the given kind (a real bug, not a silent skip)', async () => {
    await expect(
      worker.renderAndSend(
        {
          kind: 'transactional',
          dedupeKey: 'transactional:unregistered:1',
          userId: 'user_1',
          transactionalKind: 'PAYMENT_FAILED', // deliberately not yet registered at this point in the plan
          title: 'Test',
        },
        'log_1',
      ),
    ).rejects.toThrow('No transactional email template registered for PAYMENT_FAILED');
  });
});
```
Note: this second test's exact wording will need adjusting once later tasks register `PAYMENT_FAILED` — at THIS point in the plan (Task 1, before Tasks 2-3 run), `TRANSACTIONAL_TEMPLATES` is empty, so any kind works as the "unregistered" example; pick one that stays clearly illustrative. `TRANSACTIONAL_TEMPLATES` must be typed `Partial<Record<TransactionalEmailKind, ...>>` (matching `EMAIL_TEMPLATES`'s own sparse-registry pattern), not a full `Record`, precisely so later tasks can register entries incrementally without TypeScript demanding all 5 up front.

Add to `email.service.spec.ts`:
```ts
describe('EmailService.sendTransactional', () => {
  it('emits a notification/email.send event with kind transactional', async () => {
    await service.sendTransactional({
      userId: 'user_1',
      organizationId: 'org_1',
      transactionalKind: 'ROLE_CHANGED',
      dedupeKey: 'transactional:role-changed:member_1:12345',
      title: 'Your role was changed to admin',
      description: 'Your role in this organization has been updated to admin.',
    });

    expect(sendMock).toHaveBeenCalledWith({
      name: 'notification/email.send',
      data: expect.objectContaining({
        kind: 'transactional',
        transactionalKind: 'ROLE_CHANGED',
        dedupeKey: 'transactional:role-changed:member_1:12345',
        userId: 'user_1',
        title: 'Your role was changed to admin',
      }),
    });
  });
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `pnpm test -- src/core/email/email-sender.worker.spec.ts src/core/email/email.service.spec.ts`
Expected: FAIL.

- [ ] **Step 3: Create the (initially empty) transactional templates registry**

`src/core/email/transactional-templates.registry.ts`:
```ts
import type { ReactElement } from 'react';
import type { EmailSendEventData } from './email-sender.worker';

export type TransactionalEmailKind =
  | 'ROLE_CHANGED'
  | 'MEMBER_REMOVED'
  | 'SUBSCRIPTION_CHANGED'
  | 'PAYMENT_FAILED'
  | 'TRIAL_ENDING';

export type TransactionalTemplate = (
  data: EmailSendEventData,
  preferenceUrl: string,
) => { subject: string; react: ReactElement };

export const TRANSACTIONAL_TEMPLATES: Partial<Record<TransactionalEmailKind, TransactionalTemplate>> = {
  // Populated incrementally: Task 2 adds ROLE_CHANGED and MEMBER_REMOVED,
  // Task 3 adds SUBSCRIPTION_CHANGED, PAYMENT_FAILED, and TRIAL_ENDING.
};
```

- [ ] **Step 4: Add `transactionalKind` to `EmailSendEventData` and widen `kind`**

In `email-sender.worker.ts`, change:
```ts
export interface EmailSendEventData {
  kind: 'notification' | 'digest';
```
to:
```ts
export interface EmailSendEventData {
  kind: 'notification' | 'digest' | 'transactional';
  transactionalKind?: TransactionalEmailKind;
```
Add the import: `import type { TransactionalEmailKind } from './transactional-templates.registry';` and `import { TRANSACTIONAL_TEMPLATES } from './transactional-templates.registry';`.

- [ ] **Step 5: Add the `transactional` branch to `buildEmail()`**

Change the private `buildEmail()` method from:
```ts
  private buildEmail(
    data: EmailSendEventData,
    preferenceUrl: string,
  ): { subject: string; react: ReactElement } {
    if (data.kind === 'digest') {
      return {
        subject: data.title,
        react: DigestEmail({ heading: data.title, items: data.items ?? [], preferenceUrl }),
      };
    }

    const template = data.notificationType ? EMAIL_TEMPLATES[data.notificationType] : undefined;
    if (!template) {
      throw new Error(`No email template registered for ${data.notificationType}`);
    }
    ...
```
to (inserting the new branch between the `digest` check and the `notificationType`/`EMAIL_TEMPLATES` fallthrough):
```ts
  private buildEmail(
    data: EmailSendEventData,
    preferenceUrl: string,
  ): { subject: string; react: ReactElement } {
    if (data.kind === 'digest') {
      return {
        subject: data.title,
        react: DigestEmail({ heading: data.title, items: data.items ?? [], preferenceUrl }),
      };
    }

    if (data.kind === 'transactional') {
      const transactionalTemplate = data.transactionalKind
        ? TRANSACTIONAL_TEMPLATES[data.transactionalKind]
        : undefined;
      if (!transactionalTemplate) {
        throw new Error(`No transactional email template registered for ${data.transactionalKind}`);
      }
      return transactionalTemplate(data, preferenceUrl);
    }

    const template = data.notificationType ? EMAIL_TEMPLATES[data.notificationType] : undefined;
    if (!template) {
      throw new Error(`No email template registered for ${data.notificationType}`);
    }
    ...
```
(Leave the rest of the method — the `notification`-kind fallthrough — unchanged.)

- [ ] **Step 6: Add `EmailService.sendTransactional()`**

In `email.service.ts`, add the import `import type { TransactionalEmailKind } from './transactional-templates.registry';` and add this method to the class:
```ts
  async sendTransactional(input: {
    userId: string;
    organizationId?: string;
    transactionalKind: TransactionalEmailKind;
    dedupeKey: string;
    title: string;
    description?: string;
    actionUrl?: string;
    metadata?: Record<string, unknown>;
  }): Promise<void> {
    await this.inngestService.send({
      name: EMAIL_SEND_EVENT,
      data: {
        kind: 'transactional',
        dedupeKey: input.dedupeKey,
        userId: input.userId,
        organizationId: input.organizationId,
        transactionalKind: input.transactionalKind,
        title: input.title,
        description: input.description,
        actionUrl: input.actionUrl,
        metadata: input.metadata,
      },
    });
  }
```
Unlike `sendForNotification`, this method does NOT check any registry before emitting — always-on events must always attempt to send; a missing template is a real bug that should throw loudly inside `EmailSenderWorker` (Step 5), not silently no-op at the dispatcher.

- [ ] **Step 7: Run tests to verify they pass**

Run: `pnpm test -- src/core/email/email-sender.worker.spec.ts src/core/email/email.service.spec.ts src/core/email/transactional-templates.registry.spec.ts`
Expected: PASS.

- [ ] **Step 8: Run the full test suite**

Run: `pnpm test`
Expected: same 5 pre-existing baseline failures as every prior phase (mcp-registry, config.service NODE_ENV drift, websocket-proxy, session-enricher, google-oauth), nothing new.

- [ ] **Step 9: Commit**

```bash
git add src/core/email/email-sender.worker.ts src/core/email/email-sender.worker.spec.ts src/core/email/email.service.ts src/core/email/email.service.spec.ts src/core/email/transactional-templates.registry.ts src/core/email/transactional-templates.registry.spec.ts
git commit -m "feat(email): add transactional (always-on) email dispatch path, separate from the preference-gated notification pipeline"
```

---

### Task 2: Role changed / removed from org emails

**Files:**
- Create: `collabute-gateway/src/core/email/templates/role-changed.tsx`
- Create: `collabute-gateway/src/core/email/templates/member-removed.tsx`
- Modify: `collabute-gateway/src/core/email/transactional-templates.registry.ts`
- Modify: `collabute-gateway/src/core/email/transactional-templates.registry.spec.ts`
- Modify: `collabute-gateway/src/identity/team/team.service.ts`
- Modify: `collabute-gateway/src/identity/team/team.service.spec.ts`

**Interfaces:**
- Produces: `TRANSACTIONAL_TEMPLATES.ROLE_CHANGED`/`.MEMBER_REMOVED` registered. Both `updateMemberRole()`/`removeMember()` gain an email-user lookup (join `user` for email/name) and a `sendTransactional` call.

- [ ] **Step 1: Write the failing registry tests**

Add to `transactional-templates.registry.spec.ts` (two tests, one per template):
```ts
  it('has a ROLE_CHANGED template that renders the new role', async () => {
    const template = TRANSACTIONAL_TEMPLATES.ROLE_CHANGED;
    expect(template).toBeDefined();

    const { subject, react } = template!(
      {
        kind: 'transactional',
        dedupeKey: 'transactional:role-changed:member_1:12345',
        userId: 'user_1',
        organizationId: 'org_1',
        transactionalKind: 'ROLE_CHANGED',
        title: 'Your role was changed to admin',
        description: 'Your role in this organization has been updated to admin.',
      },
      'https://gateway.collabute.com/email-preferences?token=abc',
    );

    expect(subject).toContain('admin');
    const html = await render(react);
    expect(html).toContain('updated to admin');
  });

  it('has a MEMBER_REMOVED template', async () => {
    const template = TRANSACTIONAL_TEMPLATES.MEMBER_REMOVED;
    expect(template).toBeDefined();

    const { subject, react } = template!(
      {
        kind: 'transactional',
        dedupeKey: 'transactional:member-removed:member_1:12345',
        userId: 'user_1',
        organizationId: 'org_1',
        transactionalKind: 'MEMBER_REMOVED',
        title: 'You were removed from Acme Corp',
        description: 'You no longer have access to this organization on Collabute.',
      },
      'https://gateway.collabute.com/email-preferences?token=abc',
    );

    expect(subject).toContain('Acme Corp');
    const html = await render(react);
    expect(html).toContain('no longer have access');
  });
```

- [ ] **Step 2: Run to verify they fail**

Run: `pnpm test -- src/core/email/transactional-templates.registry.spec.ts`
Expected: FAIL.

- [ ] **Step 3: Implement both templates**

`src/core/email/templates/role-changed.tsx`:
```tsx
import { Text } from '@react-email/components';
import { BaseLayout } from './base-layout';
import { BRAND } from './brand-tokens';

export interface RoleChangedEmailProps {
  heading: string;
  description?: string;
  preferenceUrl: string;
}

export function RoleChangedEmail({ heading, description, preferenceUrl }: RoleChangedEmailProps) {
  return (
    <BaseLayout previewText={heading} heading={heading} preferenceUrl={preferenceUrl}>
      {description ? <Text style={{ color: BRAND.foreground }}>{description}</Text> : null}
    </BaseLayout>
  );
}
```

`src/core/email/templates/member-removed.tsx` (identical shape, distinct component name for clarity/greppability):
```tsx
import { Text } from '@react-email/components';
import { BaseLayout } from './base-layout';
import { BRAND } from './brand-tokens';

export interface MemberRemovedEmailProps {
  heading: string;
  description?: string;
  preferenceUrl: string;
}

export function MemberRemovedEmail({ heading, description, preferenceUrl }: MemberRemovedEmailProps) {
  return (
    <BaseLayout previewText={heading} heading={heading} preferenceUrl={preferenceUrl}>
      {description ? <Text style={{ color: BRAND.foreground }}>{description}</Text> : null}
    </BaseLayout>
  );
}
```
(No CTA button on either — there's nothing actionable to link to for a role change or removal.)

- [ ] **Step 4: Register both in `TRANSACTIONAL_TEMPLATES`**

Add the imports and entries to `transactional-templates.registry.ts`:
```ts
import { RoleChangedEmail } from './templates/role-changed';
import { MemberRemovedEmail } from './templates/member-removed';
```
```ts
export const TRANSACTIONAL_TEMPLATES: Partial<Record<TransactionalEmailKind, TransactionalTemplate>> = {
  ROLE_CHANGED: (data, preferenceUrl) => ({
    subject: data.title,
    react: RoleChangedEmail({
      heading: data.title,
      description: data.description,
      preferenceUrl,
    }),
  }),
  MEMBER_REMOVED: (data, preferenceUrl) => ({
    subject: data.title,
    react: MemberRemovedEmail({
      heading: data.title,
      description: data.description,
      preferenceUrl,
    }),
  }),
};
```

- [ ] **Step 5: Run to verify they pass**

Run: `pnpm test -- src/core/email/transactional-templates.registry.spec.ts`
Expected: PASS.

- [ ] **Step 6: Add a user-email join to `updateMemberRole()` and `removeMember()`**

Read the current exact `.select({...})` in both methods (confirmed at research time: `updateMemberRole()` doesn't join `user` at all; `removeMember()` joins `user` but only selects `member.id/userId/role`, not `user.email`/`user.name`). Add `email: user.email, name: user.name` to whichever `.select({...})` call(s) need it, adding the `innerJoin(user, eq(user.id, member.userId))` to `updateMemberRole()`'s query if it's missing.

- [ ] **Step 7: Write the failing tests for the email sends**

Add tests to `team.service.spec.ts` asserting `emailService.sendTransactional` is called with `transactionalKind: 'ROLE_CHANGED'`/`'MEMBER_REMOVED'` respectively, correct `userId` (the target member's, not the actor's), and a minute-bucketed `dedupeKey` (assert it starts with the expected prefix, e.g. `toMatch(/^transactional:role-changed:/)` rather than asserting the exact bucket value, since that's time-dependent).

- [ ] **Step 8: Run to verify they fail**

Run: `pnpm test -- src/identity/team/team.service.spec.ts`
Expected: FAIL.

- [ ] **Step 9: Implement the sends**

In `updateMemberRole()`, after the existing WorkOS update + local DB update + `logActivity()` calls, add:
```ts
    void this.emailService.sendTransactional({
      userId: targetMember.userId,
      organizationId,
      transactionalKind: 'ROLE_CHANGED',
      dedupeKey: `transactional:role-changed:${memberId}:${Math.floor(Date.now() / 60_000)}`,
      title: `Your role was changed to ${newRole}`,
      description: `Your role in this organization has been updated to ${newRole}.`,
    }).catch((err) => {
      this.logger.error(`Role-changed email failed for member ${memberId}: ${(err as Error).message}`);
    });
```
(`void`-fired, fire-and-forget, matching every other producer's error-handling pattern in this codebase — a failed email must never fail the role-change operation itself.) In `removeMember()`, similarly add a `sendTransactional` call with `transactionalKind: 'MEMBER_REMOVED'` BEFORE the local DB delete removes the member row (the email needs `targetMember.userId`/`email`/`name`, which must be captured before the delete) — read the current exact code ordering to confirm this, since deleting the row first would make a post-delete lookup impossible.

- [ ] **Step 10: Run to verify they pass**

Run: `pnpm test -- src/identity/team/team.service.spec.ts`
Expected: PASS.

- [ ] **Step 11: Run the full test suite**

Run: `pnpm test`
Expected: same 5 pre-existing baseline failures, nothing new.

- [ ] **Step 12: Commit**

```bash
git add src/core/email/templates/role-changed.tsx src/core/email/templates/member-removed.tsx src/core/email/transactional-templates.registry.ts src/core/email/transactional-templates.registry.spec.ts src/identity/team/team.service.ts src/identity/team/team.service.spec.ts
git commit -m "feat(email): add role-changed and removed-from-org emails"
```

---

### Task 3: Billing event emails (existing 4 events)

**Files:**
- Create: `collabute-gateway/src/core/email/templates/subscription-changed.tsx`
- Modify: `collabute-gateway/src/core/email/transactional-templates.registry.ts`
- Modify: `collabute-gateway/src/core/email/transactional-templates.registry.spec.ts`
- Modify: `collabute-gateway/src/commerce/billing/billing.service.ts`
- Modify: `collabute-gateway/src/commerce/billing/billing.service.spec.ts` (check current coverage first)

**Interfaces:**
- Produces: `TRANSACTIONAL_TEMPLATES.SUBSCRIPTION_CHANGED` registered (one shared template, differentiated by `title`/`description` text per event). A new private `BillingService.findOrganizationOwner(organizationId)` helper resolving `{ userId, email, name }` for the org's owner (join `member`/`user` filtered on `role = 'owner'`) — no such helper exists anywhere in this codebase today.

- [ ] **Step 1: Write the failing registry test**

Add a test asserting `TRANSACTIONAL_TEMPLATES.SUBSCRIPTION_CHANGED` renders the given title/description (same shape as Task 2's registry tests).

- [ ] **Step 2: Run to verify it fails**

Run: `pnpm test -- src/core/email/transactional-templates.registry.spec.ts`
Expected: FAIL.

- [ ] **Step 3: Implement the shared template + register it**

`src/core/email/templates/subscription-changed.tsx` — same minimal shape as Task 2's templates (no CTA — a billing settings deep link isn't available per the same "no working in-app URL" constraint found in the Meetings/Tasks phases; do not invent one).

- [ ] **Step 4: Run to verify it passes**

Run: `pnpm test -- src/core/email/transactional-templates.registry.spec.ts`
Expected: PASS.

- [ ] **Step 5: Write the failing test for `findOrganizationOwner`**

Read `billing.service.spec.ts`'s existing mocking conventions first. Add a test asserting the method queries `member` joined to `user`, filtered on `organizationId` + `role = 'owner'`, and returns `null` (not throwing) when no owner row exists.

- [ ] **Step 6: Run to verify it fails**

Run: `pnpm test -- src/commerce/billing/billing.service.spec.ts`
Expected: FAIL.

- [ ] **Step 7: Implement `findOrganizationOwner`**

Add this private method to `BillingService`:
```ts
  private async findOrganizationOwner(
    organizationId: string,
  ): Promise<{ userId: string; email: string; name: string | null } | null> {
    const [owner] = await this.drizzle.db
      .select({ userId: member.userId, email: user.email, name: user.name })
      .from(member)
      .innerJoin(user, eq(user.id, member.userId))
      .where(and(eq(member.organizationId, organizationId), eq(member.role, 'owner')))
      .limit(1);

    return owner ?? null;
  }
```
Add `member`/`user` to this file's existing schema imports if not already present (check first — `billing.service.ts` may already import one or both for other purposes).

- [ ] **Step 8: Run to verify it passes**

Run: `pnpm test -- src/commerce/billing/billing.service.spec.ts`
Expected: PASS.

- [ ] **Step 9: Write the failing tests for the 4 existing handlers' email sends**

Add 4 tests (one per handler) asserting each calls `findOrganizationOwner` then `emailService.sendTransactional` with `transactionalKind: 'SUBSCRIPTION_CHANGED'` and event-appropriate title text (e.g. "Your subscription is now active" for created, "Your subscription was canceled" for deleted). These 4 handlers receive a `Stripe.Checkout.Session`/`Stripe.Subscription` object directly, not the raw webhook `event` — use `` `transactional:subscription-changed:${subscription.id}:created` `` (or `session.id` for checkout-completed) as the `dedupeKey`, with the trailing literal distinguishing created/updated/deleted/checkout-completed so the SAME subscription can still get multiple distinct lifecycle emails, not just one ever.

- [ ] **Step 10: Run to verify they fail**

Run: `pnpm test -- src/commerce/billing/billing.service.spec.ts`
Expected: FAIL.

- [ ] **Step 11: Implement the sends in all 4 handlers**

For each of `handleCheckoutCompleted`/`handleSubscriptionCreated`/`handleSubscriptionUpdated`/`handleSubscriptionDeleted`, after the existing `syncBillingFromSubscriptionEvent`/`upsertOrganizationBillingRecord` call succeeds, add (adjusting the `dedupeKey` suffix and title/description copy per handler):
```ts
    const owner = await this.findOrganizationOwner(organizationId);
    if (owner) {
      void this.emailService.sendTransactional({
        userId: owner.userId,
        organizationId,
        transactionalKind: 'SUBSCRIPTION_CHANGED',
        dedupeKey: `transactional:subscription-changed:${subscription.id}:created`,
        title: 'Your subscription is now active',
        description: 'Thanks for subscribing to Collabute.',
      }).catch((err) => {
        this.logger.error(`Subscription email failed for org ${organizationId}: ${(err as Error).message}`);
      });
    }
```
Confirm `organizationId` is already resolved as a local variable in each handler's current body (per earlier research, `handleSubscriptionDeleted` resolves it explicitly; confirm the other three do too before assuming this snippet drops in cleanly — if any handler doesn't yet have `organizationId` in scope at the point where the email should fire, resolve it the same way that handler's existing code already does elsewhere, don't invent a new resolution path).

- [ ] **Step 12: Run to verify they pass**

Run: `pnpm test -- src/commerce/billing/billing.service.spec.ts`
Expected: PASS.

- [ ] **Step 13: Run the full test suite**

Run: `pnpm test`
Expected: same 5 pre-existing baseline failures, nothing new.

- [ ] **Step 14: Commit**

```bash
git add src/core/email/templates/subscription-changed.tsx src/core/email/transactional-templates.registry.ts src/core/email/transactional-templates.registry.spec.ts src/commerce/billing/billing.service.ts src/commerce/billing/billing.service.spec.ts
git commit -m "feat(email): add subscription lifecycle emails (checkout completed, created, updated, deleted)"
```

---

### Task 4: New Stripe webhook cases — payment failed, trial ending

**Files:**
- Create: `collabute-gateway/src/core/email/templates/payment-failed.tsx`
- Create: `collabute-gateway/src/core/email/templates/trial-ending.tsx`
- Modify: `collabute-gateway/src/core/email/transactional-templates.registry.ts`
- Modify: `collabute-gateway/src/core/email/transactional-templates.registry.spec.ts`
- Modify: `collabute-gateway/src/commerce/billing/billing.service.ts`
- Modify: `collabute-gateway/src/commerce/billing/billing.service.spec.ts`
- Modify: `collabute-gateway/src/commerce/billing/stripe-webhook.controller.ts`
- Modify: `collabute-gateway/src/commerce/billing/stripe-webhook.controller.spec.ts` (check current coverage first)

**Interfaces:**
- Produces: `TRANSACTIONAL_TEMPLATES.PAYMENT_FAILED`/`.TRIAL_ENDING` registered. New `BillingService.handlePaymentFailed(invoice: Stripe.Invoice)`/`.handleTrialWillEnd(subscription: Stripe.Subscription)` methods. Two new `case` blocks in `stripe-webhook.controller.ts`'s switch.

- [ ] **Step 1: Write the failing registry tests**

Add two tests (one per template), same shape as Task 2/3's registry tests.

- [ ] **Step 2: Run to verify they fail**

Run: `pnpm test -- src/core/email/transactional-templates.registry.spec.ts`
Expected: FAIL.

- [ ] **Step 3: Implement both templates + register them**

Same minimal shape as prior templates (no CTA).

- [ ] **Step 4: Run to verify they pass**

Run: `pnpm test -- src/core/email/transactional-templates.registry.spec.ts`
Expected: PASS.

- [ ] **Step 5: Write the failing tests for the two new `BillingService` handlers**

Add tests asserting `handlePaymentFailed(invoice)` resolves the org (via the invoice's `customer` id — check how existing handlers resolve `organizationId` from a Stripe customer id, likely via a `resolveOrganizationId()`-style helper already used by one of the 4 existing handlers, reuse that same helper) and calls `findOrganizationOwner` + `sendTransactional` with `transactionalKind: 'PAYMENT_FAILED'`; similarly for `handleTrialWillEnd(subscription)` with `transactionalKind: 'TRIAL_ENDING'`.

- [ ] **Step 6: Run to verify they fail**

Run: `pnpm test -- src/commerce/billing/billing.service.spec.ts`
Expected: FAIL.

- [ ] **Step 7: Implement both handlers**

Read the existing org-resolution helper's exact current signature/usage in one of the existing 4 handlers first, then mirror it. Both new handlers follow the same shape as Task 3's handlers: resolve org → `findOrganizationOwner` → `sendTransactional` with an event-appropriate `dedupeKey` (use `invoice.id`/`subscription.id` respectively, since Stripe's own webhook redelivery risk applies here as much as to the other 4 events).

- [ ] **Step 8: Run to verify they pass**

Run: `pnpm test -- src/commerce/billing/billing.service.spec.ts`
Expected: PASS.

- [ ] **Step 9: Write the failing test for the two new webhook-controller cases**

Add tests to `stripe-webhook.controller.spec.ts` (check its current conventions first) asserting `invoice.payment_failed`/`customer.subscription.trial_will_end` events route to the new `BillingService` methods, with the same guard-and-log pattern the existing 4 cases use (cast `event.data.object`, log, guard on required id, delegate).

- [ ] **Step 10: Run to verify it fails**

Run: `pnpm test -- src/commerce/billing/stripe-webhook.controller.spec.ts`
Expected: FAIL.

- [ ] **Step 11: Add the two new cases**

In `stripe-webhook.controller.ts`'s switch, insert two new `case` blocks between `customer.subscription.deleted` and `default`, following the exact existing pattern (log, cast, guard on id, delegate, break):
```ts
    case 'invoice.payment_failed': {
      this.logger.log(`Handling Stripe webhook event: ${event.type}`);
      const invoice = event.data.object as Stripe.Invoice;
      if (typeof invoice.id !== 'string') {
        this.logger.warn('invoice.payment_failed missing invoice id');
        break;
      }
      await this.billingService.handlePaymentFailed(invoice);
      break;
    }
    case 'customer.subscription.trial_will_end': {
      this.logger.log(`Handling Stripe webhook event: ${event.type}`);
      const subscription = event.data.object as Stripe.Subscription;
      if (typeof subscription.id !== 'string') {
        this.logger.warn('customer.subscription.trial_will_end missing subscription id');
        break;
      }
      await this.billingService.handleTrialWillEnd(subscription);
      break;
    }
```

- [ ] **Step 12: Run to verify it passes**

Run: `pnpm test -- src/commerce/billing/stripe-webhook.controller.spec.ts`
Expected: PASS.

- [ ] **Step 13: Run the full test suite**

Run: `pnpm test`
Expected: same 5 pre-existing baseline failures, nothing new.

- [ ] **Step 14: Commit**

```bash
git add src/core/email/templates/payment-failed.tsx src/core/email/templates/trial-ending.tsx src/core/email/transactional-templates.registry.ts src/core/email/transactional-templates.registry.spec.ts src/commerce/billing/billing.service.ts src/commerce/billing/billing.service.spec.ts src/commerce/billing/stripe-webhook.controller.ts src/commerce/billing/stripe-webhook.controller.spec.ts
git commit -m "feat(billing): handle invoice.payment_failed and customer.subscription.trial_will_end, with email"
```

---

## What this plan intentionally does NOT do

- **Does not touch org invite at all.** WorkOS's invite email cannot be suppressed, and the invitee has no Collabute `userId` at invite time (the transactional pipeline built in Task 1 is `userId`-centric for both recipient resolution and the preference-center link) — per explicit user decision, invite branding is dropped from this phase entirely rather than building a parallel no-userId recipient path for one event. Revisit if/when a cleaner design need arises.
- Does not send billing/role/removal emails to MULTIPLE org admins — resolves a single "owner" recipient only. Fanning out to all admins is a reasonable future enhancement, out of scope here.
- Does not add any CTA button/deep-link to any of these 5 templates — no working in-app URL scheme exists for billing/team settings (same constraint discovered in the Meetings/Tasks phases for meeting/task deep links), so all 5 templates are informational-only.
- Does not change WorkOS's own email content/branding — that's controlled entirely by WorkOS, outside this codebase.
