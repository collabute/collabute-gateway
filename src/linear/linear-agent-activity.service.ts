import { Injectable, Logger } from '@nestjs/common';
import type {
  AgentActivityContent,
  LinearActivityCreateResponse,
} from './linear.types';

const LINEAR_API_URL = 'https://api.linear.app/graphql';

const AGENT_ACTIVITY_CREATE_MUTATION = `
  mutation AgentActivityCreate($input: AgentActivityCreateInput!) {
    agentActivityCreate(input: $input) {
      success
      agentActivity {
        id
      }
    }
  }
`;

const AGENT_SESSION_UPDATE_MUTATION = `
  mutation AgentSessionUpdate($id: String!, $input: AgentSessionUpdateInput!) {
    agentSessionUpdate(id: $id, input: $input) {
      success
    }
  }
`;

@Injectable()
export class LinearAgentActivityService {
  private readonly logger = new Logger(LinearAgentActivityService.name);

  /**
   * Emit an agent activity to a Linear session.
   * This is how the agent communicates its progress to the user.
   */
  async emitActivity(
    accessToken: string,
    sessionId: string,
    content: AgentActivityContent,
    options?: { ephemeral?: boolean },
  ): Promise<{ success: boolean; activityId?: string }> {
    try {
      const response = await fetch(LINEAR_API_URL, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${accessToken}`,
        },
        body: JSON.stringify({
          query: AGENT_ACTIVITY_CREATE_MUTATION,
          variables: {
            input: {
              agentSessionId: sessionId,
              content,
              ephemeral: options?.ephemeral,
            },
          },
        }),
      });

      if (!response.ok) {
        const text = await response.text();
        this.logger.error(`Linear API error: ${response.status} - ${text}`);
        return { success: false };
      }

      const result = (await response.json()) as LinearActivityCreateResponse;

      if (result.errors?.length) {
        this.logger.error('Linear GraphQL errors:', result.errors);
        return { success: false };
      }

      const activityData = result.data?.agentActivityCreate;
      if (!activityData?.success) {
        this.logger.error('Failed to create agent activity');
        return { success: false };
      }

      return {
        success: true,
        activityId: activityData.agentActivity?.id,
      };
    } catch (error) {
      this.logger.error('Error emitting agent activity:', error);
      return { success: false };
    }
  }

  /**
   * Emit a thought activity (acknowledgment that agent is working).
   * Must be sent within 10 seconds of receiving the webhook.
   */
  async emitThought(
    accessToken: string,
    sessionId: string,
    body: string,
    ephemeral = false,
  ): Promise<{ success: boolean }> {
    return this.emitActivity(
      accessToken,
      sessionId,
      { type: 'thought', body },
      { ephemeral },
    );
  }

  /**
   * Emit an action activity (tool call in progress or completed).
   */
  async emitAction(
    accessToken: string,
    sessionId: string,
    action: string,
    parameter: string,
    result?: string,
  ): Promise<{ success: boolean }> {
    return this.emitActivity(accessToken, sessionId, {
      type: 'action',
      action,
      parameter,
      result,
    });
  }

  /**
   * Emit an elicitation activity (requesting user input).
   */
  async emitElicitation(
    accessToken: string,
    sessionId: string,
    body: string,
  ): Promise<{ success: boolean }> {
    return this.emitActivity(accessToken, sessionId, {
      type: 'elicitation',
      body,
    });
  }

  /**
   * Emit a response activity (final answer/completion).
   */
  async emitResponse(
    accessToken: string,
    sessionId: string,
    body: string,
  ): Promise<{ success: boolean }> {
    return this.emitActivity(accessToken, sessionId, {
      type: 'response',
      body,
    });
  }

  /**
   * Emit an error activity.
   */
  async emitError(
    accessToken: string,
    sessionId: string,
    body: string,
  ): Promise<{ success: boolean }> {
    return this.emitActivity(accessToken, sessionId, {
      type: 'error',
      body,
    });
  }

  /**
   * Update the agent session with external URLs or plan.
   */
  async updateSession(
    accessToken: string,
    sessionId: string,
    update: {
      externalUrls?: Array<{ label: string; url: string }>;
      plan?: Array<{
        content: string;
        status: 'pending' | 'inProgress' | 'completed' | 'canceled';
      }>;
    },
  ): Promise<{ success: boolean }> {
    try {
      const response = await fetch(LINEAR_API_URL, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${accessToken}`,
        },
        body: JSON.stringify({
          query: AGENT_SESSION_UPDATE_MUTATION,
          variables: {
            id: sessionId,
            input: update,
          },
        }),
      });

      if (!response.ok) {
        const text = await response.text();
        this.logger.error(`Linear API error: ${response.status} - ${text}`);
        return { success: false };
      }

      const result = (await response.json()) as {
        data?: { agentSessionUpdate: { success: boolean } };
        errors?: Array<{ message: string }>;
      };

      if (result.errors?.length) {
        this.logger.error('Linear GraphQL errors:', result.errors);
        return { success: false };
      }

      return { success: result.data?.agentSessionUpdate?.success ?? false };
    } catch (error) {
      this.logger.error('Error updating agent session:', error);
      return { success: false };
    }
  }
}
