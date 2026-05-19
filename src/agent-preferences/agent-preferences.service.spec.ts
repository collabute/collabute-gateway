import { BadRequestException } from '@nestjs/common';
import { aiBehaviorPreferences, agentPreference } from '@/database/schema';
import {
  AgentPreferencesService,
  formatAiBehaviorPreferencePrompt,
  normalizeAiBehaviorPreferences,
} from './agent-preferences.service';

function createService(options?: {
  behaviorRows?: unknown[];
  categoryRows?: unknown[];
  returningRows?: unknown[];
}) {
  const insertValues: unknown[] = [];
  const db = {
    select: () => ({
      from: (table: unknown) => ({
        where: () => ({
          limit: () =>
            Promise.resolve(table === aiBehaviorPreferences ? (options?.behaviorRows ?? []) : []),
          then: (
            resolve: (value: unknown[]) => unknown,
            reject?: (reason?: unknown) => unknown,
          ) => {
            Promise.resolve(table === agentPreference ? (options?.categoryRows ?? []) : [])
              .then(resolve)
              .catch(reject);
          },
        }),
      }),
    }),
    insert: () => ({
      values: (value: unknown) => {
        insertValues.push(value);
        return {
          onConflictDoUpdate: () => ({
            returning: () => Promise.resolve(options?.returningRows ?? []),
          }),
        };
      },
    }),
  };

  return {
    service: new AgentPreferencesService({ db } as never),
    insertValues,
  };
}

describe('AgentPreferencesService AI behavior preferences', () => {
  it('returns defaults when no behavior preferences exist', async () => {
    const { service } = createService();

    await expect(service.getBehaviorPreferences('user-1')).resolves.toEqual({
      proactivityLevel: 'suggest',
      responseStyle: 'concise',
      focusDomains: [],
      updatedAt: null,
    });
  });

  it('normalizes invalid persisted values back to safe defaults', () => {
    expect(
      normalizeAiBehaviorPreferences({
        proactivityLevel: 'overreach',
        responseStyle: 'verbose',
        focusDomains: ['task-triage', 'unknown', 'task-triage'],
        updatedAt: '2026-05-18T00:00:00.000Z',
      }),
    ).toEqual({
      proactivityLevel: 'suggest',
      responseStyle: 'concise',
      focusDomains: ['task-triage'],
      updatedAt: '2026-05-18T00:00:00.000Z',
    });
  });

  it('upserts valid behavior preferences per user', async () => {
    const { service, insertValues } = createService({
      returningRows: [
        {
          proactivityLevel: 'proactive',
          responseStyle: 'detailed',
          focusDomains: ['task-triage', 'weekly-digest'],
          updatedAt: new Date('2026-05-18T00:00:00.000Z'),
        },
      ],
    });

    await expect(
      service.updateBehaviorPreferences('user-1', {
        proactivityLevel: 'proactive',
        responseStyle: 'detailed',
        focusDomains: ['task-triage', 'weekly-digest'],
      }),
    ).resolves.toEqual({
      proactivityLevel: 'proactive',
      responseStyle: 'detailed',
      focusDomains: ['task-triage', 'weekly-digest'],
      updatedAt: '2026-05-18T00:00:00.000Z',
    });

    expect(insertValues[0]).toMatchObject({
      userId: 'user-1',
      proactivityLevel: 'proactive',
      responseStyle: 'detailed',
      focusDomains: ['task-triage', 'weekly-digest'],
    });
  });

  it('rejects invalid focus domains', async () => {
    const { service } = createService();

    await expect(
      service.updateBehaviorPreferences('user-1', {
        focusDomains: ['task-triage', 'unknown-domain'] as never,
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('keeps existing category preference validation unchanged', async () => {
    const { service } = createService();

    await expect(
      service.updatePreference('user-1', 'not-a-category', {
        autonomyLevel: 1,
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('formats preferences as non-authorizing prompt guidance', () => {
    const prompt = formatAiBehaviorPreferencePrompt({
      proactivityLevel: 'only_when_asked',
      responseStyle: 'detailed',
      focusDomains: ['pre-meeting-briefing', 'decision-tracker'],
      updatedAt: null,
    });

    expect(prompt).toContain('Proactivity: low.');
    expect(prompt).toContain('Response style: detailed.');
    expect(prompt).toContain('pre meeting briefing, decision tracker');
    expect(prompt).toContain('do not override action safety');
  });
});
