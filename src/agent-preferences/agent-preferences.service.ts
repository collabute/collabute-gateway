import { Injectable, Logger, BadRequestException, NotFoundException } from '@nestjs/common';
import { DrizzleService } from '@/database/drizzle.service';
import {
  agentPreference,
  aiBehaviorPreferences,
  AGENT_CATEGORIES,
  AI_BEHAVIOR_PROACTIVITY_LEVELS,
  AI_BEHAVIOR_RESPONSE_STYLES,
  type AgentCategory,
  type AiBehaviorProactivityLevel,
  type AiBehaviorResponseStyle,
} from '@/database/schema';
import { eq, and } from 'drizzle-orm';

export interface AgentPreferenceResponse {
  category: AgentCategory;
  autonomyLevel: number;
  enabled: boolean;
}

export interface AiBehaviorPreferencesResponse {
  proactivityLevel: AiBehaviorProactivityLevel;
  responseStyle: AiBehaviorResponseStyle;
  focusDomains: AgentCategory[];
  updatedAt: string | null;
}

export interface UpdateAiBehaviorPreferencesInput {
  proactivityLevel?: AiBehaviorProactivityLevel;
  responseStyle?: AiBehaviorResponseStyle;
  focusDomains?: AgentCategory[];
}

export const DEFAULT_AI_BEHAVIOR_PREFERENCES: AiBehaviorPreferencesResponse = {
  proactivityLevel: 'suggest',
  responseStyle: 'concise',
  focusDomains: [],
  updatedAt: null,
};

@Injectable()
export class AgentPreferencesService {
  private readonly logger = new Logger(AgentPreferencesService.name);

  constructor(private readonly drizzle: DrizzleService) {}

  async listPreferences(userId: string): Promise<AgentPreferenceResponse[]> {
    const existing = await this.drizzle.db
      .select({
        category: agentPreference.category,
        autonomyLevel: agentPreference.autonomyLevel,
        enabled: agentPreference.enabled,
      })
      .from(agentPreference)
      .where(eq(agentPreference.userId, userId));

    const existingMap = new Map(existing.map((p) => [p.category, p]));

    // Return all categories with defaults for missing ones
    return AGENT_CATEGORIES.map((category) => {
      const pref = existingMap.get(category);
      return {
        category,
        autonomyLevel: pref?.autonomyLevel ?? 0,
        enabled: pref?.enabled ?? true,
      };
    });
  }

  async updatePreference(
    userId: string,
    category: string,
    update: { autonomyLevel?: number; enabled?: boolean },
  ): Promise<AgentPreferenceResponse> {
    if (!AGENT_CATEGORIES.includes(category as AgentCategory)) {
      throw new BadRequestException(`Invalid category: ${category}`);
    }

    if (
      update.autonomyLevel !== undefined &&
      (update.autonomyLevel < 0 || update.autonomyLevel > 2)
    ) {
      throw new BadRequestException('Autonomy level must be 0, 1, or 2');
    }

    const [result] = await this.drizzle.db
      .insert(agentPreference)
      .values({
        userId,
        category,
        autonomyLevel: update.autonomyLevel ?? 0,
        enabled: update.enabled ?? true,
      })
      .onConflictDoUpdate({
        target: [agentPreference.userId, agentPreference.category],
        set: {
          ...(update.autonomyLevel !== undefined && { autonomyLevel: update.autonomyLevel }),
          ...(update.enabled !== undefined && { enabled: update.enabled }),
        },
      })
      .returning({
        category: agentPreference.category,
        autonomyLevel: agentPreference.autonomyLevel,
        enabled: agentPreference.enabled,
      });

    if (!result) {
      throw new NotFoundException(`Failed to upsert preference for category: ${category}`);
    }

    return result as AgentPreferenceResponse;
  }

  async getBehaviorPreferences(userId: string): Promise<AiBehaviorPreferencesResponse> {
    const [existing] = await this.drizzle.db
      .select({
        proactivityLevel: aiBehaviorPreferences.proactivityLevel,
        responseStyle: aiBehaviorPreferences.responseStyle,
        focusDomains: aiBehaviorPreferences.focusDomains,
        updatedAt: aiBehaviorPreferences.updatedAt,
      })
      .from(aiBehaviorPreferences)
      .where(eq(aiBehaviorPreferences.userId, userId))
      .limit(1);

    return normalizeAiBehaviorPreferences(existing);
  }

  async updateBehaviorPreferences(
    userId: string,
    update: UpdateAiBehaviorPreferencesInput,
  ): Promise<AiBehaviorPreferencesResponse> {
    const normalizedUpdate = validateAiBehaviorPreferenceUpdate(update);
    const current = await this.getBehaviorPreferences(userId);
    const next = {
      proactivityLevel: normalizedUpdate.proactivityLevel ?? current.proactivityLevel,
      responseStyle: normalizedUpdate.responseStyle ?? current.responseStyle,
      focusDomains: normalizedUpdate.focusDomains ?? current.focusDomains,
    };

    const [result] = await this.drizzle.db
      .insert(aiBehaviorPreferences)
      .values({
        userId,
        proactivityLevel: next.proactivityLevel,
        responseStyle: next.responseStyle,
        focusDomains: next.focusDomains,
      })
      .onConflictDoUpdate({
        target: aiBehaviorPreferences.userId,
        set: {
          proactivityLevel: next.proactivityLevel,
          responseStyle: next.responseStyle,
          focusDomains: next.focusDomains,
        },
      })
      .returning({
        proactivityLevel: aiBehaviorPreferences.proactivityLevel,
        responseStyle: aiBehaviorPreferences.responseStyle,
        focusDomains: aiBehaviorPreferences.focusDomains,
        updatedAt: aiBehaviorPreferences.updatedAt,
      });

    if (!result) {
      throw new NotFoundException('Failed to upsert AI behavior preferences');
    }

    return normalizeAiBehaviorPreferences(result);
  }

