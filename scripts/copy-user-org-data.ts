#!/usr/bin/env -S npx tsx
/**
 * Copy org-scoped + user-scoped rows from a source Postgres DB to a target DB.
 * Usage:
 *   SOURCE_DATABASE_URL=... TARGET_DATABASE_URL=... pnpm tsx scripts/copy-user-org-data.ts \
 *     --email sadi@collabute.com
 */

import postgres from "postgres";

type Sql = ReturnType<typeof postgres>;

const args = process.argv.slice(2);
const emailArgIdx = args.indexOf("--email");
const email =
  emailArgIdx >= 0 ? args[emailArgIdx + 1] : "sadi@collabute.com";
const dryRun = args.includes("--dry-run");

const sourceUrl = process.env.SOURCE_DATABASE_URL;
const targetUrl = process.env.TARGET_DATABASE_URL;

if (!sourceUrl || !targetUrl) {
  console.error(
    "Set SOURCE_DATABASE_URL and TARGET_DATABASE_URL (prod → dev)."
  );
  process.exit(1);
}

if (!email) {
  console.error("Missing --email");
  process.exit(1);
}

async function resolveScope(source: Sql, userEmail: string) {
  const users = await source<{ id: string; email: string; name: string | null }[]>`
    SELECT id, email, name FROM "user" WHERE lower(email) = lower(${userEmail})
  `;
  if (users.length === 0) {
    throw new Error(`User not found in source: ${userEmail}`);
  }
  const user = users[0]!;
  const memberships = await source<
    { organization_id: string; role: string; name: string; slug: string }[]
  >`
    SELECT m.organization_id, m.role, o.name, o.slug
    FROM member m
    JOIN organization o ON o.id = m.organization_id
    WHERE m.user_id = ${user.id}
  `;
  if (memberships.length === 0) {
    throw new Error(`User has no org memberships in source: ${userEmail}`);
  }
  return { user, memberships };
}

async function getColumns(sql: Sql, table: string): Promise<string[]> {
  const rows = await sql<{ column_name: string }[]>`
    SELECT column_name
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = ${table}
      AND coalesce(is_generated, 'NEVER') = 'NEVER'
    ORDER BY ordinal_position
  `;
  return rows.map((row) => row.column_name);
}

async function copyRows(
  source: Sql,
  target: Sql,
  table: string,
  whereSql: string,
  params: unknown[]
): Promise<number> {
  const columns = await getColumns(source, table);
  if (columns.length === 0) {
    console.warn(`Skip ${table}: no columns`);
    return 0;
  }

  const colList = columns.map((c) => `"${c}"`).join(", ");
  const rows = await source.unsafe(
    `SELECT ${colList} FROM "${table}" WHERE ${whereSql}`,
    params as never[]
  );

  if (rows.length === 0) {
    console.log(`  ${table}: 0 rows`);
    return 0;
  }

  if (dryRun) {
    console.log(`  ${table}: would copy ${rows.length} rows`);
    return rows.length;
  }

  const batchSize = 200;
  for (let offset = 0; offset < rows.length; offset += batchSize) {
    const batch = (rows as Record<string, unknown>[]).slice(
      offset,
      offset + batchSize
    );
    await target`INSERT INTO ${target(table)} ${target(batch, columns)} ON CONFLICT DO NOTHING`;
  }

  console.log(`  ${table}: copied ${rows.length} rows`);
  return rows.length;
}

async function deleteScoped(
  target: Sql,
  table: string,
  whereSql: string,
  params: unknown[]
): Promise<number> {
  if (dryRun) {
    const countRows = await target.unsafe(
      `SELECT count(*)::int AS count FROM "${table}" WHERE ${whereSql}`,
      params as never[]
    );
    const count = (countRows[0] as { count: number }).count;
    console.log(`  ${table}: would delete ${count} rows`);
    return count;
  }

  const deleted = await target.unsafe(
    `DELETE FROM "${table}" WHERE ${whereSql}`,
    params as never[]
  );
  const count = deleted.count ?? 0;
  console.log(`  ${table}: deleted ${count} rows`);
  return count;
}

