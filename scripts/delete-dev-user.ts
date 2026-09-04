#!/usr/bin/env -S pnpm exec tsx
/**
 * Delete one user and their attached rows from the DEVELOP database.
 *
 * Usage:
 *   TARGET_ENV=development DELETE_EMAIL=muperdev@gmail.com \
 *     DATABASE_URL=... pnpm exec tsx scripts/delete-dev-user.ts
 */
import postgres from 'postgres';

const EMAIL = process.env.DELETE_EMAIL?.trim().toLowerCase();
const TARGET_ENV = process.env.TARGET_ENV?.trim();
const DATABASE_URL = process.env.DATABASE_URL;
const PRODUCTION_URL = process.env.DATABASE_URL_PRODUCTION;

if (!EMAIL) {
  console.error('DELETE_EMAIL is required');
  process.exit(1);
}
if (TARGET_ENV !== 'development') {
  console.error('Refusing to run unless TARGET_ENV=development');
  process.exit(1);
}
if (!DATABASE_URL) {
  console.error('DATABASE_URL is required');
  process.exit(1);
}
if (PRODUCTION_URL && DATABASE_URL === PRODUCTION_URL) {
  console.error('Refusing to run: DATABASE_URL matches DATABASE_URL_PRODUCTION');
  process.exit(1);
}

const USER_REF_COLUMNS = [
  'user_id',
  'created_by',
  'created_by_id',
  'inviter_id',
  'actor_id',
  'installer_user_id',
  'matched_user_id',
  'referrer_user_id',
  'referred_user_id',
  'submitted_by_user_id',
  'recipient_user_id',
  'shared_by_user_id',
  'revoked_by_user_id',
  'approved_by',
  'approved_by_user_id',
  'rejected_by',
  'rejected_by_user_id',
  'claimed_by',
  'installed_by',
  'user_id_snapshot',
  'created_by_user_id_snapshot',
  'actor_user_id_snapshot',
  'owner_user_id_snapshot',
  'before_matched_user_id',
  'after_matched_user_id',
] as const;

type ColumnInfo = {
  table_name: string;
  column_name: string;
  is_nullable: 'YES' | 'NO';
  data_type: string;
};

const sql = postgres(DATABASE_URL, {
  max: 1,
  prepare: false,
  idle_timeout: 60,
  connect_timeout: 30,
});

function quoteIdent(name: string): string {
  if (!/^[a-z_][a-z0-9_]*$/.test(name)) {
    throw new Error(`Refusing to quote unsafe identifier: ${name}`);
  }
  return `"${name}"`;
}

