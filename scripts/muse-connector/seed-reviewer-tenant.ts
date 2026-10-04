#!/usr/bin/env -S npx tsx
/**
 * Idempotent Muse reviewer tenant: org + three completed meetings.
 * Does not create WorkOS logins. REVIEWER_EMAIL must already exist.
 *
 *   REVIEWER_EMAIL=team@collabute.com pnpm run muse:seed-reviewer
 */

import { createId } from '@paralleldrive/cuid2';
import postgres from 'postgres';

type Sql = ReturnType<typeof postgres>;

const reviewerEmail = (process.env.REVIEWER_EMAIL ?? '').trim().toLowerCase();
const orgSlug = (process.env.ORG_SLUG ?? 'muse-reviewer').trim();
const orgName = (process.env.ORG_NAME ?? 'Muse Reviewer').trim();
const dryRun = process.argv.includes('--dry-run');
const databaseUrl = process.env.DATABASE_URL;

if (!databaseUrl) {
  console.error('Set DATABASE_URL');
  process.exit(1);
}

if (!reviewerEmail || !reviewerEmail.includes('@')) {
  console.error('Set REVIEWER_EMAIL to an existing Collabute user');
  process.exit(1);
}

type SeedMeeting = {
  externalId: string;
  title: string;
  daysAgo: number;
  durationMinutes: number;
  summary: string;
  transcript: string;
  topics: Array<{ id: string; name: string; description: string }>;
};

const MEETINGS: SeedMeeting[] = [
  {
    externalId: 'muse-reviewer-pricing',
    title: 'Pricing review',
    daysAgo: 6,
    durationMinutes: 42,
    summary:
      'The team decided to keep the Free plan at $0 and raise Pro to $24/seat/month after the trial. Annual Pro stays $199/seat. Action: publish the pricing page copy by Friday. Owner: reviewer.',
    transcript: [
      'Alex: Last week we said Pro might go to $29. That feels high for the trial cohort.',
      'Sam: Agreed. Keep Free at zero, no credit card. Pro at $24 monthly, $199 annual.',
      'Alex: Decision: ship that on the public pricing page this Friday.',
      'Sam: I will draft the copy and we will review in standup.',
    ].join('\n'),
    topics: [
      {
        id: 'pricing',
        name: 'Pricing',
        description: 'Free remains $0. Pro $24/mo or $199/yr.',
      },
    ],
  },
  {
    externalId: 'muse-reviewer-standup',
    title: 'Daily standup',
    daysAgo: 1,
    durationMinutes: 18,
    summary:
      'Standup covered onboarding blockers and the launch checklist. Action items: file a Linear task for the checkout empty-state, and ping design on the empty inbox. No deploy today.',
    transcript: [
      'Alex: Yesterday I finished the pricing copy. Blocked on the checkout empty-state.',
      'Sam: I will file that as a task after this call.',
      'Alex: Design still owes the empty inbox illustration.',
      'Sam: I will ping them. No production deploy today.',
    ].join('\n'),
    topics: [
      {
        id: 'standup',
        name: 'Standup',
        description: 'Checkout empty-state and inbox illustration follow-ups.',
      },
    ],
  },
  {
    externalId: 'muse-reviewer-launch',
    title: 'Launch briefing',
    daysAgo: 3,
    durationMinutes: 35,
    summary:
      'Launch briefing for the Muse connector packet. We will lead with meetings and memory, not Gmail. Writes stay as proposals. Slack thread for the launch lives in #gtm.',
    transcript: [
      'Alex: Muse already has Gmail and Calendar. We should not sell those.',
      'Sam: Lead with meetings, memory, Linear, Slack, GitHub, Vercel.',
      'Alex: Default consent is read plus write:propose.',
      'Sam: The Slack thread is in #gtm. Notion page is Launch brief.',
    ].join('\n'),
    topics: [
      {
        id: 'launch',
        name: 'Launch',
        description: 'Muse directory listing: meetings first, proposal writes.',
      },
    ],
  },
];

function hoursAgo(days: number, extraHours: number): Date {
  return new Date(Date.now() - (days * 24 + extraHours) * 60 * 60 * 1000);
}

