import { loadEnv } from '../src/core/config/env';
import { Resend } from 'resend';
import postgres from 'postgres';

function normalizeEmail(email: string): string | null {
  const normalized = email.trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalized)) return null;
  return normalized;
}

function splitName(name?: string | null): { firstName?: string; lastName?: string } {
  const normalized = name?.trim();
  if (!normalized) return {};

  const [firstName, ...rest] = normalized.split(/\s+/);
  const lastName = rest.join(' ').trim();
  return {
    ...(firstName ? { firstName } : {}),
    ...(lastName ? { lastName } : {}),
  };
}

function isConflict(error: { message?: string; name?: string; statusCode?: number; status?: number }): boolean {
  const status = error.statusCode ?? error.status;
  if (status === 409) return true;
  const message = `${error.name ?? ''} ${error.message ?? ''}`.toLowerCase();
  return (
    message.includes('already exists') ||
    message.includes('duplicate') ||
    message.includes('conflict') ||
    message.includes('already in')
  );
}

async function main() {
  loadEnv();

  const databaseUrl = process.env.DATABASE_URL;
  const resendApiKey = process.env.RESEND_API_KEY;
  const segmentId = process.env.RESEND_USER_SEGMENT_ID || process.env.RESEND_AUDIENCE_ID || null;

  if (!databaseUrl) throw new Error('DATABASE_URL is required');
  if (!resendApiKey) throw new Error('RESEND_API_KEY is required');

  const sql = postgres(databaseUrl, { max: 1, prepare: false });
  const resend = new Resend(resendApiKey);

  try {
    const users = await sql<{ email: string; name: string | null }[]>`
      select email, name
      from "user"
      order by created_at asc
    `;

    let synced = 0;
    let failed = 0;

    for (const user of users) {
      const email = normalizeEmail(user.email);
      if (!email) {
        console.warn(`Skipping invalid email: ${user.email}`);
        failed += 1;
        continue;
      }

      const { firstName, lastName } = splitName(user.name);
      const createResult = await resend.contacts.create({
        email,
        unsubscribed: false,
        ...(firstName ? { firstName } : {}),
        ...(lastName ? { lastName } : {}),
      });

      if (createResult.error && !isConflict(createResult.error)) {
        console.error(`Failed to create contact ${email}: ${createResult.error.message}`);
        failed += 1;
        continue;
      }

      if (createResult.error) {
        const updateResult = await resend.contacts.update({
          email,
          unsubscribed: false,
          ...(firstName ? { firstName } : {}),
          ...(lastName ? { lastName } : {}),
        });

        if (updateResult.error) {
          console.error(`Failed to update contact ${email}: ${updateResult.error.message}`);
          failed += 1;
          continue;
        }
      }

      if (segmentId) {
        const segmentResult = await resend.contacts.segments.add({ email, segmentId });
        if (segmentResult.error && !isConflict(segmentResult.error)) {
          console.error(`Failed to add ${email} to segment ${segmentId}: ${segmentResult.error.message}`);
          failed += 1;
          continue;
        }
      }

      synced += 1;
      console.log(`Synced ${email}`);
    }

    console.log(`Resend backfill complete. synced=${synced} failed=${failed}`);
  } finally {
    await sql.end();
  }
}

main().catch((error) => {
  console.error('Resend backfill failed:', error);
  process.exit(1);
});