async function main() {
  const users = await sql<{ id: string; email: string; name: string | null }[]>`
    SELECT id, email, name FROM "user" WHERE lower(email) = ${EMAIL}
  `;
  if (users.length === 0) {
    const invitations = await sql<{ count: number }[]>`
      SELECT count(*)::int AS count FROM invitation WHERE lower(email) = ${EMAIL}
    `;
    const signups = await sql<{ count: number }[]>`
      SELECT count(*)::int AS count
      FROM website_signup_records
      WHERE lower(email) = ${EMAIL}
    `.catch(() => [{ count: 0 }]);
    console.log(`No user row for ${EMAIL}`);
    console.log(`invitation rows: ${invitations[0]?.count ?? 0}`);
    console.log(`website_signup_records rows: ${signups[0]?.count ?? 0}`);
    if ((invitations[0]?.count ?? 0) > 0 || (signups[0]?.count ?? 0) > 0) {
      await sql.begin(async (tx) => {
        await tx`DELETE FROM invitation WHERE lower(email) = ${EMAIL}`;
        await tx`DELETE FROM website_signup_records WHERE lower(email) = ${EMAIL}`.catch(
          () => undefined,
        );
      });
      console.log('Deleted leftover invite/signup rows');
    }
    return;
  }
  if (users.length > 1) {
    throw new Error(`Expected one user, found ${users.length}`);
  }

  const user = users[0]!;
  const memberships = await sql<
    {
      organization_id: string;
      role: string;
      name: string;
      slug: string;
      member_count: number;
    }[]
  >`
    SELECT
      m.organization_id,
      m.role,
      o.name,
      o.slug,
      (SELECT count(*)::int FROM member other WHERE other.organization_id = m.organization_id) AS member_count
    FROM member m
    JOIN organization o ON o.id = m.organization_id
    WHERE m.user_id = ${user.id}
  `;

  console.log(`User ${user.email} (${user.id}) name=${user.name ?? ''}`);
  for (const membership of memberships) {
    console.log(
      `  org ${membership.name} [${membership.slug}] ${membership.organization_id} role=${membership.role} members=${membership.member_count}`,
    );
  }

  const soleOrgIds = memberships
    .filter((membership) => membership.member_count === 1)
    .map((membership) => membership.organization_id);

  const columns = await sql<ColumnInfo[]>`
    SELECT c.table_name, c.column_name, c.is_nullable, c.data_type
    FROM information_schema.columns c
    JOIN information_schema.tables t
      ON t.table_schema = c.table_schema AND t.table_name = c.table_name
    WHERE c.table_schema = 'public'
      AND t.table_type = 'BASE TABLE'
      AND c.table_name <> 'user'
      AND c.column_name = ANY(${USER_REF_COLUMNS as unknown as string[]})
    ORDER BY c.table_name, c.column_name
  `;

  const counts: Array<{ table: string; column: string; count: number }> = [];
  for (const column of columns) {
    const table = quoteIdent(column.table_name);
    const col = quoteIdent(column.column_name);
    const rows = await sql.unsafe(
      `SELECT count(*)::int AS count FROM ${table} WHERE ${col} = $1`,
      [user.id],
    );
    const count = Number((rows[0] as { count: number }).count);
    if (count > 0) {
      counts.push({ table: column.table_name, column: column.column_name, count });
    }
  }
  console.log('Attached user-ref rows:');
  for (const row of counts) {
    console.log(`  ${row.table}.${row.column}: ${row.count}`);
  }

  await sql.begin(async (tx) => {
    if (soleOrgIds.length > 0) {
      console.log(`Deleting ${soleOrgIds.length} sole-member org(s)`);
      await tx`DELETE FROM organization WHERE id IN ${tx(soleOrgIds)}`;
    }

    const remaining = await tx<ColumnInfo[]>`
      SELECT c.table_name, c.column_name, c.is_nullable, c.data_type
      FROM information_schema.columns c
      JOIN information_schema.tables t
        ON t.table_schema = c.table_schema AND t.table_name = c.table_name
      WHERE c.table_schema = 'public'
        AND t.table_type = 'BASE TABLE'
        AND c.table_name <> 'user'
        AND c.column_name = ANY(${USER_REF_COLUMNS as unknown as string[]})
      ORDER BY c.table_name, c.column_name
    `;

    for (const column of remaining) {
      const table = quoteIdent(column.table_name);
      const col = quoteIdent(column.column_name);
      if (column.data_type === 'jsonb' || column.data_type === 'json') {
        continue;
      }
      if (column.is_nullable === 'YES') {
        await tx.unsafe(`UPDATE ${table} SET ${col} = NULL WHERE ${col} = $1`, [user.id]);
      } else {
        await tx.unsafe(`DELETE FROM ${table} WHERE ${col} = $1`, [user.id]);
      }
    }

    await tx`
      UPDATE organization_settings
      SET meeting_auto_share_user_ids = coalesce(
        (
          SELECT jsonb_agg(value)
          FROM jsonb_array_elements_text(meeting_auto_share_user_ids) AS value
          WHERE value <> ${user.id}
        ),
        '[]'::jsonb
      )
      WHERE meeting_auto_share_user_ids ? ${user.id}
    `.catch(() => undefined);

    await tx`DELETE FROM invitation WHERE lower(email) = ${EMAIL}`;
    await tx`DELETE FROM website_signup_records WHERE lower(email) = ${EMAIL}`.catch(
      () => undefined,
    );

    await tx`DELETE FROM "user" WHERE id = ${user.id}`;
  });

  const leftover = await sql<{ id: string }[]>`
    SELECT id FROM "user" WHERE lower(email) = ${EMAIL} OR id = ${user.id}
  `;
  if (leftover.length > 0) {
    throw new Error('User row still present after delete');
  }
  console.log(`Deleted ${EMAIL} and attached develop-db records`);
}

main()
  .catch((error) => {
    console.error(error);
    process.exit(1);
  })
  .finally(async () => {
    await sql.end({ timeout: 5 });
  });