async function main(): Promise<void> {
  const sql = postgres(databaseUrl, { max: 1 });
  try {
    const users = await sql<{ id: string; email: string; name: string | null }[]>`
      SELECT id, email, name FROM "user" WHERE lower(email) = ${reviewerEmail}
    `;
    const user = users[0];
    if (!user) {
      throw new Error(`No user for ${reviewerEmail}. Sign up in Collabute first.`);
    }

    const orgs = await sql<{ id: string; name: string; slug: string }[]>`
      SELECT id, name, slug FROM organization WHERE slug = ${orgSlug}
    `;
    let org = orgs[0];

    if (!org && !dryRun) {
      const [created] = await sql<{ id: string; name: string; slug: string }[]>`
        INSERT INTO organization (id, name, slug, onboarding_completed)
        VALUES (${createId()}, ${orgName}, ${orgSlug}, true)
        RETURNING id, name, slug
      `;
      org = created;
    } else if (!org) {
      org = { id: 'dry-run', name: orgName, slug: orgSlug };
    }

    if (!org) {
      throw new Error('Failed to resolve reviewer organization');
    }

    const memberships = await sql<{ id: string }[]>`
      SELECT id FROM member
      WHERE organization_id = ${org.id} AND user_id = ${user.id}
    `;
    if (memberships.length === 0 && !dryRun && org.id !== 'dry-run') {
      await sql`
        INSERT INTO member (id, organization_id, user_id, role)
        VALUES (${createId()}, ${org.id}, ${user.id}, 'owner')
      `;
    }

    const seeded: Array<{ externalId: string; meetingId: string; created: boolean }> = [];

    for (const meeting of MEETINGS) {
      const existing = await sql<{ id: string }[]>`
        SELECT id FROM meetings
        WHERE organization_id = ${org.id} AND external_id = ${meeting.externalId}
      `;

      if (existing[0]) {
        seeded.push({
          externalId: meeting.externalId,
          meetingId: existing[0].id,
          created: false,
        });
        continue;
      }

      const meetingId = createId();
      const transcriptionId = createId();
      const start = hoursAgo(meeting.daysAgo, 2);
      const end = new Date(start.getTime() + meeting.durationMinutes * 60 * 1000);
      const wordCount = meeting.transcript.split(/\s+/).filter(Boolean).length;

      if (!dryRun) {
        await sql`
          INSERT INTO meetings (
            id, title, source, external_id, status, scheduled_start, scheduled_end,
            actual_start, actual_end, organization_id, created_by, mode
          ) VALUES (
            ${meetingId}, ${meeting.title}, 'MANUAL', ${meeting.externalId}, 'COMPLETED',
            ${start}, ${end}, ${start}, ${end}, ${org.id}, ${user.id}, 'STANDARD'
          )
        `;
        await sql`
          INSERT INTO meeting_participants (id, display_name, email, matched_user_id, meeting_id, joined_at, left_at)
          VALUES (
            ${createId()}, ${user.name ?? 'Muse Reviewer'}, ${user.email}, ${user.id},
            ${meetingId}, ${start}, ${end}
          )
        `;
        await sql`
          INSERT INTO transcriptions (
            id, full_text, language, word_count, duration_seconds, source,
            processed_at, organization_id, meeting_id, is_canonical
          ) VALUES (
            ${transcriptionId}, ${meeting.transcript}, 'en', ${wordCount},
            ${meeting.durationMinutes * 60}, 'LEGACY', ${end}, ${org.id}, ${meetingId}, true
          )
        `;
        await sql`
          INSERT INTO meeting_summaries (
            id, summary, cleaned_text, ai_model, topics, processed_at, transcription_id
          ) VALUES (
            ${createId()}, ${meeting.summary}, ${meeting.transcript}, 'muse-reviewer-seed',
            ${sql.json(meeting.topics)}, ${end}, ${transcriptionId}
          )
        `;
      }

      seeded.push({
        externalId: meeting.externalId,
        meetingId: dryRun ? 'dry-run' : meetingId,
        created: !dryRun,
      });
    }

    console.log(
      JSON.stringify(
        {
          dryRun,
          user: { id: user.id, email: user.email },
          organization: org,
          meetings: seeded,
          next: [
            'Sign in as REVIEWER_EMAIL and select Muse Reviewer',
            'Connect Linear/Slack/calendar in Settings if claimed on the form',
            'OAuth to https://api.collabute.ai/api/mcp',
            'Ask: What did we decide about pricing last week?',
          ],
        },
        null,
        2,
      ),
    );
  } finally {
    await sql.end();
  }
}

void main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
