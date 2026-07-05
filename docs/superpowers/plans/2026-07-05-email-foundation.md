# Email Notifications — Foundation Phase Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build the shared email-sending infrastructure in `collabute-gateway` (Resend wiring, React Email template system, a real Inngest-backed delivery pipeline with retries, dedupe/logging, preference center) and prove it end-to-end with one pilot event (`TRANSCRIPT_READY`), so later phases can add new templates without touching the pipeline.

**Architecture:** `InboxService.create()` and `NotificationDigestService.deliverHourlyDigests()` are the two existing choke points every notification already passes through. Both gain a call into a new thin `EmailService`, which emits an `notification/email.send` Inngest event (serializable plain data only — no `ReactElement`, since that can't cross an event bus). A new `EmailSenderWorker` does the real work (dedupe-claim, resolve recipient, render the right React Email template, call Resend, log the outcome) inside an Inngest function's `step.run` blocks, so Resend/network failures get Inngest's real step-level retry with backoff, and a permanent failure is recorded via Inngest's `onFailure` hook.

**Revision note (supersedes the original plan's "no Inngest" decision):** the first version of this plan avoided Inngest because `collabute-gateway` defines Inngest functions but never calls `serve()` anywhere — a genuine pre-existing gap. Per direction, this revision fixes that gap directly instead of routing around it: Task 8 adds a real local Inngest-serving controller, following the exact pattern already proven in the sibling `collabute-communication-service`/`collabute-task-management-service` repos. **Scope boundary:** this fix serves only the new `notification/email.send` function. Gateway's OTHER pre-existing, already-dead Inngest functions (`feedback-processing`, `recommendation-generation`, `integration-sync`, `webhook-lifecycle` in `src/jobs/inngest/inngest.functions.ts`) need their own service dependencies wired in to be resurrected — that's a separate, unrelated body of work (four dormant subsystems, none of which this project touches or has visibility into), explicitly out of scope here. The new controller leaves a one-line extension comment where those could be added later.

**Tech Stack:** NestJS, Drizzle ORM (Postgres), Zod (env validation), Jest + ts-jest, Resend SDK (`resend` v6, already a dependency), React + `@react-email/components` + `@react-email/render` (new dependencies), `jose` (already a dependency, signed preference-center links), `inngest` (already a dependency) + `inngest/express` `serve()`.

## Global Constraints

- All new source files use the `@/` path alias (`tsconfig.json` `paths: {"@/*": ["./src/*"]}`), matching every existing file.
- Test files MUST be named `*.spec.ts` (never `*.test.ts` — jest's `testRegex` is `.*\.spec\.ts$` exactly; `notification.test.ts` in this repo is silently never run because of this, confirmed by running jest against it directly).
- Coverage threshold is 80% branches/functions/lines/statements globally (`package.json` `jest.coverageThreshold`) — new files need real test coverage, not just a "should be defined" smoke test.
- Drizzle migrations are generated with `pnpm run db:generate` (never hand-write SQL in `drizzle/`) and applied locally with `pnpm run db:migrate`.
- All commands in this plan run from `/Users/behroozshahabedin/Documents/builds/collabute-gateway` unless stated otherwise.
- Sender address defaults to `notifications@collabute.com` via `EMAIL_FROM_ADDRESS` — needs a verified domain in the Resend dashboard before any real send in a deployed environment; manual, out-of-code step.
- No module may introduce a circular import. Where two features need each other's providers, prefer restructuring (as this plan does — see Task 8/9's design) over `forwardRef()`.

---

### Task 1: React Email toolchain (deps + tsconfig + jest config)

**Files:**
- Modify: `package.json`
- Modify: `tsconfig.json`
- Create: `src/core/email/templates/smoke-test.tsx`
- Test: `src/core/email/templates/smoke-test.spec.ts`

**Interfaces:**
- Produces: confirms `.tsx` files can be authored, imported, and rendered to an HTML string via `@react-email/render`'s `render()` function — every later task's `.tsx` template files depend on this working.

- [ ] **Step 1: Install the new dependencies**

```bash
pnpm add react react-dom @react-email/components @react-email/render
pnpm add -D @types/react @types/react-dom
```

- [ ] **Step 2: Enable JSX in `tsconfig.json`**

Add `"jsx": "react-jsx"` to `compilerOptions` (this repo has never used JSX — there is no existing setting to conflict with):

```json
{
  "compilerOptions": {
    "module": "commonjs",
    "declaration": true,
    "removeComments": true,
    "emitDecoratorMetadata": true,
    "experimentalDecorators": true,
    "allowSyntheticDefaultImports": true,
    "target": "ES2021",
    "sourceMap": true,
    "outDir": "./dist",
    "incremental": true,
    "skipLibCheck": true,
    "strictNullChecks": true,
    "noImplicitAny": true,
    "strictBindCallApply": true,
    "forceConsistentCasingInFileNames": true,
    "noFallthroughCasesInSwitch": true,
    "esModuleInterop": true,
    "resolveJsonModule": true,
    "jsx": "react-jsx",
    "paths": {
      "@/*": ["./src/*"]
    }
  },
  "ts-node": {
    "require": ["tsconfig-paths/register"],
    "transpileOnly": true
  },
  "include": ["src/**/*"],
  "exclude": ["node_modules", "dist", "test", "**/*.spec.ts", "**/*.test.ts"]
}
```

- [ ] **Step 3: Enable `.tsx` in the jest config (`package.json` `jest` block)**

Change `moduleFileExtensions` and `transform`:

```json
"moduleFileExtensions": [
  "js",
  "json",
  "ts",
  "tsx"
],
"transform": {
  "^.+\\.(t|j)sx?$": "ts-jest"
}
```

Leave `testRegex` as `.*\\.spec\\.ts$` — spec files stay `.ts` (they import `.tsx` modules but don't need JSX syntax themselves).

- [ ] **Step 4: Write the failing smoke-test template**

`src/core/email/templates/smoke-test.tsx`:

```tsx
import { Html, Body, Text } from '@react-email/components';

export function SmokeTestEmail({ message }: { message: string }) {
  return (
    <Html>
      <Body>
        <Text>{message}</Text>
      </Body>
    </Html>
  );
}
```

- [ ] **Step 5: Write the test**

`src/core/email/templates/smoke-test.spec.ts`:

```ts
import { render } from '@react-email/render';
import { SmokeTestEmail } from './smoke-test';

describe('React Email toolchain', () => {
  it('renders a .tsx component to an HTML string', async () => {
    const html = await render(SmokeTestEmail({ message: 'hello from jsx' }));
    expect(html).toContain('hello from jsx');
    expect(html.toLowerCase()).toContain('<!doctype html>');
  });
});
```

- [ ] **Step 6: Run the test to verify it passes**

Run: `pnpm test -- src/core/email/templates/smoke-test.spec.ts`
Expected: PASS. If it fails with a JSX/syntax error, re-check Step 2/3 were saved correctly.

- [ ] **Step 7: Run the full existing test suite to confirm no regression from the config changes**

Run: `pnpm test`
Expected: all previously-passing tests still pass.

- [ ] **Step 8: Commit**

```bash
git add package.json pnpm-lock.yaml tsconfig.json src/core/email/templates/smoke-test.tsx src/core/email/templates/smoke-test.spec.ts
git commit -m "feat(email): add React Email toolchain (react, @react-email/*, jsx/tsx support)"
```

---

### Task 2: Config vars for email sending

**Files:**
- Modify: `src/core/config/config.types.ts`
- Modify: `src/core/config/config.service.spec.ts`
- Modify: `.env.example`

**Interfaces:**
- Produces: `ConfigService.get('EMAIL_FROM_ADDRESS')` (string, defaults to `notifications@collabute.com`), `ConfigService.get('EMAIL_PREFERENCE_TOKEN_SECRET')` (string, optional, min 32 chars) — consumed by `EmailSenderWorker` (Task 7) and `PreferenceController` (Task 11).

- [ ] **Step 1: Write the failing test**

Add to `src/core/config/config.service.spec.ts` (inside the existing `describe('ConfigService', ...)` block):

```ts
  it('defaults EMAIL_FROM_ADDRESS when not set', () => {
    process.env.DATABASE_URL = 'postgresql://localhost/test';
    process.env.WORKOS_API_KEY = 'test-key';
    process.env.WORKOS_CLIENT_ID = 'test-client-id';
    process.env.WORKOS_COOKIE_PASSWORD = 'a'.repeat(32);
    process.env.WORKOS_WEBHOOK_SECRET = 'whsec_test';

    const service = new ConfigService();

    expect(service.get('EMAIL_FROM_ADDRESS')).toBe('notifications@collabute.com');
  });

  it('rejects an EMAIL_PREFERENCE_TOKEN_SECRET shorter than 32 characters', () => {
    process.env.DATABASE_URL = 'postgresql://localhost/test';
    process.env.WORKOS_API_KEY = 'test-key';
    process.env.WORKOS_CLIENT_ID = 'test-client-id';
    process.env.WORKOS_COOKIE_PASSWORD = 'a'.repeat(32);
    process.env.WORKOS_WEBHOOK_SECRET = 'whsec_test';
    process.env.EMAIL_PREFERENCE_TOKEN_SECRET = 'too-short';

    expect(() => new ConfigService()).toThrow('Configuration validation failed');
  });
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `pnpm test -- src/core/config/config.service.spec.ts`
Expected: FAIL.

- [ ] **Step 3: Add the two fields to the Zod schema**

In `src/core/config/config.types.ts`, add near the existing Resend block:

```ts
  // Transactional email (Resend send + preference-center links)
  EMAIL_FROM_ADDRESS: z.string().min(1).default('notifications@collabute.com'),
  EMAIL_PREFERENCE_TOKEN_SECRET: z.string().min(32).optional(),
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `pnpm test -- src/core/config/config.service.spec.ts`
Expected: PASS.

- [ ] **Step 5: Document all new vars in `.env.example`**

Add near the existing `RESEND_API_KEY` line:

```
# Transactional email (Resend)
EMAIL_FROM_ADDRESS=notifications@collabute.com
EMAIL_PREFERENCE_TOKEN_SECRET=

# Inngest (gateway's own app — distinct keys from meeting/task/communication services)
INNGEST_EVENT_KEY=
INNGEST_SIGNING_KEY=
```

(`INNGEST_EVENT_KEY`/`INNGEST_SIGNING_KEY` are read directly by the `inngest` SDK from `process.env`, the same un-typed treatment the 3 sibling services already use — not added to the Zod schema.)

- [ ] **Step 6: Commit**

```bash
git add src/core/config/config.types.ts src/core/config/config.service.spec.ts .env.example
git commit -m "feat(email): add EMAIL_FROM_ADDRESS, EMAIL_PREFERENCE_TOKEN_SECRET, gateway Inngest env docs"
```

---

### Task 3: `email_log` schema + migration

**Files:**
- Modify: `src/database/schema/enums.ts`
- Create: `src/database/schema/email-log.ts`
- Modify: `src/database/schema/index.ts`
- Test: `src/database/schema/email-log.spec.ts`

**Interfaces:**
- Produces: `emailLog` Drizzle table, `EmailLogStatus` type (`'PENDING' | 'SENT' | 'FAILED'`), `EmailLog` inferred select type — consumed by `EmailSenderWorker` (Task 7).

- [ ] **Step 1: Add the status enum to `enums.ts`**

Add near `notificationStatusEnum`:

```ts
export const emailLogStatusEnum = pgEnum('EmailLogStatus', ['PENDING', 'SENT', 'FAILED']);
```

And near the bottom, with the other exported types:

```ts
export type EmailLogStatus = (typeof emailLogStatusEnum.enumValues)[number];
```

- [ ] **Step 2: Write the failing schema test**

`src/database/schema/email-log.spec.ts`:

```ts
import { emailLog } from './email-log';

describe('emailLog schema', () => {
  it('has the expected columns', () => {
    expect(Object.keys(emailLog)).toEqual(
      expect.arrayContaining([
        'id',
        'userId',
        'organizationId',
        'dedupeKey',
        'notificationType',
        'category',
        'resendMessageId',
        'status',
        'error',
        'createdAt',
      ]),
    );
  });
});
```

- [ ] **Step 3: Run test to verify it fails**

Run: `pnpm test -- src/database/schema/email-log.spec.ts`
Expected: FAIL — `./email-log` doesn't exist yet.

- [ ] **Step 4: Create the schema file**

`src/database/schema/email-log.ts`:

```ts
import { type InferSelectModel } from 'drizzle-orm';
import { index, jsonb, pgTable, text, timestamp, uniqueIndex } from 'drizzle-orm/pg-core';
import { emailLogStatusEnum, userNotificationTypeEnum } from './enums';
import { organizations, users } from './auth';
import { createId } from './utils';

export const emailLog = pgTable(
  'email_log',
  {
    id: text('id').primaryKey().$defaultFn(createId),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    organizationId: text('organization_id').references(() => organizations.id, {
      onDelete: 'cascade',
    }),
    dedupeKey: text('dedupe_key').notNull(),
    notificationType: userNotificationTypeEnum('notification_type'),
    category: text('category'),
    resendMessageId: text('resend_message_id'),
    status: emailLogStatusEnum('status').notNull().default('PENDING'),
    error: text('error'),
    metadata: jsonb('metadata').$type<Record<string, unknown>>(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    dedupeKeyUidx: uniqueIndex('email_log_dedupe_key_uidx').on(table.dedupeKey),
    userIdIdx: index('email_log_user_id_idx').on(table.userId),
  }),
);

export type EmailLog = InferSelectModel<typeof emailLog>;
```

- [ ] **Step 5: Register the export in the schema barrel**

Add one line to `src/database/schema/index.ts`:

```ts
export * from './email-log';
```

- [ ] **Step 6: Run test to verify it passes**

Run: `pnpm test -- src/database/schema/email-log.spec.ts`
Expected: PASS.

- [ ] **Step 7: Generate and apply the migration**

```bash
pnpm run db:generate
pnpm run db:migrate
```

Expected: a new file appears under `drizzle/` (e.g. `drizzle/0062_<slug>.sql`) containing `CREATE TYPE "EmailLogStatus"` and `CREATE TABLE "email_log"`; migrate exits 0.

- [ ] **Step 8: Commit**

```bash
git add src/database/schema/enums.ts src/database/schema/email-log.ts src/database/schema/email-log.spec.ts src/database/schema/index.ts drizzle/
git commit -m "feat(email): add email_log table for send tracking and dedupe"
```

---

### Task 4: Preference-center signed tokens

**Files:**
- Create: `src/core/email/preference-token.ts`
- Test: `src/core/email/preference-token.spec.ts`

**Interfaces:**
- Produces: `signPreferenceToken(userId: string, secret: string): Promise<string>`, `verifyPreferenceToken(token: string, secret: string): Promise<{ userId: string }>` (throws on invalid/expired token) — consumed by `EmailSenderWorker` (Task 7) and `PreferenceController` (Task 11).

- [ ] **Step 1: Write the failing test**

`src/core/email/preference-token.spec.ts`:

```ts
import { signPreferenceToken, verifyPreferenceToken } from './preference-token';

const SECRET = 'a'.repeat(32);

describe('preference-token', () => {
  it('round-trips a userId through sign and verify', async () => {
    const token = await signPreferenceToken('user_123', SECRET);
    const payload = await verifyPreferenceToken(token, SECRET);
    expect(payload.userId).toBe('user_123');
  });

  it('rejects a token signed with a different secret', async () => {
    const token = await signPreferenceToken('user_123', SECRET);
    await expect(verifyPreferenceToken(token, 'b'.repeat(32))).rejects.toThrow();
  });

  it('rejects a malformed token', async () => {
    await expect(verifyPreferenceToken('not-a-real-token', SECRET)).rejects.toThrow();
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm test -- src/core/email/preference-token.spec.ts`
Expected: FAIL.

- [ ] **Step 3: Implement**

`src/core/email/preference-token.ts`:

```ts
import { SignJWT, jwtVerify } from 'jose';

const PREFERENCE_TOKEN_EXPIRY = '30d';

export async function signPreferenceToken(userId: string, secret: string): Promise<string> {
  const key = new TextEncoder().encode(secret);
  return new SignJWT({ userId })
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuedAt()
    .setExpirationTime(PREFERENCE_TOKEN_EXPIRY)
    .sign(key);
}

export async function verifyPreferenceToken(
  token: string,
  secret: string,
): Promise<{ userId: string }> {
  const key = new TextEncoder().encode(secret);
  const { payload } = await jwtVerify(token, key);

  if (typeof payload.userId !== 'string') {
    throw new Error('Preference token payload missing userId');
  }

  return { userId: payload.userId };
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm test -- src/core/email/preference-token.spec.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/core/email/preference-token.ts src/core/email/preference-token.spec.ts
git commit -m "feat(email): add signed preference-center tokens"
```

---

### Task 5: Brand tokens + base email layout

**Files:**
- Create: `src/core/email/templates/brand-tokens.ts`
- Create: `src/core/email/templates/base-layout.tsx`
- Test: `src/core/email/templates/base-layout.spec.ts`

**Interfaces:**
- Produces: `BRAND` constant (hex color tokens), `BaseLayout({ previewText, heading, children, preferenceUrl }): ReactElement` — consumed by every event-specific template (Task 6).

- [ ] **Step 1: Port brand tokens**

`src/core/email/templates/brand-tokens.ts` (hex values hand-converted from `collabute-desktop/src/renderer/index.css`'s OKLCH custom properties — email clients cannot consume CSS variables or `oklch()`):

```ts
export const BRAND = {
  background: '#ffffff',
  foreground: '#0a0a0a',
  muted: '#71717a',
  border: '#e4e4e7',
  primary: '#0a0a0a',
  success: '#22c55e',
  warning: '#f59e0b',
  recording: '#ef4444',
} as const;
```

- [ ] **Step 2: Write the failing layout test**

`src/core/email/templates/base-layout.spec.ts`:

```ts
import { render } from '@react-email/render';
import { BaseLayout } from './base-layout';

describe('BaseLayout', () => {
  it('renders the heading, children, and preference-center link', async () => {
    const html = await render(
      BaseLayout({
        previewText: 'Preview text',
        heading: 'Your transcript is ready',
        preferenceUrl: 'https://gateway.collabute.com/email-preferences?token=abc',
        children: 'Body content goes here',
      }),
    );

    expect(html).toContain('Your transcript is ready');
    expect(html).toContain('Body content goes here');
    expect(html).toContain('https://gateway.collabute.com/email-preferences?token=abc');
  });
});
```

- [ ] **Step 3: Run test to verify it fails**

Run: `pnpm test -- src/core/email/templates/base-layout.spec.ts`
Expected: FAIL.

- [ ] **Step 4: Implement**

`src/core/email/templates/base-layout.tsx`:

```tsx
import {
  Body,
  Container,
  Head,
  Heading,
  Hr,
  Html,
  Link,
  Preview,
  Section,
  Text,
} from '@react-email/components';
import type { ReactNode } from 'react';
import { BRAND } from './brand-tokens';

export interface BaseLayoutProps {
  previewText: string;
  heading: string;
  preferenceUrl: string;
  children: ReactNode;
}

export function BaseLayout({ previewText, heading, preferenceUrl, children }: BaseLayoutProps) {
  return (
    <Html>
      <Head />
      <Preview>{previewText}</Preview>
      <Body style={{ backgroundColor: '#f4f4f5', fontFamily: 'Helvetica, Arial, sans-serif' }}>
        <Container
          style={{
            backgroundColor: BRAND.background,
            margin: '0 auto',
            padding: '32px',
            maxWidth: '480px',
            borderRadius: '8px',
          }}
        >
          <Text style={{ fontSize: '14px', fontWeight: 700, color: BRAND.foreground }}>
            Collabute
          </Text>
          <Heading style={{ fontSize: '20px', color: BRAND.foreground }}>{heading}</Heading>
          <Section>{children}</Section>
          <Hr style={{ borderColor: BRAND.border, margin: '24px 0' }} />
          <Text style={{ fontSize: '12px', color: BRAND.muted }}>
            Manage which emails you get from Collabute in your{' '}
            <Link href={preferenceUrl} style={{ color: BRAND.muted, textDecoration: 'underline' }}>
              notification preferences
            </Link>
            .
          </Text>
        </Container>
      </Body>
    </Html>
  );
}
```

- [ ] **Step 5: Run test to verify it passes**

Run: `pnpm test -- src/core/email/templates/base-layout.spec.ts`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add src/core/email/templates/brand-tokens.ts src/core/email/templates/base-layout.tsx src/core/email/templates/base-layout.spec.ts
git commit -m "feat(email): add brand tokens and base email layout"
```

---

### Task 6: Email templates — registry, pilot event (`TRANSCRIPT_READY`), digest

**Files:**
- Create: `src/core/email/templates/transcript-ready.tsx`
- Create: `src/core/email/templates/digest-email.tsx`
- Create: `src/core/email/email-templates.registry.ts`
- Test: `src/core/email/email-templates.registry.spec.ts`
- Test: `src/core/email/templates/digest-email.spec.ts`

**Interfaces:**
- Produces: `EMAIL_TEMPLATES: Partial<Record<UserNotificationType, EmailTemplate>>` where `EmailTemplate = (input: NotificationEmailInput, preferenceUrl: string) => { subject: string; react: ReactElement }`, and `DigestEmail({ heading, items, preferenceUrl }): ReactElement` — both consumed by `EmailSenderWorker` (Task 7). `NotificationEmailInput` is a plain data shape (not the full `CreateNotificationInput`, since this must also work when reconstructed from a serialized Inngest event):
  ```ts
  interface NotificationEmailInput {
    userId: string;
    organizationId?: string;
    type: UserNotificationType;
    category?: string;
    title: string;
    description?: string;
    actionUrl?: string;
    sourceId?: string;
  }
  ```

- [ ] **Step 1: Write the failing registry test**

`src/core/email/email-templates.registry.spec.ts`:

```ts
import { render } from '@react-email/render';
import { EMAIL_TEMPLATES } from './email-templates.registry';

describe('EMAIL_TEMPLATES registry', () => {
  it('has a TRANSCRIPT_READY template that renders the meeting title and action link', async () => {
    const template = EMAIL_TEMPLATES.TRANSCRIPT_READY;
    expect(template).toBeDefined();

    const { subject, react } = template!(
      {
        userId: 'user_1',
        organizationId: 'org_1',
        type: 'TRANSCRIPT_READY',
        category: 'MEETING_SUMMARY',
        title: 'Weekly sync',
        description: 'Your transcript is ready to review.',
        actionUrl: 'https://app.collabute.com/meetings/meeting_1',
      },
      'https://gateway.collabute.com/email-preferences?token=abc',
    );

    expect(subject).toContain('Weekly sync');

    const html = await render(react);
    expect(html).toContain('Weekly sync');
    expect(html).toContain('https://app.collabute.com/meetings/meeting_1');
  });

  it('has no template registered for a type without one yet', () => {
    expect(EMAIL_TEMPLATES.TASK_UPDATED).toBeUndefined();
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm test -- src/core/email/email-templates.registry.spec.ts`
Expected: FAIL — module doesn't exist.

- [ ] **Step 3: Write the `transcript-ready.tsx` template**

`src/core/email/templates/transcript-ready.tsx`:

```tsx
import { Button, Text } from '@react-email/components';
import { BaseLayout } from './base-layout';
import { BRAND } from './brand-tokens';

export interface TranscriptReadyEmailProps {
  meetingTitle: string;
  description?: string;
  actionUrl?: string;
  preferenceUrl: string;
}

export function TranscriptReadyEmail({
  meetingTitle,
  description,
  actionUrl,
  preferenceUrl,
}: TranscriptReadyEmailProps) {
  return (
    <BaseLayout
      previewText={`Your transcript for ${meetingTitle} is ready`}
      heading={meetingTitle}
      preferenceUrl={preferenceUrl}
    >
      <Text style={{ color: BRAND.foreground }}>
        {description ?? 'Your meeting transcript is ready to review.'}
      </Text>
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
          View transcript
        </Button>
      ) : null}
    </BaseLayout>
  );
}
```

- [ ] **Step 4: Write the template registry**

`src/core/email/email-templates.registry.ts`:

```ts
import type { ReactElement } from 'react';
import type { UserNotificationType } from '@/database/schema';
import { TranscriptReadyEmail } from './templates/transcript-ready';

export interface NotificationEmailInput {
  userId: string;
  organizationId?: string;
  type: UserNotificationType;
  category?: string;
  title: string;
  description?: string;
  actionUrl?: string;
  sourceId?: string;
}

export type EmailTemplate = (
  input: NotificationEmailInput,
  preferenceUrl: string,
) => { subject: string; react: ReactElement };

export const EMAIL_TEMPLATES: Partial<Record<UserNotificationType, EmailTemplate>> = {
  TRANSCRIPT_READY: (input, preferenceUrl) => ({
    subject: `Transcript ready: ${input.title}`,
    react: TranscriptReadyEmail({
      meetingTitle: input.title,
      description: input.description,
      actionUrl: input.actionUrl,
      preferenceUrl,
    }),
  }),
};
```

- [ ] **Step 5: Run registry test to verify it passes**

Run: `pnpm test -- src/core/email/email-templates.registry.spec.ts`
Expected: PASS.

- [ ] **Step 6: Write the failing digest template test**

`src/core/email/templates/digest-email.spec.ts`:

```ts
import { render } from '@react-email/render';
import { DigestEmail } from './digest-email';

describe('DigestEmail', () => {
  it('renders every item title', async () => {
    const html = await render(
      DigestEmail({
        heading: '3 ticket updates',
        items: [
          { title: 'Task A moved to Done' },
          { title: 'Task B assigned to you' },
          { title: 'Task C commented on', description: 'New comment from Jane' },
        ],
        preferenceUrl: 'https://gateway.collabute.com/email-preferences?token=abc',
      }),
    );

    expect(html).toContain('Task A moved to Done');
    expect(html).toContain('Task B assigned to you');
    expect(html).toContain('New comment from Jane');
  });
});
```

- [ ] **Step 7: Run to verify it fails**

Run: `pnpm test -- src/core/email/templates/digest-email.spec.ts`
Expected: FAIL.

- [ ] **Step 8: Implement the digest template**

`src/core/email/templates/digest-email.tsx`:

```tsx
import { Text } from '@react-email/components';
import { BaseLayout } from './base-layout';
import { BRAND } from './brand-tokens';

export interface DigestEmailItem {
  title: string;
  description?: string | null;
}

export interface DigestEmailProps {
  heading: string;
  items: DigestEmailItem[];
  preferenceUrl: string;
}

export function DigestEmail({ heading, items, preferenceUrl }: DigestEmailProps) {
  return (
    <BaseLayout previewText={heading} heading={heading} preferenceUrl={preferenceUrl}>
      {items.map((item, index) => (
        <Text key={index} style={{ color: BRAND.foreground, margin: '8px 0' }}>
          <strong>{item.title}</strong>
          {item.description ? ` — ${item.description}` : ''}
        </Text>
      ))}
    </BaseLayout>
  );
}
```

- [ ] **Step 9: Run to verify it passes**

Run: `pnpm test -- src/core/email/templates/digest-email.spec.ts`
Expected: PASS.

- [ ] **Step 10: Commit**

```bash
git add src/core/email/templates/transcript-ready.tsx src/core/email/templates/digest-email.tsx src/core/email/templates/digest-email.spec.ts src/core/email/email-templates.registry.ts src/core/email/email-templates.registry.spec.ts
git commit -m "feat(email): add template registry, TRANSCRIPT_READY pilot template, digest template"
```

---

### Task 7: `EmailSenderWorker` — the real send logic

**Files:**
- Create: `src/core/email/email-sender.worker.ts`
- Test: `src/core/email/email-sender.worker.spec.ts`

**Interfaces:**
- Consumes: `ConfigService`, `DrizzleService`, `emailLog` (Task 3), `signPreferenceToken` (Task 4), `EMAIL_TEMPLATES` + `DigestEmail` (Task 6).
- Produces (this is the interface the Inngest workflow in Task 8 calls):
  ```ts
  interface EmailSendEventData {
    kind: 'notification' | 'digest';
    dedupeKey: string;
    userId: string;
    organizationId?: string;
    notificationType?: UserNotificationType;
    category?: string;
    title: string;
    description?: string;
    actionUrl?: string;
    sourceId?: string;
    items?: { title: string; description?: string | null }[];
  }
  ```
  `EmailSenderWorker.claimDedupeSlot(data: EmailSendEventData): Promise<{ claimed: boolean; logId?: string }>`, `EmailSenderWorker.renderAndSend(data: EmailSendEventData, logId: string): Promise<void>` (throws on a retryable Resend failure — the Inngest step catches this to trigger a retry), `EmailSenderWorker.markSendFailed(dedupeKey: string, errorMessage: string): Promise<void>`.

- [ ] **Step 1: Write the failing tests**

`src/core/email/email-sender.worker.spec.ts`:

```ts
import { Test, TestingModule } from '@nestjs/testing';
import { ConfigService } from '@/core/config/config.service';
import { DrizzleService } from '@/database/drizzle.service';
import { EmailSenderWorker } from './email-sender.worker';

const sendMock = jest.fn();
jest.mock('resend', () => ({
  Resend: jest.fn().mockImplementation(() => ({
    emails: { send: sendMock },
  })),
}));

describe('EmailSenderWorker', () => {
  let worker: EmailSenderWorker;
  let insertValuesMock: jest.Mock;
  let updateSetMock: jest.Mock;

  const baseNotificationData = {
    kind: 'notification' as const,
    dedupeKey: 'notification:user_1:TRANSCRIPT_READY:meeting_1',
    userId: 'user_1',
    organizationId: 'org_1',
    notificationType: 'TRANSCRIPT_READY' as const,
    category: 'MEETING_SUMMARY',
    title: 'Weekly sync',
    description: 'Ready to review.',
  };

  beforeEach(async () => {
    jest.clearAllMocks();
    sendMock.mockResolvedValue({ data: { id: 'resend_msg_1' }, error: null });

    insertValuesMock = jest.fn().mockReturnValue({
      returning: jest.fn().mockResolvedValue([{ id: 'log_1' }]),
    });
    updateSetMock = jest.fn().mockReturnValue({ where: jest.fn().mockResolvedValue(undefined) });

    const usersRow = { email: 'user@example.com', name: 'Test User' };
    const db = {
      insert: jest.fn().mockReturnValue({ values: insertValuesMock }),
      update: jest.fn().mockReturnValue({ set: updateSetMock }),
      select: jest.fn().mockReturnValue({
        from: jest.fn().mockReturnValue({
          where: jest.fn().mockReturnValue({ limit: jest.fn().mockResolvedValue([usersRow]) }),
        }),
      }),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        EmailSenderWorker,
        {
          provide: ConfigService,
          useValue: {
            get: jest.fn((key: string) => {
              if (key === 'RESEND_API_KEY') return 're_test';
              if (key === 'EMAIL_FROM_ADDRESS') return 'notifications@collabute.com';
              if (key === 'EMAIL_PREFERENCE_TOKEN_SECRET') return 'a'.repeat(32);
              if (key === 'BACKEND_URL') return 'https://gateway.collabute.com';
              return undefined;
            }),
          },
        },
        { provide: DrizzleService, useValue: { db } },
      ],
    }).compile();

    worker = module.get(EmailSenderWorker);
  });

  it('claims a dedupe slot and returns the new log id', async () => {
    const result = await worker.claimDedupeSlot(baseNotificationData);
    expect(result).toEqual({ claimed: true, logId: 'log_1' });
  });

  it('returns claimed:false when the dedupe key already exists', async () => {
    insertValuesMock.mockReturnValue({
      returning: jest.fn().mockRejectedValue(Object.assign(new Error('duplicate'), { code: '23505' })),
    });

    const result = await worker.claimDedupeSlot(baseNotificationData);
    expect(result).toEqual({ claimed: false });
  });

  it('renders the registered template and sends via Resend, marking the log SENT', async () => {
    await worker.renderAndSend(baseNotificationData, 'log_1');

    expect(sendMock).toHaveBeenCalledWith(
      expect.objectContaining({
        from: 'notifications@collabute.com',
        to: 'user@example.com',
        subject: expect.stringContaining('Weekly sync'),
      }),
    );
    expect(updateSetMock).toHaveBeenCalledWith(
      expect.objectContaining({ status: 'SENT', resendMessageId: 'resend_msg_1' }),
    );
  });

  it('renders the digest template when kind is digest', async () => {
    await worker.renderAndSend(
      {
        kind: 'digest',
        dedupeKey: 'digest:user_1:TICKET_UPDATE:2026070510',
        userId: 'user_1',
        organizationId: 'org_1',
        category: 'TICKET_UPDATE',
        title: '2 ticket updates',
        items: [{ title: 'Task A moved to Done' }],
      },
      'log_1',
    );

    expect(sendMock).toHaveBeenCalledWith(expect.objectContaining({ subject: '2 ticket updates' }));
  });

  it('throws when Resend returns an error, without marking the log (Inngest retries the step)', async () => {
    sendMock.mockResolvedValue({ data: null, error: { message: 'rate limited' } });

    await expect(worker.renderAndSend(baseNotificationData, 'log_1')).rejects.toThrow('rate limited');
    expect(updateSetMock).not.toHaveBeenCalled();
  });

  it('marks the log FAILED for a permanently missing recipient, without throwing', async () => {
    const db = {
      insert: jest.fn(),
      update: jest.fn().mockReturnValue({ set: updateSetMock }),
      select: jest.fn().mockReturnValue({
        from: jest.fn().mockReturnValue({
          where: jest.fn().mockReturnValue({ limit: jest.fn().mockResolvedValue([]) }),
        }),
      }),
    };
    const module = await Test.createTestingModule({
      providers: [
        EmailSenderWorker,
        {
          provide: ConfigService,
          useValue: { get: jest.fn(() => 'a'.repeat(32)) },
        },
        { provide: DrizzleService, useValue: { db } },
      ],
    }).compile();
    const noRecipientWorker = module.get(EmailSenderWorker);

    await noRecipientWorker.renderAndSend(baseNotificationData, 'log_1');

    expect(updateSetMock).toHaveBeenCalledWith(
      expect.objectContaining({ status: 'FAILED', error: 'Recipient user not found' }),
    );
  });

  it('markSendFailed updates the log row found by dedupeKey', async () => {
    await worker.markSendFailed('notification:user_1:TRANSCRIPT_READY:meeting_1', 'exhausted retries');
    expect(updateSetMock).toHaveBeenCalledWith(
      expect.objectContaining({ status: 'FAILED', error: 'exhausted retries' }),
    );
  });
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `pnpm test -- src/core/email/email-sender.worker.spec.ts`
Expected: FAIL — module doesn't exist.

- [ ] **Step 3: Implement**

`src/core/email/email-sender.worker.ts`:

```ts
import { Injectable, Logger } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import { Resend } from 'resend';
import type { ReactElement } from 'react';
import { ConfigService } from '@/core/config/config.service';
import { DrizzleService } from '@/database/drizzle.service';
import { emailLog, users, type UserNotificationType } from '@/database/schema';
import { signPreferenceToken } from './preference-token';
import { EMAIL_TEMPLATES } from './email-templates.registry';
import { DigestEmail } from './templates/digest-email';

const PG_UNIQUE_VIOLATION = '23505';

export interface EmailSendEventData {
  kind: 'notification' | 'digest';
  dedupeKey: string;
  userId: string;
  organizationId?: string;
  notificationType?: UserNotificationType;
  category?: string;
  title: string;
  description?: string;
  actionUrl?: string;
  sourceId?: string;
  items?: { title: string; description?: string | null }[];
}

@Injectable()
export class EmailSenderWorker {
  private readonly logger = new Logger(EmailSenderWorker.name);
  private readonly resend: Resend | null;
  private readonly fromAddress: string;

  constructor(
    private readonly configService: ConfigService,
    private readonly drizzle: DrizzleService,
  ) {
    const apiKey = this.configService.get('RESEND_API_KEY')?.trim();
    this.resend = apiKey ? new Resend(apiKey) : null;
    this.fromAddress = this.configService.get('EMAIL_FROM_ADDRESS');
  }

  async claimDedupeSlot(data: EmailSendEventData): Promise<{ claimed: boolean; logId?: string }> {
    try {
      const [row] = await this.drizzle.db
        .insert(emailLog)
        .values({
          userId: data.userId,
          organizationId: data.organizationId,
          dedupeKey: data.dedupeKey,
          notificationType: data.notificationType,
          category: data.category,
          status: 'PENDING',
        })
        .returning();

      return row ? { claimed: true, logId: row.id } : { claimed: false };
    } catch (err) {
      if (this.isUniqueViolation(err)) return { claimed: false };
      throw err;
    }
  }

  async renderAndSend(data: EmailSendEventData, logId: string): Promise<void> {
    if (!this.resend) {
      this.logger.warn('Email send skipped: RESEND_API_KEY not configured');
      return;
    }

    const recipient = await this.resolveRecipient(data.userId);
    if (!recipient) {
      await this.updateLog(logId, 'FAILED', { error: 'Recipient user not found' });
      return;
    }

    const preferenceUrl = await this.buildPreferenceUrl(data.userId);
    const { subject, react } = this.buildEmail(data, preferenceUrl);

    const { data: sendData, error } = await this.resend.emails.send({
      from: this.fromAddress,
      to: recipient.email,
      subject,
      react,
    });

    if (error) {
      // Do NOT mark the log here — leave it PENDING and throw, so the
      // Inngest step retries. `markSendFailed` (called from the workflow's
      // onFailure hook once retries are exhausted) is the only place that
      // writes a final FAILED status, so the row doesn't bounce between
      // states across retry attempts.
      throw new Error(error.message);
    }

    await this.updateLog(logId, 'SENT', { resendMessageId: sendData?.id });
  }

  async markSendFailed(dedupeKey: string, errorMessage: string): Promise<void> {
    await this.drizzle.db
      .update(emailLog)
      .set({ status: 'FAILED', error: errorMessage })
      .where(eq(emailLog.dedupeKey, dedupeKey));
  }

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

    return template(
      {
        userId: data.userId,
        organizationId: data.organizationId,
        type: data.notificationType!,
        category: data.category,
        title: data.title,
        description: data.description,
        actionUrl: data.actionUrl,
        sourceId: data.sourceId,
      },
      preferenceUrl,
    );
  }

  private async buildPreferenceUrl(userId: string): Promise<string> {
    const secret = this.configService.get('EMAIL_PREFERENCE_TOKEN_SECRET');
    if (!secret) {
      throw new Error('EMAIL_PREFERENCE_TOKEN_SECRET is not configured');
    }
    const token = await signPreferenceToken(userId, secret);
    return `${this.configService.get('BACKEND_URL')}/email-preferences?token=${token}`;
  }

  private async resolveRecipient(
    userId: string,
  ): Promise<{ email: string; name: string | null } | null> {
    const [row] = await this.drizzle.db
      .select({ email: users.email, name: users.name })
      .from(users)
      .where(eq(users.id, userId))
      .limit(1);

    return row ?? null;
  }

  private async updateLog(
    logId: string,
    status: 'SENT' | 'FAILED',
    extra: { resendMessageId?: string; error?: string },
  ): Promise<void> {
    await this.drizzle.db
      .update(emailLog)
      .set({ status, ...extra })
      .where(eq(emailLog.id, logId));
  }

  private isUniqueViolation(error: unknown): boolean {
    let current: unknown = error;
    while (current) {
      const err = current as { code?: string; cause?: unknown };
      if (err.code === PG_UNIQUE_VIOLATION) return true;
      current = err.cause;
    }
    return false;
  }
}
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `pnpm test -- src/core/email/email-sender.worker.spec.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/core/email/email-sender.worker.ts src/core/email/email-sender.worker.spec.ts
git commit -m "feat(email): add EmailSenderWorker (dedupe, render, send, log)"
```

---

### Task 8: Fix gateway's Inngest serving + add the `notification/email.send` workflow

**Files:**
- Create: `src/jobs/inngest/workflows/email-send.workflow.ts`
- Test: `src/jobs/inngest/workflows/email-send.workflow.spec.ts`
- Create: `src/jobs/inngest/inngest.controller.ts`
- Modify: `src/jobs/inngest/inngest.module.ts`
- Modify: `src/edge/routing/config/routes.json`

**Interfaces:**
- Consumes: `EmailSenderWorker` (Task 7).
- Produces: the Inngest function `notification-email-send` (event trigger `notification/email.send`), and a real HTTP endpoint at `POST/PUT/GET /api/inngest` inside `collabute-gateway` itself — consumed by `EmailService.sendForNotification`/`sendDigestEmail` (Task 9), which emit onto this same event name.

- [ ] **Step 1: Write the failing workflow test**

`src/jobs/inngest/workflows/email-send.workflow.spec.ts`:

```ts
import { createEmailSendWorkflow } from './email-send.workflow';

describe('createEmailSendWorkflow', () => {
  function makeStep(claimResult: { claimed: boolean; logId?: string }) {
    return {
      run: jest.fn(async (_name: string, fn: () => Promise<unknown>) => fn()),
    };
  }

  it('skips sending when the dedupe slot was not claimed', async () => {
    const sender = {
      claimDedupeSlot: jest.fn().mockResolvedValue({ claimed: false }),
      renderAndSend: jest.fn(),
      markSendFailed: jest.fn(),
    };
    const fn = createEmailSendWorkflow({ sender: sender as never });
    const step = { run: jest.fn(async (_name: string, cb: () => Promise<unknown>) => cb()) };

    const eventData = {
      kind: 'notification',
      dedupeKey: 'notification:user_1:TRANSCRIPT_READY:meeting_1',
      userId: 'user_1',
      title: 'Weekly sync',
    };

    await (fn as unknown as { fn: (args: unknown) => Promise<unknown> }).fn({
      event: { name: 'notification/email.send', data: eventData },
      step,
    });

    expect(sender.claimDedupeSlot).toHaveBeenCalledWith(eventData);
    expect(sender.renderAndSend).not.toHaveBeenCalled();
  });

  it('sends when the dedupe slot was claimed', async () => {
    const sender = {
      claimDedupeSlot: jest.fn().mockResolvedValue({ claimed: true, logId: 'log_1' }),
      renderAndSend: jest.fn().mockResolvedValue(undefined),
      markSendFailed: jest.fn(),
    };
    const fn = createEmailSendWorkflow({ sender: sender as never });
    const step = { run: jest.fn(async (_name: string, cb: () => Promise<unknown>) => cb()) };

    const eventData = {
      kind: 'notification',
      dedupeKey: 'notification:user_1:TRANSCRIPT_READY:meeting_1',
      userId: 'user_1',
      title: 'Weekly sync',
    };

    await (fn as unknown as { fn: (args: unknown) => Promise<unknown> }).fn({
      event: { name: 'notification/email.send', data: eventData },
      step,
    });

    expect(sender.renderAndSend).toHaveBeenCalledWith(eventData, 'log_1');
  });

  it('marks the log failed via onFailure once retries are exhausted', async () => {
    const sender = {
      claimDedupeSlot: jest.fn(),
      renderAndSend: jest.fn(),
      markSendFailed: jest.fn().mockResolvedValue(undefined),
    };
    const fn = createEmailSendWorkflow({ sender: sender as never });

    const eventData = {
      kind: 'notification',
      dedupeKey: 'notification:user_1:TRANSCRIPT_READY:meeting_1',
      userId: 'user_1',
      title: 'Weekly sync',
    };

    // Inngest's real onFailure payload shape: event.data.event is the
    // ORIGINAL {name, data} event that triggered the function.
    await (fn as unknown as {
      onFailure: (args: {
        event: { data: { event: { name: string; data: typeof eventData } } };
        error: Error;
      }) => Promise<unknown>;
    }).onFailure({
      event: { data: { event: { name: 'notification/email.send', data: eventData } } },
      error: new Error('rate limited'),
    });

    expect(sender.markSendFailed).toHaveBeenCalledWith(eventData.dedupeKey, 'rate limited');
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm test -- src/jobs/inngest/workflows/email-send.workflow.spec.ts`
Expected: FAIL — module doesn't exist.

- [ ] **Step 3: Implement the workflow**

`src/jobs/inngest/workflows/email-send.workflow.ts`:

```ts
import type { FailureEventArgs } from 'inngest';
import { inngest } from '../inngest.client';
import type { EmailSenderWorker, EmailSendEventData } from '@/core/email/email-sender.worker';

export interface EmailSendWorkflowDependencies {
  sender: EmailSenderWorker;
}

type EmailSendEvent = { name: 'notification/email.send'; data: EmailSendEventData };

export function createEmailSendWorkflow(deps: EmailSendWorkflowDependencies) {
  return inngest.createFunction(
    {
      id: 'notification-email-send',
      name: 'Send Notification Email',
      retries: 3,
      onFailure: async ({ event, error }: FailureEventArgs<EmailSendEvent>) => {
        // Inngest's failure payload nests the ORIGINAL triggering event two
        // levels deep: `event` here is the internal FunctionFailed payload,
        // whose `data.event` is the original `{name, data}` we sent.
        await deps.sender.markSendFailed(event.data.event.data.dedupeKey, error.message);
      },
    },
    { event: 'notification/email.send' },
    async ({
      event,
      step,
    }: {
      event: EmailSendEvent;
      step: { run: <T>(name: string, fn: () => Promise<T>) => Promise<T> };
    }) => {
      const claim = await step.run('claim-dedupe-slot', () => deps.sender.claimDedupeSlot(event.data));

      if (!claim.claimed || !claim.logId) {
        return { skipped: true };
      }

      await step.run('send-email', () => deps.sender.renderAndSend(event.data, claim.logId!));

      return { sent: true };
    },
  );
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm test -- src/jobs/inngest/workflows/email-send.workflow.spec.ts`
Expected: PASS. If a TypeScript error surfaces about the `onFailure` event shape, fix the type per the installed SDK (check `node_modules/inngest/dist/types.d.ts` for the `FailureEventArgs` shape) and re-run.

- [ ] **Step 5: Create the local Inngest-serving controller**

`src/jobs/inngest/inngest.controller.ts`:

```ts
import { Controller, All, Req, Res, Logger } from '@nestjs/common';
import { serve } from 'inngest/express';
import type { Request, Response, RequestHandler } from 'express';
import { Public } from '@/core/common/decorators/public.decorator';
import { inngest } from './inngest.client';
import { EmailSenderWorker } from '@/core/email/email-sender.worker';
import { createEmailSendWorkflow } from './workflows/email-send.workflow';

@Controller('api/inngest')
export class InngestController {
  private readonly logger = new Logger(InngestController.name);
  private readonly handler: RequestHandler;

  constructor(sender: EmailSenderWorker) {
    this.handler = serve({
      client: inngest,
      functions: [
        createEmailSendWorkflow({ sender }),
        // Gateway also defines feedback-processing / recommendation-generation /
        // integration-sync / webhook-lifecycle functions in `./inngest.functions.ts`,
        // but those need their own service dependencies wired in — out of scope
        // for email notifications. Add `...createInngestFunctions(deps)` here
        // once that's done separately.
      ],
    });
  }

  @Public()
  @All()
  async handleInngest(@Req() req: Request, @Res() res: Response): Promise<void> {
    this.logger.debug(`Inngest ${req.method} request received`);
    await this.handler(req, res);
  }
}
```

- [ ] **Step 6: Register the controller and `EmailSenderWorker` in `InngestModule`**

`src/jobs/inngest/inngest.module.ts`:

```ts
import { Module } from '@nestjs/common';
import { InngestController } from './inngest.controller';
import { InngestService } from './inngest.service';
import { EmailSenderWorker } from '@/core/email/email-sender.worker';

@Module({
  controllers: [InngestController],
  providers: [InngestService, EmailSenderWorker],
  exports: [InngestService],
})
export class InngestModule {}
```

`EmailSenderWorker`'s own dependencies (`ConfigService`, `DrizzleService`) are both `@Global()`-exported modules already, so no further imports are needed here.

- [ ] **Step 7: Remove the misleading `/api/inngest` webhook proxy fallback in `routes.json`**

In `src/edge/routing/config/routes.json`, `/api/inngest` is currently only reachable by silently falling through to the hardcoded "default to meeting service" branch in `StaticRouteRegistryService.getRouteMatch()` — it has no real entry in the `routes` array. Once `InngestController` is registered (Step 6) and `InngestModule` is imported into `app.module.ts` before `GatewayModule` (Step 8), Express's first-match-wins ordering means this path is never reached again. Remove the now-dead `"/api/inngest": "webhook"` line from the `specialHandlers` object so a future accidental de-registration of the controller fails loudly (a clean 404 from the catch-all) instead of silently resuming the broken proxy-to-meeting-service behavior. Leave `/api/inngest` in the `publicRoutes` array unchanged (still needed so the global `AuthGuard` treats the new local route as public).

- [ ] **Step 8: Register `InngestModule` before `GatewayModule` in `app.module.ts`**

Check `src/app.module.ts` — if `InngestModule` is not already imported (it may already be imported by `feedback.module.ts`/`linear.module.ts`/`jira.module.ts` transitively, but `AppModule`'s own top-level `imports` array is what determines Express registration order against the catch-all). Add it explicitly, anywhere before the `GatewayModule` entry:

```ts
import { InngestModule } from './jobs/inngest/inngest.module';
```

```ts
    InngestModule, // Serves gateway's own Inngest functions at /api/inngest
```

- [ ] **Step 9: Run the full test suite and build**

Run: `pnpm test`
Expected: PASS.

Run: `pnpm run build`
Expected: exits 0.

- [ ] **Step 10: Commit**

```bash
git add src/jobs/inngest/workflows/email-send.workflow.ts src/jobs/inngest/workflows/email-send.workflow.spec.ts src/jobs/inngest/inngest.controller.ts src/jobs/inngest/inngest.module.ts src/edge/routing/config/routes.json src/app.module.ts
git commit -m "fix(inngest): serve gateway's own Inngest functions locally at /api/inngest"
```

---

### Task 9: `EmailService` — thin event-emitting dispatcher

**Files:**
- Create: `src/core/email/email.service.ts`
- Create: `src/core/email/email.module.ts`
- Test: `src/core/email/email.service.spec.ts`

**Interfaces:**
- Consumes: `InngestService.send()` (existing, `@/jobs/inngest/inngest.service`), `EMAIL_TEMPLATES` (Task 6, used only for a cheap early-exit check).
- Produces: `EmailService.sendForNotification(input: CreateNotificationInput): Promise<void>`, `EmailService.sendDigestEmail(input): Promise<void>` — consumed by `InboxService.create()` and `NotificationDigestService` (Task 10).

- [ ] **Step 1: Write the failing tests**

`src/core/email/email.service.spec.ts`:

```ts
import { Test, TestingModule } from '@nestjs/testing';
import { InngestService } from '@/jobs/inngest/inngest.service';
import { EmailService } from './email.service';

describe('EmailService', () => {
  let service: EmailService;
  let sendMock: jest.Mock;

  beforeEach(async () => {
    sendMock = jest.fn().mockResolvedValue(undefined);

    const module: TestingModule = await Test.createTestingModule({
      providers: [EmailService, { provide: InngestService, useValue: { send: sendMock } }],
    }).compile();

    service = module.get(EmailService);
  });

  it('emits a notification/email.send event for a notification type with a registered template', async () => {
    await service.sendForNotification({
      userId: 'user_1',
      organizationId: 'org_1',
      type: 'TRANSCRIPT_READY',
      category: 'MEETING_SUMMARY',
      title: 'Weekly sync',
      description: 'Ready to review.',
      sourceId: 'meeting_1',
    });

    expect(sendMock).toHaveBeenCalledWith({
      name: 'notification/email.send',
      data: expect.objectContaining({
        kind: 'notification',
        dedupeKey: 'notification:user_1:TRANSCRIPT_READY:meeting_1',
        userId: 'user_1',
        notificationType: 'TRANSCRIPT_READY',
        title: 'Weekly sync',
      }),
    });
  });

  it('does not emit an event for a notification type with no registered template', async () => {
    await service.sendForNotification({
      userId: 'user_1',
      organizationId: 'org_1',
      type: 'TASK_UPDATED',
      category: 'TICKET_UPDATE',
      title: 'Task moved',
    });

    expect(sendMock).not.toHaveBeenCalled();
  });

  it('emits a digest event with an hour-bucketed dedupe key', async () => {
    await service.sendDigestEmail({
      userId: 'user_1',
      organizationId: 'org_1',
      category: 'TICKET_UPDATE',
      title: '2 ticket updates',
      items: [{ title: 'Task A moved to Done' }],
    });

    expect(sendMock).toHaveBeenCalledWith({
      name: 'notification/email.send',
      data: expect.objectContaining({
        kind: 'digest',
        userId: 'user_1',
        category: 'TICKET_UPDATE',
        title: '2 ticket updates',
      }),
    });
  });
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `pnpm test -- src/core/email/email.service.spec.ts`
Expected: FAIL — module doesn't exist.

- [ ] **Step 3: Implement `EmailService`**

`src/core/email/email.service.ts`:

```ts
import { Injectable } from '@nestjs/common';
import { InngestService } from '@/jobs/inngest/inngest.service';
import type { CreateNotificationInput } from '@/product/inbox/inbox.types';
import { EMAIL_TEMPLATES } from './email-templates.registry';

const EMAIL_SEND_EVENT = 'notification/email.send';

@Injectable()
export class EmailService {
  constructor(private readonly inngestService: InngestService) {}

  async sendForNotification(input: CreateNotificationInput): Promise<void> {
    if (!EMAIL_TEMPLATES[input.type]) return;

    await this.inngestService.send({
      name: EMAIL_SEND_EVENT,
      data: {
        kind: 'notification',
        dedupeKey: `notification:${input.userId}:${input.type}:${input.sourceId ?? input.title}`,
        userId: input.userId,
        organizationId: input.organizationId,
        notificationType: input.type,
        category: input.category,
        title: input.title,
        description: input.description,
        actionUrl: input.actionUrl,
        sourceId: input.sourceId,
      },
    });
  }

  async sendDigestEmail(input: {
    userId: string;
    organizationId: string;
    category: string;
    title: string;
    items: { title: string; description?: string | null }[];
  }): Promise<void> {
    const hourBucket = new Date().toISOString().slice(0, 13);

    await this.inngestService.send({
      name: EMAIL_SEND_EVENT,
      data: {
        kind: 'digest',
        dedupeKey: `digest:${input.userId}:${input.category}:${hourBucket}`,
        userId: input.userId,
        organizationId: input.organizationId,
        category: input.category,
        title: input.title,
        items: input.items,
      },
    });
  }
}
```

- [ ] **Step 4: Create `EmailModule`**

`src/core/email/email.module.ts`:

```ts
import { Module } from '@nestjs/common';
import { InngestModule } from '@/jobs/inngest/inngest.module';
import { EmailService } from './email.service';

@Module({
  imports: [InngestModule],
  providers: [EmailService],
  exports: [EmailService],
})
export class EmailModule {}
```

This import direction is one-way only (`EmailModule → InngestModule`) — `InngestModule` (Task 8) never imports `EmailModule` back, so there is no circular dependency to resolve.

- [ ] **Step 5: Run tests to verify they pass**

Run: `pnpm test -- src/core/email/email.service.spec.ts`
Expected: PASS.

- [ ] **Step 6: Register `EmailModule` in `AppModule`**

In `src/app.module.ts`:

```ts
import { EmailModule } from './core/email/email.module';
```

```ts
    EmailModule, // Transactional email sending (Resend, via Inngest)
```

- [ ] **Step 7: Run the full test suite**

Run: `pnpm test`
Expected: PASS.

- [ ] **Step 8: Commit**

```bash
git add src/core/email/email.service.ts src/core/email/email.module.ts src/core/email/email.service.spec.ts src/app.module.ts
git commit -m "feat(email): add EmailService thin dispatcher (emits notification/email.send)"
```

---

### Task 10: Wire `EmailService` into `InboxService` and the hourly digest

**Files:**
- Modify: `src/product/inbox/inbox.service.ts`
- Modify: `src/product/inbox/inbox.module.ts`
- Modify: `src/product/inbox/notification-digest.service.ts`
- Test: `src/product/inbox/inbox.service.spec.ts` (new)
- Test: `src/product/inbox/notification-digest.service.spec.ts` (new)

**Interfaces:**
- Consumes: `EmailService.sendForNotification`/`sendDigestEmail` (Task 9).

- [ ] **Step 1: Write the failing `InboxService` integration test**

`src/product/inbox/inbox.service.spec.ts` (correctly-`.spec.ts`-named replacement pattern for the dead `notification.test.ts` — do not delete that file in this task, out of scope here):

```ts
import { InboxService } from './inbox.service';

describe('InboxService.create — email dispatch', () => {
  function makeInsertDb(returning: unknown[] = [{ id: 'notif_1' }]) {
    return {
      insert: jest.fn().mockReturnValue({
        values: jest.fn().mockReturnValue({ returning: jest.fn().mockResolvedValue(returning) }),
      }),
    };
  }

  it('calls emailService.sendForNotification after an IMMEDIATE notification is created', async () => {
    const db = makeInsertDb();
    const sendForNotification = jest.fn().mockResolvedValue(undefined);

    const service = new InboxService(
      { db } as never,
      { getDeliveryMode: async () => 'IMMEDIATE' } as never,
      undefined,
      { sendForNotification } as never,
    );

    await service.create({
      userId: 'user_1',
      organizationId: 'org_1',
      type: 'TRANSCRIPT_READY',
      category: 'MEETING_SUMMARY',
      title: 'Weekly sync',
    });

    expect(sendForNotification).toHaveBeenCalledWith(
      expect.objectContaining({ userId: 'user_1', type: 'TRANSCRIPT_READY' }),
    );
  });

  it('does not call emailService when delivery mode is OFF', async () => {
    const db = makeInsertDb();
    const sendForNotification = jest.fn();

    const service = new InboxService(
      { db } as never,
      { getDeliveryMode: async () => 'OFF' } as never,
      undefined,
      { sendForNotification } as never,
    );

    await service.create({
      userId: 'user_1',
      organizationId: 'org_1',
      type: 'TRANSCRIPT_READY',
      category: 'MEETING_SUMMARY',
      title: 'Weekly sync',
    });

    expect(sendForNotification).not.toHaveBeenCalled();
  });
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `pnpm test -- src/product/inbox/inbox.service.spec.ts`
Expected: FAIL — constructor doesn't accept a 4th argument yet.

- [ ] **Step 3: Wire `EmailService` into `InboxService.create()`**

In `src/product/inbox/inbox.service.ts`, add the import:

```ts
import { EmailService } from '@/core/email/email.service';
```

Change the constructor:

```ts
  constructor(
    private readonly drizzle: DrizzleService,
    private readonly preferences: NotificationPreferencesService,
    @Optional() private readonly pushProducer?: PushProducerService,
    @Optional() private readonly emailService?: EmailService,
  ) {}
```

In `create()`, immediately after the existing `this.fanOutPush(...)` fire-and-forget call, before `return { notification: formatNotificationResponse(notification) };`, add:

```ts
      this.emailService?.sendForNotification(input).catch((err) => {
        this.logger.error(
          `Email send failed for notification ${notification.id}: ${(err as Error).message}`,
        );
      });
```

- [ ] **Step 4: Wire `EmailModule` into `InboxModule`**

`src/product/inbox/inbox.module.ts`:

```ts
import { Module } from '@nestjs/common';
import { InboxController } from './inbox.controller';
import { InboxService } from './inbox.service';
import { PushProducerModule } from '@/product/push-producer/push-producer.module';
import { NotificationPreferencesController } from './notification-preferences.controller';
import { NotificationPreferencesService } from './notification-preferences.service';
import { NotificationDigestService } from './notification-digest.service';
import { EmailModule } from '@/core/email/email.module';

@Module({
  imports: [PushProducerModule, EmailModule],
  controllers: [InboxController, NotificationPreferencesController],
  providers: [InboxService, NotificationPreferencesService, NotificationDigestService],
  exports: [InboxService, NotificationPreferencesService],
})
export class InboxModule {}
```

- [ ] **Step 5: Run to verify it passes**

Run: `pnpm test -- src/product/inbox/inbox.service.spec.ts`
Expected: PASS.

- [ ] **Step 6: Write the failing `NotificationDigestService` integration test**

`src/product/inbox/notification-digest.service.spec.ts`:

```ts
import { NotificationDigestService } from './notification-digest.service';

describe('NotificationDigestService — email digest', () => {
  it('sends a digest email after delivering the in-app digest notification', async () => {
    const items = [
      {
        id: 'q1',
        userId: 'user_1',
        organizationId: 'org_1',
        category: 'TICKET_UPDATE',
        type: 'TASK_UPDATED',
        title: 'Task A moved to Done',
        description: null,
        sourceType: null,
        sourceId: null,
        actionUrl: null,
        metadata: null,
        queuedAt: new Date(),
        deliveredAt: null,
      },
    ];

    const db = {
      select: jest.fn().mockReturnValue({ from: jest.fn().mockReturnValue({ where: jest.fn().mockResolvedValue(items) }) }),
      update: jest.fn().mockReturnValue({ set: jest.fn().mockReturnValue({ where: jest.fn().mockResolvedValue(undefined) }) }),
    };

    const inboxService = {
      createImmediateDigestNotification: jest.fn().mockResolvedValue({ id: 'notif_1' }),
    };

    const emailService = { sendDigestEmail: jest.fn().mockResolvedValue(undefined) };

    const service = new NotificationDigestService(
      { db } as never,
      inboxService as never,
      emailService as never,
    );

    await service.deliverHourlyDigests();

    expect(emailService.sendDigestEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 'user_1',
        organizationId: 'org_1',
        category: 'TICKET_UPDATE',
      }),
    );
  });
});
```

- [ ] **Step 7: Run to verify it fails**

Run: `pnpm test -- src/product/inbox/notification-digest.service.spec.ts`
Expected: FAIL — constructor doesn't accept a 3rd argument yet.

- [ ] **Step 8: Wire `EmailService` into `NotificationDigestService`**

In `src/product/inbox/notification-digest.service.ts`, add the import:

```ts
import { EmailService } from '@/core/email/email.service';
```

Change the constructor:

```ts
  constructor(
    private readonly drizzle: DrizzleService,
    private readonly inboxService: InboxService,
    private readonly emailService: EmailService,
  ) {}
```

In `deliverGroup()`, right after the existing `if (!notification) return;` line, before the `notificationDigestQueue` update, add:

```ts
    await this.emailService.sendDigestEmail({
      userId: first.userId,
      organizationId: first.organizationId,
      category: first.category,
      title,
      items: items.map((item) => ({ title: item.title, description: item.description })),
    }).catch((err) => {
      this.logger.error(`Digest email failed for user ${first.userId}: ${(err as Error).message}`);
    });
```

- [ ] **Step 9: Run to verify it passes**

Run: `pnpm test -- src/product/inbox/notification-digest.service.spec.ts`
Expected: PASS.

- [ ] **Step 10: Run the full test suite**

Run: `pnpm test`
Expected: PASS.

- [ ] **Step 11: Commit**

```bash
git add src/product/inbox/inbox.service.ts src/product/inbox/inbox.module.ts src/product/inbox/notification-digest.service.ts src/product/inbox/inbox.service.spec.ts src/product/inbox/notification-digest.service.spec.ts
git commit -m "feat(email): wire EmailService into InboxService and the hourly digest"
```

---

### Task 11: Preference-center page

**Files:**
- Create: `src/core/email/preference.controller.ts`
- Test: `src/core/email/preference.controller.spec.ts`
- Modify: `src/product/inbox/inbox.module.ts`

**Interfaces:**
- Consumes: `verifyPreferenceToken` (Task 4), `NotificationPreferencesService.list`/`.update` (existing, `@/product/inbox/notification-preferences.service`), `ConfigService.get('EMAIL_PREFERENCE_TOKEN_SECRET')`.
- Produces: `GET /email-preferences?token=...` and `POST /email-preferences`, both `@Public()`.

- [ ] **Step 1: Write the failing controller test**

`src/core/email/preference.controller.spec.ts`:

```ts
import { PreferenceController } from './preference.controller';
import { signPreferenceToken } from './preference-token';

const SECRET = 'a'.repeat(32);

describe('PreferenceController', () => {
  function makeController(listResult = { preferences: [{ category: 'MEETING_SUMMARY', deliveryMode: 'IMMEDIATE', updatedAt: null }] }) {
    const preferences = {
      list: jest.fn().mockResolvedValue(listResult),
      update: jest.fn().mockResolvedValue(listResult),
    };
    const configService = { get: jest.fn(() => SECRET) };
    const controller = new PreferenceController(preferences as never, configService as never);
    return { controller, preferences };
  }

  it('renders the preferences page for a valid token', async () => {
    const { controller } = makeController();
    const token = await signPreferenceToken('user_1', SECRET);
    const res = { type: jest.fn().mockReturnThis(), send: jest.fn() };

    await controller.getPreferences(token, res as never);

    expect(res.send).toHaveBeenCalledWith(expect.stringContaining('MEETING_SUMMARY'));
  });

  it('renders an error page for an invalid token', async () => {
    const { controller } = makeController();
    const res = { type: jest.fn().mockReturnThis(), send: jest.fn(), status: jest.fn().mockReturnThis() };

    await controller.getPreferences('garbage-token', res as never);

    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.send).toHaveBeenCalledWith(expect.stringContaining('invalid'));
  });

  it('updates preferences on POST with a valid token', async () => {
    const { controller, preferences } = makeController();
    const token = await signPreferenceToken('user_1', SECRET);
    const res = { type: jest.fn().mockReturnThis(), send: jest.fn() };

    await controller.updatePreferences(
      { token, updates: [{ category: 'MEETING_SUMMARY', deliveryMode: 'OFF' }] },
      res as never,
    );

    expect(preferences.update).toHaveBeenCalledWith('user_1', [
      { category: 'MEETING_SUMMARY', deliveryMode: 'OFF' },
    ]);
    expect(res.send).toHaveBeenCalledWith(expect.stringContaining('Saved'));
  });
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `pnpm test -- src/core/email/preference.controller.spec.ts`
Expected: FAIL — module doesn't exist.

- [ ] **Step 3: Implement `PreferenceController`**

`src/core/email/preference.controller.ts`:

```ts
import { Body, Controller, Get, Post, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import { Public } from '@/core/common/decorators/public.decorator';
import { ConfigService } from '@/core/config/config.service';
import {
  NotificationPreferencesService,
  type NotificationPreferencesResponse,
} from '@/product/inbox/notification-preferences.service';
import type { NotificationCategory, NotificationDeliveryMode } from '@/database/schema';
import { verifyPreferenceToken } from './preference-token';

interface UpdatePreferencesBody {
  token: string;
  updates: { category: NotificationCategory; deliveryMode: NotificationDeliveryMode }[];
}

@Controller('email-preferences')
export class PreferenceController {
  constructor(
    private readonly preferences: NotificationPreferencesService,
    private readonly configService: ConfigService,
  ) {}

  @Get()
  @Public()
  async getPreferences(@Query('token') token: string, @Res() res: Response): Promise<void> {
    const userId = await this.resolveUserId(token, res);
    if (!userId) return;

    const current = await this.preferences.list(userId);
    res.type('html').send(renderPreferencesPage(token, current));
  }

  @Post()
  @Public()
  async updatePreferences(@Body() body: UpdatePreferencesBody, @Res() res: Response): Promise<void> {
    const userId = await this.resolveUserId(body.token, res);
    if (!userId) return;

    const updated = await this.preferences.update(userId, body.updates);
    res.type('html').send(renderPreferencesPage(body.token, updated, 'Saved.'));
  }

  private async resolveUserId(token: string, res: Response): Promise<string | null> {
    const secret = this.configService.get('EMAIL_PREFERENCE_TOKEN_SECRET');
    if (!secret) {
      res.status(500).type('html').send('<p>Preference center is not configured.</p>');
      return null;
    }

    try {
      const { userId } = await verifyPreferenceToken(token, secret);
      return userId;
    } catch {
      res.status(400).type('html').send('<p>This link is invalid or has expired.</p>');
      return null;
    }
  }
}

function renderPreferencesPage(
  token: string,
  data: NotificationPreferencesResponse,
  message?: string,
): string {
  const rows = data.preferences
    .map(
      (pref) => `
        <tr>
          <td>${pref.category}</td>
          <td>
            ${(['IMMEDIATE', 'BATCHED', 'OFF'] as const)
              .map(
                (mode) => `
                  <label>
                    <input type="radio" name="deliveryMode_${pref.category}" value="${mode}" ${
                      pref.deliveryMode === mode ? 'checked' : ''
                    } />
                    ${mode}
                  </label>
                `,
              )
              .join('')}
          </td>
        </tr>`,
    )
    .join('');

  return `
    <html>
      <body>
        <h1>Email preferences</h1>
        ${message ? `<p>${message}</p>` : ''}
        <form method="POST" action="/email-preferences" data-token="${token}">
          <table>${rows}</table>
        </form>
      </body>
    </html>
  `;
}
```

- [ ] **Step 4: Register `PreferenceController` in `InboxModule`**

`PreferenceController` needs `NotificationPreferencesService`, which `InboxModule` already provides. Registering it there (rather than in `EmailModule`, which only exports `EmailService` and imports `InngestModule`) avoids any circular-module risk.

`src/product/inbox/inbox.module.ts`:

```ts
import { PreferenceController } from '@/core/email/preference.controller';
```

```ts
@Module({
  imports: [PushProducerModule, EmailModule],
  controllers: [InboxController, NotificationPreferencesController, PreferenceController],
  providers: [InboxService, NotificationPreferencesService, NotificationDigestService],
  exports: [InboxService, NotificationPreferencesService],
})
export class InboxModule {}
```

- [ ] **Step 5: Run to verify the controller test passes**

Run: `pnpm test -- src/core/email/preference.controller.spec.ts`
Expected: PASS.

- [ ] **Step 6: Run the full test suite and confirm the app still boots**

Run: `pnpm test`
Expected: PASS.

Run: `pnpm run build`
Expected: exits 0.

- [ ] **Step 7: Commit**

```bash
git add src/core/email/preference.controller.ts src/core/email/preference.controller.spec.ts src/product/inbox/inbox.module.ts
git commit -m "feat(email): add public email-preferences page"
```

---

## What this plan intentionally does NOT do (deferred to later phases per the spec's rollout order)

- No content templates for meetings-besides-transcript-ready, tasks, billing, team, or integrations — those are separate plans (Phases 2-5).
- No `sendTransactionalEmail()`-equivalent call sites added in `billing.service.ts` or `team.service.ts` for always-on events — Phase 4.
- No due-date cron, no integration-expiry cron, no new Stripe webhook cases — Phases 3-5.
- No resurrection of gateway's other dormant Inngest functions (feedback/recommendations/integration-sync/webhook-lifecycle) — explicitly out of scope, flagged as a separate pre-existing gap.
- No change to the desktop app's `notifications-settings.tsx` copy — small, deferred to whichever later phase first ships a category change users would notice.
