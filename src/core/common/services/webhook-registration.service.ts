import { Injectable, Logger } from '@nestjs/common';

const LINEAR_API_URL = 'https://api.linear.app/graphql';
const JIRA_API_BASE = 'https://api.atlassian.com/ex/jira';

interface LinearWebhookResult {
  webhookId: string;
  secret: string;
}

interface JiraWebhookResult {
  webhookId: number;
}

interface LinearWebhookParams {
  webhookUrl: string;
  teamId?: string;
  allPublicTeams?: boolean;
  resourceTypes: string[];
}

interface JiraWebhookParams {
  webhookUrl: string;
  jqlFilter: string;
  events: string[];
}

@Injectable()
export class WebhookRegistrationService {
  private readonly logger = new Logger(WebhookRegistrationService.name);

  // --- Linear Methods ---

  async registerLinearWebhook(
    accessToken: string,
    params: LinearWebhookParams,
  ): Promise<LinearWebhookResult> {
    const mutation = `
      mutation WebhookCreate($input: WebhookCreateInput!) {
        webhookCreate(input: $input) {
          success
          webhook {
            id
            secret
            enabled
          }
        }
      }
    `;

    const input: Record<string, unknown> = {
      url: params.webhookUrl,
      resourceTypes: params.resourceTypes,
    };
    if (params.teamId) input.teamId = params.teamId;
    if (params.allPublicTeams) input.allPublicTeams = params.allPublicTeams;

    const result = await this.linearGraphQL<{
      webhookCreate: {
        success: boolean;
        webhook: { id: string; secret: string; enabled: boolean };
      };
    }>(accessToken, mutation, { input });

    if (!result.webhookCreate?.success || !result.webhookCreate.webhook) {
      throw new Error('Linear webhookCreate mutation failed');
    }

    const { id, secret } = result.webhookCreate.webhook;
    this.logger.log(`Linear webhook registered: ${id}`);
    return { webhookId: id, secret };
  }

  async deleteLinearWebhook(accessToken: string, webhookId: string): Promise<void> {
    const mutation = `
      mutation WebhookDelete($id: String!) {
        webhookDelete(id: $id) {
          success
        }
      }
    `;

    await this.linearGraphQL(accessToken, mutation, { id: webhookId });
    this.logger.log(`Linear webhook deleted: ${webhookId}`);
  }

  // --- Jira Methods ---

  async registerJiraWebhook(
    accessToken: string,
    cloudId: string,
    params: JiraWebhookParams,
  ): Promise<JiraWebhookResult> {
    const url = `${JIRA_API_BASE}/${cloudId}/rest/api/3/webhook`;

    const response = await fetch(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        url: params.webhookUrl,
        webhooks: [
          {
            events: params.events,
            jqlFilter: params.jqlFilter,
          },
        ],
      }),
    });

    if (!response.ok) {
      const errorText = await response.text();
      throw new Error(`Jira webhook registration failed (${response.status}): ${errorText}`);
    }

    const data = (await response.json()) as {
      webhookRegistrationResult: Array<{
        createdWebhookId?: number;
        errors?: string[];
      }>;
    };

    const result = data.webhookRegistrationResult?.[0];
    if (!result?.createdWebhookId) {
      const errors = result?.errors?.join(', ') ?? 'Unknown error';
      throw new Error(`Jira webhook registration returned no ID: ${errors}`);
    }

    this.logger.log(`Jira webhook registered: ${result.createdWebhookId}`);
    return { webhookId: result.createdWebhookId };
  }

  async deleteJiraWebhook(
    accessToken: string,
    cloudId: string,
    webhookId: string,
  ): Promise<void> {
    const url = `${JIRA_API_BASE}/${cloudId}/rest/api/3/webhook`;

    const response = await fetch(url, {
      method: 'DELETE',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        webhookIds: [Number(webhookId)],
      }),
    });

    if (!response.ok) {
      const errorText = await response.text();
      throw new Error(`Jira webhook deletion failed (${response.status}): ${errorText}`);
    }

    this.logger.log(`Jira webhook deleted: ${webhookId}`);
  }

  async refreshJiraWebhooks(
    accessToken: string,
    cloudId: string,
    webhookIds: string[],
  ): Promise<void> {
    const url = `${JIRA_API_BASE}/${cloudId}/rest/api/3/webhook/refresh`;

    const response = await fetch(url, {
      method: 'PUT',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        webhookIds: webhookIds.map(Number),
      }),
    });

    if (!response.ok) {
      const errorText = await response.text();
      throw new Error(`Jira webhook refresh failed (${response.status}): ${errorText}`);
    }

    this.logger.log(`Jira webhooks refreshed: ${webhookIds.join(', ')}`);
  }

  // --- Private Helpers ---

  private async linearGraphQL<T>(
    accessToken: string,
    query: string,
    variables: Record<string, unknown>,
  ): Promise<T> {
    const response = await fetch(LINEAR_API_URL, {
      method: 'POST',
      headers: {
        Authorization: accessToken,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ query, variables }),
    });

    if (!response.ok) {
      const errorText = await response.text();
      throw new Error(`Linear GraphQL request failed (${response.status}): ${errorText}`);
    }

    const json = (await response.json()) as { data?: T; errors?: Array<{ message: string }> };

    if (json.errors?.length) {
      throw new Error(`Linear GraphQL errors: ${json.errors.map((e) => e.message).join(', ')}`);
    }

    if (!json.data) {
      throw new Error('Linear GraphQL returned no data');
    }

    return json.data;
  }
}
