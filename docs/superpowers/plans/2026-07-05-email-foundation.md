# Email Notifications — Foundation Phase Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build the shared email-sending infrastructure in `collabute-gateway` (Resend wiring, React Email template system, delivery pipeline, dedupe/logging, preference center) and prove it end-to-end with one pilot event (`TRANSCRIPT_READY`), so later phases can add new templates without touching the pipeline.

**Architecture:** `InboxService.create()` and `NotificationDigestService.deliverHourlyDigests()` are the two existing choke points every notification already passes through. Both gain a call into a new `EmailService`, which resolves the recipient, checks a dedupe log, renders a React Email component to HTML (via `@react-email/render`, invoked by the Resend SDK's `react` field), sends via Resend, and logs the outcome. No Inngest — investigation found `collabute-gateway` defines Inngest functions but never runs `serve()` anywhere (unlike the 3 sibling services), so building new functionality on that pattern would inherit an unverified/likely-inert invocation path. Instead this plan uses a small in-process retry (mirroring the existing `withTransientDbRetry` pattern in `notification-digest.service.ts`), which needs no new edge-routing changes. This is a deviation from the original spec's "Inngest function" architecture note — call it out to the user as a discovered constraint, not a silent change.

**Tech Stack:** NestJS, Drizzle ORM (Postgres), Zod (env validation), Jest + ts-jest, Resend SDK (`resend` v6, already a dependency), React + `@react-email/components` + `@react-email/render` (new dependencies), `jose` (already a dependency, used for signed preference-center links).

## Global Constraints

- All new source files use the `@/` path alias (`tsconfig.json` `paths: {"@/*": ["./src/*"]}`), matching every existing file.
- Test files MUST be named `*.spec.ts` (never `*.test.ts` — jest's `testRegex` is `.*\.spec\.ts$` exactly; `notification.test.ts` in this repo is silently never run because of this, confirmed by running jest against it directly).
- Coverage threshold is 80% branches/functions/lines/statements globally (`package.json` `jest.coverageThreshold`) — new files need real test coverage, not just a "should be defined" smoke test.
- Drizzle migrations are generated with `pnpm run db:generate` (never hand-write SQL in `drizzle/`) and applied locally with `pnpm run db:migrate`.
- All commands in this plan run from `/Users/behroozshahabedin/Documents/builds/collabute-gateway` unless stated otherwise.
- Sender address defaults to `notifications@collabute.com` via `EMAIL_FROM_ADDRESS` — this needs a verified domain in the Resend dashboard before any real send in a deployed environment; that's a manual, out-of-code step, not part of this plan.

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
Expected: all previously-passing tests still pass (coverage thresholds may temporarily dip until later tasks add more covered code — that's fine mid-plan, not fine at the end).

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
- Produces: `ConfigService.get('EMAIL_FROM_ADDRESS')` (string, defaults to `notifications@collabute.com`), `ConfigService.get('EMAIL_PREFERENCE_TOKEN_SECRET')` (string, optional, min 32 chars) — consumed by `EmailService` (Task 6) and `preference-token.ts` (Task 4).

- [ ] **Step 1: Write the failing test**

Add to `src/core/config/config.service.spec.ts` (inside the existing `describe('ConfigService', ...)` block, alongside the existing `it('should load configuration from environment', ...)` test):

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
Expected: FAIL — `EMAIL_FROM_ADDRESS`/`EMAIL_PREFERENCE_TOKEN_SECRET` don't exist in the schema yet, so the default-value test gets `undefined` and the too-short test doesn't throw.

- [ ] **Step 3: Add the two fields to the Zod schema**

In `src/core/config/config.types.ts`, add near the existing Resend block (the file already has `RESEND_API_KEY: z.string().min(1).optional(),` etc.):

```ts
  // Transactional email (Resend send + preference-center links)
  EMAIL_FROM_ADDRESS: z.string().min(1).default('notifications@collabute.com'),
  EMAIL_PREFERENCE_TOKEN_SECRET: z.string().min(32).optional(),
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `pnpm test -- src/core/config/config.service.spec.ts`
Expected: PASS.

- [ ] **Step 5: Document the new vars in `.env.example`**

Add near the existing `RESEND_API_KEY` line in `.env.example`:

```
# Transactional email (Resend)
EMAIL_FROM_ADDRESS=notifications@collabute.com
EMAIL_PREFERENCE_TOKEN_SECRET=
```

- [ ] **Step 6: Commit**

```bash
git add src/core/config/config.types.ts src/core/config/config.service.spec.ts .env.example
git commit -m "feat(email): add EMAIL_FROM_ADDRESS and EMAIL_PREFERENCE_TOKEN_SECRET config"
```

---

### Task 3: `email_log` schema + migration

**Files:**
- Modify: `src/database/schema/enums.ts`
- Create: `src/database/schema/email-log.ts`
- Modify: `src/database/schema/index.ts`
- Test: `src/database/schema/email-log.spec.ts`

**Interfaces:**
- Produces: `emailLog` Drizzle table, `EmailLogStatus` type (`'PENDING' | 'SENT' | 'FAILED'`), `EmailLog` inferred select type — consumed by `EmailService` (Task 6).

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

Add one line to `src/database/schema/index.ts` (alongside the other `export * from './...'` lines):

```ts
export * from './email-log';
```

- [ ] **Step 6: Run test to verify it passes**

Run: `pnpm test -- src/database/schema/email-log.spec.ts`
Expected: PASS.

- [ ] **Step 7: Generate the migration**

```bash
pnpm run db:generate
```

Expected: a new file appears under `drizzle/`, e.g. `drizzle/0062_<slug>.sql`, containing `CREATE TYPE "EmailLogStatus"` and `CREATE TABLE "email_log"`, plus an updated `drizzle/meta/_journal.json`.

- [ ] **Step 8: Apply the migration locally**

```bash
pnpm run db:migrate
```

Expected: exits 0, reports the new migration applied.

- [ ] **Step 9: Commit**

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
- Produces: `signPreferenceToken(userId: string, secret: string): Promise<string>`, `verifyPreferenceToken(token: string, secret: string): Promise<{ userId: string }>` (throws on invalid/expired token) — consumed by `EmailService.buildPreferenceUrl()` (Task 6) and `PreferenceController` (Task 9).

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
Expected: FAIL — module doesn't exist.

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
- Produces: `BRAND` constant (hex color tokens), `BaseLayout({ previewText, heading, children, preferenceUrl }): ReactElement` — consumed by every event-specific template (Task 7, Task 8).

- [ ] **Step 1: Port brand tokens**

`src/core/email/templates/brand-tokens.ts` (hex values hand-converted from `collabute-desktop/src/renderer/index.css`'s OKLCH custom properties — email clients cannot consume CSS variables or `oklch()`, so these are static, one-time-converted hex equivalents):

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
Expected: FAIL — module doesn't exist.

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

### Task 6: `EmailService` core send primitive

**Files:**
- Create: `src/core/email/email.service.ts`
- Create: `src/core/email/email.module.ts`
- Test: `src/core/email/email.service.spec.ts`

**Interfaces:**
- Consumes: `ConfigService.get('RESEND_API_KEY' | 'EMAIL_FROM_ADDRESS' | 'EMAIL_PREFERENCE_TOKEN_SECRET' | 'BACKEND_URL')`, `DrizzleService.db`, `emailLog` table (Task 3), `signPreferenceToken` (Task 4).
- Produces: `EmailService.isConfigured(): boolean`, `EmailService.buildPreferenceUrl(userId: string): Promise<string>`, `EmailService.sendTransactionalEmail(input: SendTransactionalEmailInput): Promise<void>` where:
  ```ts
  interface SendTransactionalEmailInput {
    userId: string;
    organizationId?: string;
    dedupeKey: string;
    subject: string;
    react: ReactElement;
    notificationType?: UserNotificationType;
    category?: string;
  }
  ```
  This is the one method every later task (pilot event in Task 7, digest in Task 8, and future phases' always-on emails) calls. `EmailModule` exports `EmailService`.

- [ ] **Step 1: Write the failing tests**

`src/core/email/email.service.spec.ts`:

```ts
import { Test, TestingModule } from '@nestjs/testing';
import { ConfigService } from '@/core/config/config.service';
import { DrizzleService } from '@/database/drizzle.service';
import { EmailService } from './email.service';

const sendMock = jest.fn();
jest.mock('resend', () => ({
  Resend: jest.fn().mockImplementation(() => ({
    emails: { send: sendMock },
  })),
}));

describe('EmailService', () => {
  let service: EmailService;
  let insertValuesMock: jest.Mock;
  let updateSetMock: jest.Mock;
  let selectWhereMock: jest.Mock;

  beforeEach(async () => {
    jest.clearAllMocks();
    sendMock.mockResolvedValue({ data: { id: 'resend_msg_1' }, error: null });

    insertValuesMock = jest.fn().mockReturnValue({
      returning: jest.fn().mockResolvedValue([{ id: 'log_1' }]),
    });
    updateSetMock = jest.fn().mockReturnValue({ where: jest.fn().mockResolvedValue(undefined) });
    selectWhereMock = jest.fn().mockReturnValue({ limit: jest.fn().mockResolvedValue([]) });

    const db = {
      insert: jest.fn().mockReturnValue({ values: insertValuesMock }),
      update: jest.fn().mockReturnValue({ set: updateSetMock }),
      select: jest.fn().mockReturnValue({
        from: jest.fn().mockReturnValue({ where: selectWhereMock }),
      }),
    };

    const usersRow = { email: 'user@example.com', name: 'Test User' };
    // First select() call in resolveRecipient() returns the user row;
    // model this by having `.from().where().limit()` resolve usersRow.
    selectWhereMock.mockReturnValue({ limit: jest.fn().mockResolvedValue([usersRow]) });

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        EmailService,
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

    service = module.get(EmailService);
  });

  it('is configured when RESEND_API_KEY is present', () => {
    expect(service.isConfigured()).toBe(true);
  });

  it('sends an email and logs it as SENT', async () => {
    await service.sendTransactionalEmail({
      userId: 'user_1',
      dedupeKey: 'test:dedupe:1',
      subject: 'Hello',
      react: 'irrelevant-for-this-mock' as never,
    });

    expect(sendMock).toHaveBeenCalledWith(
      expect.objectContaining({
        from: 'notifications@collabute.com',
        to: 'user@example.com',
        subject: 'Hello',
      }),
    );
    expect(updateSetMock).toHaveBeenCalledWith(
      expect.objectContaining({ status: 'SENT', resendMessageId: 'resend_msg_1' }),
    );
  });

  it('logs FAILED when Resend returns an error, after retrying', async () => {
    sendMock.mockResolvedValue({ data: null, error: { message: 'rate limited' } });

    await service.sendTransactionalEmail({
      userId: 'user_1',
      dedupeKey: 'test:dedupe:2',
      subject: 'Hello',
      react: 'irrelevant-for-this-mock' as never,
    });

    expect(sendMock).toHaveBeenCalledTimes(2); // 1 initial + 1 retry
    expect(updateSetMock).toHaveBeenCalledWith(
      expect.objectContaining({ status: 'FAILED', error: 'rate limited' }),
    );
  });

  it('skips sending when a dedupe key already claimed the slot', async () => {
    insertValuesMock.mockReturnValue({
      returning: jest.fn().mockRejectedValue(Object.assign(new Error('duplicate'), { code: '23505' })),
    });

    await service.sendTransactionalEmail({
      userId: 'user_1',
      dedupeKey: 'test:dedupe:3',
      subject: 'Hello',
      react: 'irrelevant-for-this-mock' as never,
    });

    expect(sendMock).not.toHaveBeenCalled();
  });

  it('builds a signed preference URL', async () => {
    const url = await service.buildPreferenceUrl('user_1');
    expect(url).toMatch(/^https:\/\/gateway\.collabute\.com\/email-preferences\?token=/);
  });
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `pnpm test -- src/core/email/email.service.spec.ts`
Expected: FAIL — `EmailService` doesn't exist.

- [ ] **Step 3: Implement `EmailService`**

`src/core/email/email.service.ts`:

```ts
import { Injectable, Logger } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import { Resend } from 'resend';
import type { ReactElement } from 'react';
import { ConfigService } from '@/core/config/config.service';
import { DrizzleService } from '@/database/drizzle.service';
import { emailLog, users, type UserNotificationType } from '@/database/schema';
import { signPreferenceToken } from './preference-token';

const SEND_RETRY_ATTEMPTS = 2;
const SEND_RETRY_DELAY_MS = 500;
const PG_UNIQUE_VIOLATION = '23505';

export interface SendTransactionalEmailInput {
  userId: string;
  organizationId?: string;
  dedupeKey: string;
  subject: string;
  react: ReactElement;
  notificationType?: UserNotificationType;
  category?: string;
}

@Injectable()
export class EmailService {
  private readonly logger = new Logger(EmailService.name);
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

  isConfigured(): boolean {
    return this.resend !== null;
  }

  async buildPreferenceUrl(userId: string): Promise<string> {
    const secret = this.configService.get('EMAIL_PREFERENCE_TOKEN_SECRET');
    if (!secret) {
      throw new Error('EMAIL_PREFERENCE_TOKEN_SECRET is not configured');
    }
    const token = await signPreferenceToken(userId, secret);
    const backendUrl = this.configService.get('BACKEND_URL');
    return `${backendUrl}/email-preferences?token=${token}`;
  }

  async sendTransactionalEmail(input: SendTransactionalEmailInput): Promise<void> {
    if (!this.resend) {
      this.logger.warn('Email send skipped: RESEND_API_KEY not configured');
      return;
    }

    const claimed = await this.claimDedupeSlot(input);
    if (!claimed) {
      this.logger.log(`Skipped duplicate email send for dedupeKey ${input.dedupeKey}`);
      return;
    }

    const recipient = await this.resolveRecipient(input.userId);
    if (!recipient) {
      await this.markLog(claimed.id, 'FAILED', { error: 'Recipient user not found' });
      return;
    }

    const { data, error } = await this.sendWithRetry({
      from: this.fromAddress,
      to: recipient.email,
      subject: input.subject,
      react: input.react,
    });

    if (error) {
      this.logger.error(`Email send failed for user ${input.userId}: ${error.message}`);
      await this.markLog(claimed.id, 'FAILED', { error: error.message });
      return;
    }

    await this.markLog(claimed.id, 'SENT', { resendMessageId: data?.id });
  }

  private async claimDedupeSlot(
    input: SendTransactionalEmailInput,
  ): Promise<{ id: string } | null> {
    try {
      const [row] = await this.drizzle.db
        .insert(emailLog)
        .values({
          userId: input.userId,
          organizationId: input.organizationId,
          dedupeKey: input.dedupeKey,
          notificationType: input.notificationType,
          category: input.category,
          status: 'PENDING',
        })
        .returning();

      return row ?? null;
    } catch (err) {
      if (this.isUniqueViolation(err)) return null;
      throw err;
    }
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

  private async resolveRecipient(userId: string): Promise<{ email: string; name: string | null } | null> {
    const [row] = await this.drizzle.db
      .select({ email: users.email, name: users.name })
      .from(users)
      .where(eq(users.id, userId))
      .limit(1);

    return row ?? null;
  }

  private async sendWithRetry(payload: {
    from: string;
    to: string;
    subject: string;
    react: ReactElement;
  }): Promise<{ data: { id: string } | null; error: { message: string } | null }> {
    let lastResult: { data: { id: string } | null; error: { message: string } | null } = {
      data: null,
      error: { message: 'unknown error' },
    };

    for (let attempt = 1; attempt <= SEND_RETRY_ATTEMPTS; attempt++) {
      lastResult = await this.resend!.emails.send(payload);
      if (!lastResult.error) return lastResult;
      if (attempt < SEND_RETRY_ATTEMPTS) {
        await new Promise((resolve) => setTimeout(resolve, SEND_RETRY_DELAY_MS * attempt));
      }
    }

    return lastResult;
  }

  private async markLog(
    logId: string,
    status: 'SENT' | 'FAILED',
    extra: { resendMessageId?: string; error?: string },
  ): Promise<void> {
    await this.drizzle.db
      .update(emailLog)
      .set({ status, ...extra })
      .where(eq(emailLog.id, logId));
  }
}
```

- [ ] **Step 4: Create `EmailModule`**

`src/core/email/email.module.ts`:

```ts
import { Module } from '@nestjs/common';
import { EmailService } from './email.service';

@Module({
  providers: [EmailService],
  exports: [EmailService],
})
export class EmailModule {}
```

- [ ] **Step 5: Run tests to verify they pass**

Run: `pnpm test -- src/core/email/email.service.spec.ts`
Expected: PASS.

- [ ] **Step 6: Register `EmailModule` in `AppModule`**

In `src/app.module.ts`, add the import and one array entry before `GatewayModule` (which must stay last):

```ts
import { EmailModule } from './core/email/email.module';
```

```ts
    EmailModule, // Transactional email sending (Resend)
```

- [ ] **Step 7: Run the full test suite**

Run: `pnpm test`
Expected: PASS, no regressions.

- [ ] **Step 8: Commit**

```bash
git add src/core/email/email.service.ts src/core/email/email.module.ts src/core/email/email.service.spec.ts src/app.module.ts
git commit -m "feat(email): add EmailService core send primitive with dedupe and retry"
```

---

### Task 7: Pilot event — `TRANSCRIPT_READY` template + wire into `InboxService`

**Files:**
- Create: `src/core/email/templates/transcript-ready.tsx`
- Create: `src/core/email/email-templates.registry.ts`
- Test: `src/core/email/email-templates.registry.spec.ts`
- Modify: `src/core/email/email.service.ts` (add `sendForNotification`)
- Modify: `src/core/email/email.service.spec.ts` (test `sendForNotification`)
- Modify: `src/product/inbox/inbox.service.ts`
- Modify: `src/product/inbox/inbox.module.ts`
- Test: `src/product/inbox/inbox.service.spec.ts` (new file — mirrors the still-broken `notification.test.ts` content but named correctly, per the Global Constraints note, plus new assertions)

**Interfaces:**
- Consumes: `EmailService.sendTransactionalEmail` (Task 6), `BaseLayout` (Task 5), `CreateNotificationInput` (existing, `inbox.types.ts`).
- Produces: `EMAIL_TEMPLATES: Partial<Record<UserNotificationType, EmailTemplate>>` where `EmailTemplate = (input: CreateNotificationInput, preferenceUrl: string) => { subject: string; react: ReactElement }`; `EmailService.sendForNotification(input: CreateNotificationInput): Promise<void>` (looks up the registry, no-ops if no template registered for `input.type` — this is how later phases add new event emails without touching `InboxService` again).

- [ ] **Step 1: Write the failing template test**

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
import type { CreateNotificationInput } from '@/product/inbox/inbox.types';
import type { UserNotificationType } from '@/database/schema';
import { TranscriptReadyEmail } from './templates/transcript-ready';

export type EmailTemplate = (
  input: CreateNotificationInput,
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

- [ ] **Step 5: Run template test to verify it passes**

Run: `pnpm test -- src/core/email/email-templates.registry.spec.ts`
Expected: PASS.

- [ ] **Step 6: Add `sendForNotification` to `EmailService` — write the failing test first**

Add to `src/core/email/email.service.spec.ts`, a new `describe` block:

```ts
describe('EmailService.sendForNotification', () => {
  // Reuses the same beforeEach setup as above — if executing this as a
  // separate top-level describe, duplicate the beforeEach block from the
  // top of this file (module setup + mocks) so `service` is defined here too.

  it('sends using the registered template for a known notification type', async () => {
    await service.sendForNotification({
      userId: 'user_1',
      organizationId: 'org_1',
      type: 'TRANSCRIPT_READY',
      category: 'MEETING_SUMMARY',
      title: 'Weekly sync',
      description: 'Ready to review.',
    });

    expect(sendMock).toHaveBeenCalledWith(
      expect.objectContaining({ subject: expect.stringContaining('Weekly sync') }),
    );
  });

  it('does nothing for a notification type with no registered template', async () => {
    await service.sendForNotification({
      userId: 'user_1',
      organizationId: 'org_1',
      type: 'TASK_UPDATED',
      category: 'TICKET_UPDATE',
      title: 'Task moved',
    });

    expect(sendMock).not.toHaveBeenCalled();
  });
});
```

- [ ] **Step 7: Run to verify it fails**

Run: `pnpm test -- src/core/email/email.service.spec.ts`
Expected: FAIL — `sendForNotification` doesn't exist.

- [ ] **Step 8: Implement `sendForNotification` in `email.service.ts`**

Add this method to the `EmailService` class (after `sendTransactionalEmail`), plus the new import:

```ts
import { EMAIL_TEMPLATES } from './email-templates.registry';
import type { CreateNotificationInput } from '@/product/inbox/inbox.types';
```

```ts
  async sendForNotification(input: CreateNotificationInput): Promise<void> {
    const template = EMAIL_TEMPLATES[input.type];
    if (!template) return;

    const preferenceUrl = await this.buildPreferenceUrl(input.userId);
    const { subject, react } = template(input, preferenceUrl);

    await this.sendTransactionalEmail({
      userId: input.userId,
      organizationId: input.organizationId,
      dedupeKey: `notification:${input.userId}:${input.type}:${input.sourceId ?? input.title}`,
      subject,
      react,
      notificationType: input.type,
      category: input.category,
    });
  }
```

- [ ] **Step 9: Run to verify it passes**

Run: `pnpm test -- src/core/email/email.service.spec.ts`
Expected: PASS.

- [ ] **Step 10: Write the failing `InboxService` integration test**

`src/product/inbox/inbox.service.spec.ts` (new, correctly-named replacement pattern for the dead `notification.test.ts` — do not delete that file in this task, a later cleanup can do that separately since it's out of scope here):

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

- [ ] **Step 11: Run to verify it fails**

Run: `pnpm test -- src/product/inbox/inbox.service.spec.ts`
Expected: FAIL — `InboxService` constructor doesn't accept a 4th `emailService` argument yet, and doesn't call it.

- [ ] **Step 12: Wire `EmailService` into `InboxService.create()`**

In `src/product/inbox/inbox.service.ts`:

Add the import:
```ts
import { EmailService } from '@/core/email/email.service';
```

Change the constructor (currently `constructor(drizzle, preferences, @Optional() pushProducer?)`) to add a 4th optional param, keeping the existing `@Optional()` pattern used for `pushProducer`:

```ts
  constructor(
    private readonly drizzle: DrizzleService,
    private readonly preferences: NotificationPreferencesService,
    @Optional() private readonly pushProducer?: PushProducerService,
    @Optional() private readonly emailService?: EmailService,
  ) {}
```

In the `create()` method, right after the existing `this.fanOutPush(...)` fire-and-forget call (immediately before `return { notification: formatNotificationResponse(notification) };`), add:

```ts
      this.emailService?.sendForNotification(input).catch((err) => {
        this.logger.error(
          `Email send failed for notification ${notification.id}: ${(err as Error).message}`,
        );
      });
```

- [ ] **Step 13: Wire `EmailModule` into `InboxModule`**

In `src/product/inbox/inbox.module.ts`, add `EmailModule` to imports:

```ts
import { EmailModule } from '@/core/email/email.module';
```

```ts
@Module({
  imports: [PushProducerModule, EmailModule],
  controllers: [InboxController, NotificationPreferencesController],
  providers: [InboxService, NotificationPreferencesService, NotificationDigestService],
  exports: [InboxService, NotificationPreferencesService],
})
export class InboxModule {}
```

- [ ] **Step 14: Run to verify it passes**

Run: `pnpm test -- src/product/inbox/inbox.service.spec.ts`
Expected: PASS.

- [ ] **Step 15: Run the full test suite**

Run: `pnpm test`
Expected: PASS, no regressions.

- [ ] **Step 16: Commit**

```bash
git add src/core/email/templates/transcript-ready.tsx src/core/email/email-templates.registry.ts src/core/email/email-templates.registry.spec.ts src/core/email/email.service.ts src/core/email/email.service.spec.ts src/product/inbox/inbox.service.ts src/product/inbox/inbox.module.ts src/product/inbox/inbox.service.spec.ts
git commit -m "feat(email): wire TRANSCRIPT_READY pilot email through InboxService"
```

---

### Task 8: Digest email

**Files:**
- Create: `src/core/email/templates/digest-email.tsx`
- Test: `src/core/email/templates/digest-email.spec.ts`
- Modify: `src/core/email/email.service.ts` (add `sendDigestEmail`)
- Modify: `src/core/email/email.service.spec.ts`
- Modify: `src/product/inbox/notification-digest.service.ts`
- Test: `src/product/inbox/notification-digest.service.spec.ts` (new)

**Interfaces:**
- Produces: `DigestEmail({ heading, items, preferenceUrl }): ReactElement` where `items: { title: string; description?: string | null }[]`; `EmailService.sendDigestEmail(input: { userId: string; organizationId: string; category: string; title: string; items: {title:string; description?: string|null}[] }): Promise<void>`.

- [ ] **Step 1: Write the failing digest template test**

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

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm test -- src/core/email/templates/digest-email.spec.ts`
Expected: FAIL — module doesn't exist.

- [ ] **Step 3: Implement the digest template**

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

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm test -- src/core/email/templates/digest-email.spec.ts`
Expected: PASS.

- [ ] **Step 5: Write the failing `sendDigestEmail` test**

Add to `src/core/email/email.service.spec.ts`:

```ts
describe('EmailService.sendDigestEmail', () => {
  it('sends a digest email with all item titles in the subject-adjacent body', async () => {
    await service.sendDigestEmail({
      userId: 'user_1',
      organizationId: 'org_1',
      category: 'TICKET_UPDATE',
      title: '2 ticket updates',
      items: [{ title: 'Task A moved to Done' }, { title: 'Task B assigned to you' }],
    });

    expect(sendMock).toHaveBeenCalledWith(
      expect.objectContaining({ subject: '2 ticket updates' }),
    );
  });
});
```

- [ ] **Step 6: Run to verify it fails**

Run: `pnpm test -- src/core/email/email.service.spec.ts`
Expected: FAIL — `sendDigestEmail` doesn't exist.

- [ ] **Step 7: Implement `sendDigestEmail`**

Add to `email.service.ts` (new import + method):

```ts
import { DigestEmail } from './templates/digest-email';
```

```ts
  async sendDigestEmail(input: {
    userId: string;
    organizationId: string;
    category: string;
    title: string;
    items: { title: string; description?: string | null }[];
  }): Promise<void> {
    const preferenceUrl = await this.buildPreferenceUrl(input.userId);
    const hourBucket = new Date().toISOString().slice(0, 13);

    await this.sendTransactionalEmail({
      userId: input.userId,
      organizationId: input.organizationId,
      dedupeKey: `digest:${input.userId}:${input.category}:${hourBucket}`,
      subject: input.title,
      react: DigestEmail({ heading: input.title, items: input.items, preferenceUrl }),
      category: input.category,
    });
  }
```

- [ ] **Step 8: Run to verify it passes**

Run: `pnpm test -- src/core/email/email.service.spec.ts`
Expected: PASS.

- [ ] **Step 9: Write the failing `NotificationDigestService` integration test**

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

- [ ] **Step 10: Run to verify it fails**

Run: `pnpm test -- src/product/inbox/notification-digest.service.spec.ts`
Expected: FAIL — constructor doesn't accept a 3rd argument yet.

- [ ] **Step 11: Wire `EmailService` into `NotificationDigestService`**

In `src/product/inbox/notification-digest.service.ts`:

Add the import:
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

In `deliverGroup()`, right after the existing `if (!notification) return;` line (before the `notificationDigestQueue` update), add:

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

- [ ] **Step 12: Update `InboxModule` providers**

`NotificationDigestService` now needs `EmailService` injected — it's already exported by `EmailModule`, which is already imported into `InboxModule` from Task 7 Step 13, so no further module change is needed here.

- [ ] **Step 13: Run to verify it passes**

Run: `pnpm test -- src/product/inbox/notification-digest.service.spec.ts`
Expected: PASS.

- [ ] **Step 14: Run the full test suite**

Run: `pnpm test`
Expected: PASS.

- [ ] **Step 15: Commit**

```bash
git add src/core/email/templates/digest-email.tsx src/core/email/templates/digest-email.spec.ts src/core/email/email.service.ts src/core/email/email.service.spec.ts src/product/inbox/notification-digest.service.ts src/product/inbox/notification-digest.service.spec.ts
git commit -m "feat(email): send a digest email alongside each hourly in-app digest"
```

---

### Task 9: Preference-center page

**Files:**
- Create: `src/core/email/preference.controller.ts`
- Test: `src/core/email/preference.controller.spec.ts`
- Modify: `src/product/inbox/inbox.module.ts` (register the controller — see Step 4)

**Interfaces:**
- Consumes: `verifyPreferenceToken` (Task 4), `NotificationPreferencesService.list`/`.update` (existing, `@/product/inbox/notification-preferences.service`), `ConfigService.get('EMAIL_PREFERENCE_TOKEN_SECRET')`.
- Produces: `GET /email-preferences?token=...` (renders an HTML form of category × delivery-mode radios) and `POST /email-preferences` (body `{ token: string, updates: {category, deliveryMode}[] }`, re-renders with a success message) — both `@Public()`.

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

- [ ] **Step 4: Register `PreferenceController` in `InboxModule`, not `EmailModule`**

`PreferenceController` needs `NotificationPreferencesService`, which `InboxModule` already provides — and `InboxModule` already imports `EmailModule` (Task 7 Step 13) for `EmailService`. If `EmailModule` also declared `PreferenceController` as one of its own controllers, it would need to import `InboxModule` back, creating a circular module dependency. Avoid that entirely by registering the controller in `InboxModule` instead — NestJS controllers can be declared in any module regardless of which directory the class file lives in.

`src/core/email/email.module.ts` stays exactly as it already is from Task 6 Step 4 (`providers: [EmailService], exports: [EmailService]`) — **no changes to this file in this task.**

In `src/product/inbox/inbox.module.ts`, add the import and controller entry:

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
Expected: exits 0 — this specifically catches circular-import issues the test suite's mocking might paper over.

- [ ] **Step 7: Commit**

```bash
git add src/core/email/preference.controller.ts src/core/email/preference.controller.spec.ts src/product/inbox/inbox.module.ts
git commit -m "feat(email): add public email-preferences page"
```

---

## What this plan intentionally does NOT do (deferred to later phases per the spec's rollout order)

- No content templates for meetings-besides-transcript-ready, tasks, billing, team, or integrations — those are separate plans.
- No `sendTransactionalEmail()` call sites added in `billing.service.ts` or `team.service.ts` — the primitive exists and is tested, but wiring it into always-on events is Phase 4.
- No due-date cron, no integration-expiry cron, no new Stripe webhook cases.
- No change to the desktop app's `notifications-settings.tsx` copy (mentioned in the spec as a copy-only tweak) — small enough to fold into whichever phase first ships a category users would notice now mirrors email, or do it standalone; not required for this backend-only foundation to function correctly.
