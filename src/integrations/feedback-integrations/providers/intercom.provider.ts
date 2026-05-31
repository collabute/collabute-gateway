import { Injectable, Logger } from '@nestjs/common';

export interface IntercomConversation {
  id: string;
  type: string;
  title: string;
  state: string;
  open: boolean;
  read: boolean;
  created_at: number;
  updated_at: number;
  source: {
    type: string;
    delivered_as: string;
    subject: string;
    body: string;
    author: {
      id: string;
      type: string;
      name: string;
      email: string;
    };
  };
  contacts: {
    contacts: Array<{
      id: string;
      type: string;
    }>;
  };
  statistics: {
    time_to_assignment: number;
    time_to_admin_reply: number;
    time_to_first_close: number;
    time_to_last_close: number;
    median_time_to_reply: number;
  };
}

export interface IntercomMessage {
  id: string;
  type: string;
  body: string;
  created_at: number;
  author: {
    id: string;
    type: string;
    name: string;
    email?: string;
  };
}

@Injectable()
export class IntercomProvider {
  private readonly logger = new Logger(IntercomProvider.name);
  private readonly baseUrl = 'https://api.intercom.io';

  /**
   * Get conversations
   */
  async getConversations(
    accessToken: string,
    options: {
      open?: boolean;
      limit?: number;
    } = {},
  ): Promise<IntercomConversation[]> {
    const params = new URLSearchParams();

    if (options.open !== undefined) {
      params.append('open', options.open.toString());
    }
    if (options.limit) {
      params.append('per_page', options.limit.toString());
    }

    try {
      const response = await fetch(`${this.baseUrl}/conversations?${params}`, {
        headers: {
          Authorization: `Bearer ${accessToken}`,
          Accept: 'application/json',
          'Intercom-Version': '2.10',
        },
      });

      if (!response.ok) {
        throw new Error(`Intercom API error: ${response.status}`);
      }

      const data = await response.json();
      return data.conversations || [];
    } catch (error) {
      this.logger.error('Failed to fetch Intercom conversations', error);
      throw error;
    }
  }

  /**
   * Get conversation messages
   */
  async getConversationMessages(
    conversationId: string,
    accessToken: string,
  ): Promise<IntercomMessage[]> {
    try {
      const response = await fetch(
        `${this.baseUrl}/conversations/${conversationId}?display_as=plaintext`,
        {
          headers: {
            Authorization: `Bearer ${accessToken}`,
            Accept: 'application/json',
            'Intercom-Version': '2.10',
          },
        },
      );

      if (!response.ok) {
        throw new Error(`Intercom API error: ${response.status}`);
      }

      const data = await response.json();

      // Extract messages from conversation parts
      const messages: IntercomMessage[] = [];

      if (data.source) {
        messages.push({
          id: data.id + '_source',
          type: 'source',
          body: data.source.body,
          created_at: data.created_at,
          author: data.source.author,
        });
      }

      if (data.conversation_parts?.conversation_parts) {
        for (const part of data.conversation_parts.conversation_parts) {
          if (part.body) {
            messages.push({
              id: part.id,
              type: part.part_type,
              body: part.body,
              created_at: part.created_at,
              author: part.author,
            });
          }
        }
      }

      return messages;
    } catch (error) {
      this.logger.error(
        `Failed to fetch Intercom messages for conversation ${conversationId}`,
        error,
      );
      throw error;
    }
  }

  /**
   * Get contacts (users)
   */
  async getContact(
    contactId: string,
    accessToken: string,
  ): Promise<{ id: string; email: string; name: string }> {
    try {
      const response = await fetch(`${this.baseUrl}/contacts/${contactId}`, {
        headers: {
          Authorization: `Bearer ${accessToken}`,
          Accept: 'application/json',
          'Intercom-Version': '2.10',
        },
      });

      if (!response.ok) {
        throw new Error(`Intercom API error: ${response.status}`);
      }

      const data = await response.json();
      return {
        id: data.id,
        email: data.email || '',
        name: data.name || '',
      };
    } catch (error) {
      this.logger.error(`Failed to fetch Intercom contact ${contactId}`, error);
      throw error;
    }
  }

  /**
   * Setup webhook subscription
   */
  async setupWebhook(
    accessToken: string,
    webhookUrl: string,
    topics: string[] = ['conversation.user.created', 'conversation.user.replied'],
  ): Promise<string> {
    try {
      const response = await fetch(`${this.baseUrl}/subscriptions`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
          Accept: 'application/json',
          'Intercom-Version': '2.10',
        },
        body: JSON.stringify({
          service_type: 'web',
          url: webhookUrl,
          topics,
        }),
      });

      if (!response.ok) {
        throw new Error(`Intercom API error: ${response.status}`);
      }

      const data = await response.json();
      return data.id;
    } catch (error) {
      this.logger.error('Failed to setup Intercom webhook', error);
      throw error;
    }
  }

  /**
   * Convert conversation to feedback format
   */
  formatConversationAsFeedback(
    conversation: IntercomConversation,
    messages: IntercomMessage[],
  ): {
    sourceId: string;
    title: string;
    content: string;
    submittedByEmail: string;
    submittedByName: string;
    submittedAt: Date;
    externalMetadata: Record<string, unknown>;
  } {
    const allText = messages.map((m) => m.body).join('\n\n');
    const title = conversation.source?.subject || `Support Conversation ${conversation.id}`;

    return {
      sourceId: conversation.id,
      title,
      content: allText,
      submittedByEmail: conversation.source?.author?.email || '',
      submittedByName: conversation.source?.author?.name || '',
      submittedAt: new Date(conversation.created_at * 1000),
      externalMetadata: {
        state: conversation.state,
        open: conversation.open,
        statistics: conversation.statistics,
        messageCount: messages.length,
      },
    };
  }
}