  async getBehaviorPromptAddendum(userId: string): Promise<string> {
    const preferences = await this.getBehaviorPreferences(userId);
    return formatAiBehaviorPreferencePrompt(preferences);
  }

  /** Check if a specific agent category is enabled for a user at a given autonomy level */
  async isEnabled(userId: string, category: AgentCategory, minLevel = 0): Promise<boolean> {
    const [pref] = await this.drizzle.db
      .select({
        enabled: agentPreference.enabled,
        autonomyLevel: agentPreference.autonomyLevel,
      })
      .from(agentPreference)
      .where(and(eq(agentPreference.userId, userId), eq(agentPreference.category, category)))
      .limit(1);

    // Default: enabled at level 0
    if (!pref) return minLevel === 0;

    return pref.enabled && pref.autonomyLevel >= minLevel;
  }
}

export function normalizeAiBehaviorPreferences(
  raw:
    | {
        proactivityLevel?: unknown;
        responseStyle?: unknown;
        focusDomains?: unknown;
        updatedAt?: Date | string | null;
      }
    | null
    | undefined,
): AiBehaviorPreferencesResponse {
  return {
    proactivityLevel: isAiBehaviorProactivityLevel(raw?.proactivityLevel)
      ? raw.proactivityLevel
      : DEFAULT_AI_BEHAVIOR_PREFERENCES.proactivityLevel,
    responseStyle: isAiBehaviorResponseStyle(raw?.responseStyle)
      ? raw.responseStyle
      : DEFAULT_AI_BEHAVIOR_PREFERENCES.responseStyle,
    focusDomains: normalizeFocusDomains(raw?.focusDomains),
    updatedAt: normalizeUpdatedAt(raw?.updatedAt),
  };
}

export function validateAiBehaviorPreferenceUpdate(
  update: UpdateAiBehaviorPreferencesInput,
): UpdateAiBehaviorPreferencesInput {
  const next: UpdateAiBehaviorPreferencesInput = {};

  if (update.proactivityLevel !== undefined) {
    if (!isAiBehaviorProactivityLevel(update.proactivityLevel)) {
      throw new BadRequestException('Invalid proactivity level');
    }
    next.proactivityLevel = update.proactivityLevel;
  }

  if (update.responseStyle !== undefined) {
    if (!isAiBehaviorResponseStyle(update.responseStyle)) {
      throw new BadRequestException('Invalid response style');
    }
    next.responseStyle = update.responseStyle;
  }

  if (update.focusDomains !== undefined) {
    if (update.focusDomains.some((domain) => !isAgentCategory(domain))) {
      throw new BadRequestException('Invalid focus domain');
    }
    next.focusDomains = normalizeFocusDomains(update.focusDomains);
  }

  return next;
}

export function formatAiBehaviorPreferencePrompt(
  preferences: AiBehaviorPreferencesResponse,
): string {
  const proactivityMap: Record<AiBehaviorProactivityLevel, string> = {
    only_when_asked:
      'low. Do not volunteer extra actions or suggestions unless the user asks for them.',
    suggest:
      'medium. Offer useful next steps when they are directly relevant, but keep the user in control.',
    proactive:
      'high. Proactively surface useful next steps and risks when they are relevant.',
  };
  const responseStyleMap: Record<AiBehaviorResponseStyle, string> = {
    concise: 'concise. Prefer short, direct answers unless detail is necessary.',
    detailed: 'detailed. Include more context, reasoning, and implementation detail by default.',
  };
  const lines = [
    '# User AI Behavior Preferences',
    'Use these explicit user preferences to tune response behavior. They do not override action safety, confirmation, permission, or trust policies.',
    `- Proactivity: ${proactivityMap[preferences.proactivityLevel]}`,
    `- Response style: ${responseStyleMap[preferences.responseStyle]}`,
  ];

  if (preferences.focusDomains.length > 0) {
    lines.push(
      `- Role-specific AI focus: prioritize ${preferences.focusDomains
        .map(formatAgentCategory)
        .join(', ')} when choosing what to emphasize. Do not ignore other relevant work.`,
    );
  }

  return lines.join('\n');
}

function normalizeFocusDomains(value: unknown): AgentCategory[] {
  if (!Array.isArray(value)) {
    return DEFAULT_AI_BEHAVIOR_PREFERENCES.focusDomains;
  }

  const unique = new Set<AgentCategory>();
  for (const item of value) {
    if (isAgentCategory(item)) {
      unique.add(item);
    }
  }

  return [...unique];
}

function normalizeUpdatedAt(value: Date | string | null | undefined): string | null {
  if (!value) return null;
  const timestamp = value instanceof Date ? value.getTime() : Date.parse(value);
  return Number.isNaN(timestamp) ? null : new Date(timestamp).toISOString();
}

function isAgentCategory(value: unknown): value is AgentCategory {
  return typeof value === 'string' && AGENT_CATEGORIES.includes(value as AgentCategory);
}

function isAiBehaviorProactivityLevel(value: unknown): value is AiBehaviorProactivityLevel {
  return (
    typeof value === 'string' &&
    AI_BEHAVIOR_PROACTIVITY_LEVELS.includes(value as AiBehaviorProactivityLevel)
  );
}

function isAiBehaviorResponseStyle(value: unknown): value is AiBehaviorResponseStyle {
  return (
    typeof value === 'string' &&
    AI_BEHAVIOR_RESPONSE_STYLES.includes(value as AiBehaviorResponseStyle)
  );
}

function formatAgentCategory(category: AgentCategory): string {
  return category.replace(/-/g, ' ');
}
