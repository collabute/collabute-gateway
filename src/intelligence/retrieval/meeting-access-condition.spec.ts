import { PgDialect } from 'drizzle-orm/pg-core';
import { buildMeetingAccessCondition } from './meeting-access-condition';

describe('buildMeetingAccessCondition', () => {
  it('allows explicit participants and shares across organizations while keeping auto-share tenant-scoped', () => {
    const query = new PgDialect().sqlToQuery(
      buildMeetingAccessCondition({
        userId: 'external-user',
        organizationId: 'external-org',
      }),
    );

    expect(query.sql).toContain('from meeting_participants mp');
    expect(query.sql).toContain('from meeting_internal_shares mis');
    expect(query.sql).not.toContain('mis.organization_id');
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