async function main() {
  const source = postgres(sourceUrl!, {
    max: 1,
    prepare: false,
    idle_timeout: 120,
    connect_timeout: 30,
  });
  const target = postgres(targetUrl!, {
    max: 1,
    prepare: false,
    idle_timeout: 120,
    connect_timeout: 30,
  });

  try {
    const { user, memberships } = await resolveScope(source, email);
    console.log(`User: ${user.email} (${user.id})`);
    console.log(
      `Orgs: ${memberships.map((m) => `${m.name} (${m.organization_id})`).join(", ")}`
    );

    for (const membership of memberships) {
      const orgId = membership.organization_id;
      const userId = user.id;
      const meetingScope = `meeting_id IN (SELECT id FROM meetings WHERE organization_id = '${orgId}')`;
      const taskScope = `task_id IN (SELECT t.id FROM tasks t JOIN meetings m ON m.id = t.meeting_id WHERE m.organization_id = '${orgId}')`;
      const transcriptionScope = `transcription_id IN (SELECT tr.id FROM transcriptions tr JOIN meetings m ON m.id = tr.meeting_id WHERE m.organization_id = '${orgId}')`;
      const summaryScope = `id IN (SELECT ms.id FROM meeting_summaries ms JOIN transcriptions tr ON tr.id = ms.transcription_id JOIN meetings m ON m.id = tr.meeting_id WHERE m.organization_id = '${orgId}')`;

      console.log(`\n=== Org ${membership.name} (${orgId}) ===`);

      // Upsert core identity rows first
      for (const table of ["user", "organization", "member"] as const) {
        if (table === "user") {
          await copyRows(source, target, table, "id = $1", [userId]);
        } else if (table === "organization") {
          await copyRows(source, target, table, "id = $1", [orgId]);
        } else {
          await copyRows(
            source,
            target,
            table,
            "organization_id = $1 AND user_id = $2",
            [orgId, userId]
          );
        }
      }

      console.log("\nDeleting existing dev org data (children first)...");
      const deleteSteps: Array<{ table: string; where: string; params: unknown[] }> = [
        { table: "transcription_segments", where: `transcription_id IN (SELECT tr.id FROM transcriptions tr JOIN meetings m ON m.id = tr.meeting_id WHERE m.organization_id = $1)`, params: [orgId] },
        { table: "meeting_search_chunks", where: meetingScope, params: [] },
        { table: "meeting_conversations", where: meetingScope, params: [] },
        { table: "meeting_summaries", where: summaryScope, params: [] },
        { table: "meeting_internal_shares", where: meetingScope, params: [] },
        { table: "meeting_shares", where: meetingScope, params: [] },
        { table: "meeting_participants", where: meetingScope, params: [] },
        { table: "audio_chunks", where: meetingScope, params: [] },
        { table: "transcriptions", where: meetingScope, params: [] },
        { table: "task_conversations", where: taskScope, params: [] },
        { table: "task_notifications", where: taskScope, params: [] },
        { table: "task_linear_issues", where: taskScope, params: [] },
        { table: "tasks", where: `meeting_id IN (SELECT id FROM meetings WHERE organization_id = '${orgId}')`, params: [] },
        { table: "folder_meetings", where: `folder_id IN (SELECT id FROM folders WHERE organization_id = $1)`, params: [orgId] },
        { table: "folder_tasks", where: `folder_id IN (SELECT id FROM folders WHERE organization_id = $1)`, params: [orgId] },
        { table: "folder_calendar_events", where: `folder_id IN (SELECT id FROM folders WHERE organization_id = $1)`, params: [orgId] },
        { table: "external_task_comments", where: `external_task_id IN (SELECT id FROM external_tasks WHERE organization_id = $1)`, params: [orgId] },
        { table: "meetings", where: "organization_id = $1", params: [orgId] },
        { table: "folders", where: "organization_id = $1", params: [orgId] },
        { table: "external_tasks", where: "organization_id = $1", params: [orgId] },
        { table: "calendar_events", where: "user_id = $1", params: [userId] },
        { table: "calendar_sync_state", where: "user_id = $1", params: [userId] },
        { table: "morning_briefings", where: "user_id = $1", params: [userId] },
        { table: "proactive_decks", where: "user_id = $1", params: [userId] },
        { table: "notification_preferences", where: "user_id = $1", params: [userId] },
        { table: "notification_digest_queue", where: "user_id = $1", params: [userId] },
        { table: "user_notifications", where: "user_id = $1", params: [userId] },
        { table: "agent_preference", where: "user_id = $1", params: [userId] },
        { table: "behavior_events", where: "user_id = $1", params: [userId] },
        { table: "google_oauth_tokens", where: "user_id = $1", params: [userId] },
        { table: "google_identities", where: "user_id = $1", params: [userId] },
        { table: "organization_settings", where: "organization_id = $1", params: [orgId] },
        { table: "organization_integration_settings", where: "organization_id = $1", params: [orgId] },
        { table: "organization_billing", where: "organization_id = $1", params: [orgId] },
        { table: "organization_usage_counters", where: "organization_id = $1", params: [orgId] },
        { table: "slack_suggestions", where: "organization_id = $1", params: [orgId] },
        { table: "slack_message_threads", where: `workspace_id IN (SELECT id FROM slack_workspaces WHERE organization_id = '${orgId}')`, params: [] },
        { table: "slack_message_buffer", where: `workspace_id IN (SELECT id FROM slack_workspaces WHERE organization_id = '${orgId}')`, params: [] },
        { table: "slack_channels", where: `workspace_id IN (SELECT id FROM slack_workspaces WHERE organization_id = '${orgId}')`, params: [] },
        { table: "slack_channel_monitors", where: "organization_id = $1", params: [orgId] },
        { table: "slack_identities", where: `workspace_id IN (SELECT id FROM slack_workspaces WHERE organization_id = '${orgId}')`, params: [] },
        { table: "slack_proactive_followups", where: "organization_id = $1", params: [orgId] },
        { table: "slack_proactive_markers", where: "organization_id = $1", params: [orgId] },
        { table: "slack_workspaces", where: "organization_id = $1", params: [orgId] },
        { table: "linear_agent_sessions", where: `installation_id IN (SELECT id FROM linear_agent_installations WHERE organization_id = $1)`, params: [orgId] },
        { table: "linear_agent_installations", where: "organization_id = $1", params: [orgId] },
        { table: "linear_identities", where: `workspace_id IN (SELECT id FROM linear_workspaces WHERE organization_id = $1)`, params: [orgId] },
        { table: "linear_teams", where: `workspace_id IN (SELECT id FROM linear_workspaces WHERE organization_id = $1)`, params: [orgId] },
        { table: "linear_workspaces", where: "organization_id = $1", params: [orgId] },
        { table: "vercel_pending_links", where: "claimed_organization_id = $1", params: [orgId] },
        { table: "vercel_installations", where: "organization_id = $1", params: [orgId] },
      ];

      for (const step of deleteSteps) {
        await deleteScoped(target, step.table, step.where, step.params);
      }

      console.log("\nCopying from prod...");
      const copySteps: Array<{ table: string; where: string; params: unknown[] }> = [
        { table: "organization_settings", where: "organization_id = $1", params: [orgId] },
        { table: "organization_integration_settings", where: "organization_id = $1", params: [orgId] },
        { table: "organization_billing", where: "organization_id = $1", params: [orgId] },
        { table: "organization_usage_counters", where: "organization_id = $1", params: [orgId] },
        { table: "slack_workspaces", where: "organization_id = $1", params: [orgId] },
        { table: "slack_identities", where: `workspace_id IN (SELECT id FROM slack_workspaces WHERE organization_id = '${orgId}')`, params: [] },
        { table: "slack_channels", where: `workspace_id IN (SELECT id FROM slack_workspaces WHERE organization_id = '${orgId}')`, params: [] },
        { table: "slack_channel_monitors", where: "organization_id = $1", params: [orgId] },
        { table: "slack_message_buffer", where: `workspace_id IN (SELECT id FROM slack_workspaces WHERE organization_id = '${orgId}')`, params: [] },
        { table: "slack_message_threads", where: `workspace_id IN (SELECT id FROM slack_workspaces WHERE organization_id = '${orgId}')`, params: [] },
        { table: "slack_suggestions", where: "organization_id = $1", params: [orgId] },
        { table: "slack_proactive_followups", where: "organization_id = $1", params: [orgId] },
        { table: "slack_proactive_markers", where: "organization_id = $1", params: [orgId] },
        { table: "linear_workspaces", where: "organization_id = $1", params: [orgId] },
        { table: "linear_teams", where: `workspace_id IN (SELECT id FROM linear_workspaces WHERE organization_id = $1)`, params: [orgId] },
        { table: "linear_identities", where: `workspace_id IN (SELECT id FROM linear_workspaces WHERE organization_id = $1)`, params: [orgId] },
        { table: "linear_agent_installations", where: "organization_id = $1", params: [orgId] },
        { table: "linear_agent_sessions", where: `installation_id IN (SELECT id FROM linear_agent_installations WHERE organization_id = $1)`, params: [orgId] },
        { table: "vercel_installations", where: "organization_id = $1", params: [orgId] },
        { table: "vercel_pending_links", where: "claimed_organization_id = $1", params: [orgId] },
        { table: "folders", where: "organization_id = $1", params: [orgId] },
        { table: "meetings", where: "organization_id = $1", params: [orgId] },
        { table: "meeting_participants", where: meetingScope, params: [] },
        { table: "meeting_conversations", where: meetingScope, params: [] },
        { table: "transcriptions", where: meetingScope, params: [] },
        { table: "transcription_segments", where: `transcription_id IN (SELECT tr.id FROM transcriptions tr JOIN meetings m ON m.id = tr.meeting_id WHERE m.organization_id = $1)`, params: [orgId] },
        { table: "meeting_summaries", where: summaryScope, params: [] },
        { table: "meeting_search_chunks", where: meetingScope, params: [] },
        { table: "meeting_internal_shares", where: meetingScope, params: [] },
        { table: "meeting_shares", where: meetingScope, params: [] },
        { table: "audio_chunks", where: meetingScope, params: [] },
        { table: "tasks", where: `meeting_id IN (SELECT id FROM meetings WHERE organization_id = $1)`, params: [orgId] },
        { table: "task_conversations", where: taskScope, params: [] },
        { table: "task_notifications", where: taskScope, params: [] },
        { table: "task_linear_issues", where: taskScope, params: [] },
        { table: "folder_meetings", where: `folder_id IN (SELECT id FROM folders WHERE organization_id = $1)`, params: [orgId] },
        { table: "folder_tasks", where: `folder_id IN (SELECT id FROM folders WHERE organization_id = $1)`, params: [orgId] },
        { table: "folder_calendar_events", where: `folder_id IN (SELECT id FROM folders WHERE organization_id = $1)`, params: [orgId] },
        { table: "external_tasks", where: "organization_id = $1", params: [orgId] },
        { table: "external_task_comments", where: `external_task_id IN (SELECT id FROM external_tasks WHERE organization_id = $1)`, params: [orgId] },
        { table: "calendar_events", where: "user_id = $1", params: [userId] },
        { table: "calendar_sync_state", where: "user_id = $1", params: [userId] },
        { table: "morning_briefings", where: "user_id = $1", params: [userId] },
        { table: "proactive_decks", where: "user_id = $1", params: [userId] },
        { table: "notification_preferences", where: "user_id = $1", params: [userId] },
        { table: "notification_digest_queue", where: "user_id = $1", params: [userId] },
        { table: "user_notifications", where: "user_id = $1", params: [userId] },
        { table: "agent_preference", where: "user_id = $1", params: [userId] },
        { table: "behavior_events", where: "user_id = $1", params: [userId] },
        { table: "google_oauth_tokens", where: "user_id = $1", params: [userId] },
        { table: "google_identities", where: "user_id = $1", params: [userId] },
      ];

      for (const step of copySteps) {
        await copyRows(source, target, step.table, step.where, step.params);
      }
    }

    console.log("\nDone.");
  } finally {
    await source.end({ timeout: 5 });
    await target.end({ timeout: 5 });
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
