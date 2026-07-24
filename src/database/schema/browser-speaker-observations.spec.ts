import { getTableConfig } from 'drizzle-orm/pg-core';
import { browserSpeakerObservations } from './browser-speaker-observations';
import { meetingParticipants } from './meetings';

describe('browser speaker observation schema', () => {
  it('keeps only name evidence with tenant, meeting, capture, and expiry indexes', () => {
    const observations = getTableConfig(browserSpeakerObservations);
    expect(observations.columns.map((column) => column.name)).not.toEqual(
      expect.arrayContaining(['participant_id', 'email', 'caption', 'audio', 'video']),
    );
    expect(observations.indexes.map((index) => index.config.name)).toEqual(
      expect.arrayContaining([
        'browser_speaker_observations_installation_event_uidx',
        'browser_speaker_observations_org_user_target_time_idx',
        'browser_speaker_observations_meeting_time_idx',
        'browser_speaker_observations_expiry_idx',
      ]),
    );
    expect(observations.checks.map((check) => check.name)).toEqual(
      expect.arrayContaining([
        'browser_speaker_observations_target_hash_check',
        'browser_speaker_observations_event_shape_check',
      ]),
    );
  });

  it('allows observed participant names to converge by meeting and normalized name hash', () => {
    const participants = getTableConfig(meetingParticipants);
    expect(participants.indexes.map((index) => index.config.name)).toContain(
      'meeting_participants_browser_name_uidx',
    );
    expect(participants.columns.map((column) => column.name)).toEqual(
      expect.arrayContaining([
        'browser_observed_at',
        'browser_normalized_name_sha256',
        'browser_observation_id',
      ]),
    );
  });
});
