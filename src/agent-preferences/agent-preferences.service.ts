import { Injectable, Logger, BadRequestException, NotFoundException } from '@nestjs/common';
import { DrizzleService } from '@/database/drizzle.service';
import {
  agentPreference,
  AGENT_CATEGORIES,
  type AgentCategory,
} from '@/database/schema';
import { eq, and } from 'drizzle-orm';

export interface AgentPreferenceResponse {
  category: AgentCategory;
  autonomyLevel: number;
  enabled: boolean;
}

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
