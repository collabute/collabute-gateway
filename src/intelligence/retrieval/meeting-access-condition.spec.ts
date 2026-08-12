import { PgDialect } from 'drizzle-orm/pg-core';
import { buildMeetingAccessCondition } from './meeting-access-condition';

describe('buildMeetingAccessCondition', () => {
  it('keeps participants, explicit shares, and auto-share agent context tenant-scoped', () => {
    const query = new PgDialect().sqlToQuery(
      buildMeetingAccessCondition({
        userId: 'external-user',
        organizationId: 'external-org',
      }),
    );

    expect(query.sql).toContain('from meeting_participants mp');
    expect(query.sql).toContain('from meeting_internal_shares mis');
    expect(query.sql).toContain('mis.organization_id = "meetings"."organization_id"');
    expect(query.sql).toContain('"meetings"."organization_id" =');
    expect(query.sql).toContain('from organization_settings os');
    expect(query.params).toEqual([
      'external-org',
      'external-user',
      'external-org',
      'external-user',
      'external-user',
      'external-user',
      'external-user',
    ]);
  });
});
