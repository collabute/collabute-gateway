import {
  BadRequestException,
  Injectable,
  Logger,
  UnauthorizedException,
} from '@nestjs/common';
import { createHmac, timingSafeEqual } from 'crypto';
import { eq } from 'drizzle-orm';
import { ConfigService } from '@/config/config.service';
import { DrizzleService } from '@/database/drizzle.service';
import {
  linearAgentInstallations,
  linearAgentSessions,
} from '@/database/schema';
import { LinearAgentActivityService } from './linear-agent-activity.service';
import type {
  AgentChatRequest,
  AgentInstallation,
  AgentSessionWebhook,
  ChatStreamEvent,
} from './linear.types';
import { AgentSessionWebhookSchema } from './linear.types';

@Injectable()
export class LinearAgentService {
  private readonly logger = new Logger(LinearAgentService.name);
  private readonly meetingServiceUrl: string;
  private readonly internalServiceKey: string;

  constructor(
    private readonly configService: ConfigService,
    private readonly drizzle: DrizzleService,
    private readonly activityService: LinearAgentActivityService,
  ) {
    this.meetingServiceUrl =
      this.configService.get('MEETING_SERVICE_URL') ?? 'http://localhost:3001';
    this.internalServiceKey =
      this.configService.get('INTERNAL_SERVICE_KEY') ?? '';
  }

  /**
   * Handle incoming webhook from Linear.
   */
  async handleWebhook(
    payload: string,
    signatureHeader?: string,
  ): Promise<void> {
    // Parse payload
    let webhookData: AgentSessionWebhook;
    try {
      const parsed = JSON.parse(payload);
      webhookData = AgentSessionWebhookSchema.parse(parsed);
    } catch (error) {
      this.logger.warn('Failed to parse webhook payload', error);
      throw new BadRequestException('Invalid webhook payload');
    }

    // Find installation by app user ID
    const installation = await this.findInstallationByAppUserId(
      webhookData.appUserId,
    );
    if (!installation) {
      this.logger.warn(
        `No installation found for app user ${webhookData.appUserId}`,
      );
      throw new UnauthorizedException('Unknown agent installation');
    }

    // Validate signature if webhook secret is configured
    if (installation.webhookSecret && signatureHeader) {
      if (
        !this.isValidSignature(payload, signatureHeader, installation.webhookSecret)
      ) {
        throw new BadRequestException('Invalid webhook signature');
      }
    }

    // Decrypt access token
    const accessToken = this.decryptToken(installation.accessToken);

    // Handle based on action type
    if (webhookData.action === 'created') {
      await this.handleSessionCreated(webhookData, installation, accessToken);
    } else if (webhookData.action === 'prompted') {
      await this.handleSessionPrompted(webhookData, installation, accessToken);
    }
  }

  /**
   * Handle new agent session (mention or delegation).
   */
  private async handleSessionCreated(
    webhook: AgentSessionWebhook,
    installation: AgentInstallation,
    accessToken: string,
  ): Promise<void> {
    const { agentSession } = webhook;
    this.logger.log(
      `New agent session ${agentSession.id} for issue ${agentSession.issue?.identifier}`,
    );

    // CRITICAL: Emit thought within 10 seconds
    await this.activityService.emitThought(
      accessToken,
      agentSession.id,
      'Analyzing the issue and gathering context...',
      true, // Ephemeral - will be replaced
    );

    // Create session record
    const conversationId = `linear-agent-${agentSession.id}`;
    await this.drizzle.db.insert(linearAgentSessions).values({
      linearSessionId: agentSession.id,
      installationId: installation.id,
      linearIssueId: agentSession.issue?.id,
      linearIssueIdentifier: agentSession.issue?.identifier,
      linearIssueTitle: agentSession.issue?.title,
      conversationId,
    });

    // Process with AI
    await this.processWithAI(
      accessToken,
      agentSession.id,
      conversationId,
      agentSession.promptContext ?? '',
      webhook.guidance,
      agentSession.issue,
      installation,
    );
  }

  /**
   * Handle follow-up prompt in existing session.
   */
  private async handleSessionPrompted(
    webhook: AgentSessionWebhook,
    installation: AgentInstallation,
    accessToken: string,
  ): Promise<void> {
    const { agentSession, agentActivity } = webhook;
    const userMessage = agentActivity?.body ?? '';

    this.logger.log(
      `Session prompted ${agentSession.id}: "${userMessage.substring(0, 50)}..."`,
    );

    // Acknowledge receipt
    await this.activityService.emitThought(
      accessToken,
      agentSession.id,
      'Processing your request...',
      true,
    );

    // Find existing session
    const [session] = await this.drizzle.db
      .select()
      .from(linearAgentSessions)
      .where(eq(linearAgentSessions.linearSessionId, agentSession.id))
      .limit(1);

    const conversationId =
      session?.conversationId ?? `linear-agent-${agentSession.id}`;

    // Process with AI (include user message in context)
    const context = `${agentSession.promptContext ?? ''}\n\nUser follow-up: ${userMessage}`;
    await this.processWithAI(
      accessToken,
      agentSession.id,
      conversationId,
      context,
      webhook.guidance,
      agentSession.issue,
      installation,
    );
  }

  /**
   * Process the session with AI via meeting service.
   */
  private async processWithAI(
    accessToken: string,
    sessionId: string,
    conversationId: string,
    promptContext: string,
    guidance: string | undefined,
    issue:
      | { id: string; identifier: string; title: string; description?: string }
      | undefined,
    installation: AgentInstallation,
  ): Promise<void> {
    try {
      // Build system context
      const systemContext = this.buildSystemContext(promptContext, guidance);

      const chatRequest: AgentChatRequest = {
        message: systemContext,
        conversationId,
        history: [],
        linearContext: issue
          ? {
              issueId: issue.id,
              issueIdentifier: issue.identifier,
              issueTitle: issue.title,
              issueDescription: issue.description,
            }
          : undefined,
      };

      const response = await fetch(
        `${this.meetingServiceUrl}/api/chat/agent-stream`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-internal-service-key': this.internalServiceKey,
            'x-organization-id': installation.organizationId,
          },
          body: JSON.stringify(chatRequest),
        },
      );

      if (!response.ok) {
        const errorText = await response.text();
        this.logger.error(
          `Meeting service error: ${response.status} - ${errorText}`,
        );
        await this.activityService.emitError(
          accessToken,
          sessionId,
          'Sorry, I encountered an error while processing your request. Please try again.',
        );
        return;
      }

      // Process SSE stream
      await this.processStreamResponse(accessToken, sessionId, response);
    } catch (error) {
      this.logger.error('Error processing with AI:', error);
      await this.activityService.emitError(
        accessToken,
        sessionId,
        'Sorry, I encountered an unexpected error. Please try again later.',
      );

      // Update session status
      await this.drizzle.db
        .update(linearAgentSessions)
        .set({
          status: 'ERROR',
          errorMessage: error instanceof Error ? error.message : 'Unknown error',
        })
        .where(eq(linearAgentSessions.linearSessionId, sessionId));
    }
  }

  /**
   * Process SSE stream from meeting service and emit activities.
   */
  private async processStreamResponse(
    accessToken: string,
    sessionId: string,
    response: Response,
  ): Promise<void> {
    const reader = response.body?.getReader();
    if (!reader) {
      await this.activityService.emitError(
        accessToken,
        sessionId,
        'Failed to read response stream.',
      );
      return;
    }

    const decoder = new TextDecoder();
    let buffer = '';
    let fullResponse = '';
    const toolCalls: Array<{ name: string; args: string }> = [];

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;

        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop() ?? '';

        for (const line of lines) {
          if (!line.startsWith('data: ')) continue;
          const data = line.slice(6).trim();
          if (data === '[DONE]') continue;

          try {
            const event = JSON.parse(data) as ChatStreamEvent;
            await this.handleStreamEvent(
              accessToken,
              sessionId,
              event,
              fullResponse,
              toolCalls,
            );

            if (event.type === 'chunk' && event.content) {
              fullResponse += event.content;
            }
            if (event.type === 'tool_call' && event.toolName) {
              toolCalls.push({
                name: event.toolName,
                args: JSON.stringify(event.toolArgs ?? {}),
              });
            }
          } catch {
            // Skip invalid JSON
          }
        }
      }

      // Emit final response
      if (fullResponse) {
        await this.activityService.emitResponse(
          accessToken,
          sessionId,
          fullResponse,
        );
      }

      // Update session as completed
      await this.drizzle.db
        .update(linearAgentSessions)
        .set({ status: 'COMPLETED', completedAt: new Date() })
        .where(eq(linearAgentSessions.linearSessionId, sessionId));
    } finally {
      reader.releaseLock();
    }
  }

  /**
   * Handle individual stream events and emit corresponding activities.
   */
  private async handleStreamEvent(
    accessToken: string,
    sessionId: string,
    event: ChatStreamEvent,
    _currentResponse: string,
    _toolCalls: Array<{ name: string; args: string }>,
  ): Promise<void> {
    switch (event.type) {
      case 'tool_call':
        if (event.toolName) {
          await this.activityService.emitAction(
            accessToken,
            sessionId,
            this.formatToolName(event.toolName),
            JSON.stringify(event.toolArgs ?? {}).substring(0, 100),
          );
        }
        break;

      case 'tool_result':
        // Tool result is included in the final response
        break;

      case 'error':
        await this.activityService.emitError(
          accessToken,
          sessionId,
          event.error ?? 'An error occurred during processing.',
        );
        break;
    }
  }

  /**
   * Build system context from Linear prompt context and guidance.
   */
  private buildSystemContext(promptContext: string, guidance?: string): string {
    let context = `You are Collabute, an AI assistant integrated into Linear. 
A user has @mentioned you or delegated an issue to you.

Here is the context from Linear:
${promptContext}`;

    if (guidance) {
      context += `\n\nWorkspace guidance for agents:\n${guidance}`;
    }

    context += `\n\nBased on this context:
1. Analyze the issue and any related meeting context
2. Provide helpful insights, suggest next steps, or take requested actions
3. If you can create sub-issues or update the issue, do so when appropriate
4. Keep your response concise but informative
5. Use markdown formatting for readability`;

    return context;
  }

  /**
   * Format tool name for display.
   */
  private formatToolName(toolName: string): string {
    return toolName
      .replace(/([A-Z])/g, ' $1')
      .replace(/^./, (str) => str.toUpperCase())
      .trim();
  }

  /**
   * Find installation by Linear app user ID.
   */
  private async findInstallationByAppUserId(
    appUserId: string,
  ): Promise<AgentInstallation | null> {
    const [installation] = await this.drizzle.db
      .select()
      .from(linearAgentInstallations)
      .where(eq(linearAgentInstallations.linearAppUserId, appUserId))
      .limit(1);

    if (!installation || !installation.isActive) {
      return null;
    }

    return {
      id: installation.id,
      organizationId: installation.organizationId,
      linearAppUserId: installation.linearAppUserId,
      linearOrganizationId: installation.linearOrganizationId,
      linearOrganizationName: installation.linearOrganizationName,
      accessToken: installation.accessToken,
      webhookSecret: installation.webhookSecret,
      teamIds: (installation.teamIds as string[]) ?? [],
      isActive: installation.isActive,
    };
  }

  /**
   * Validate webhook signature.
   */
  private isValidSignature(
    payload: string,
    signatureHeader: string,
    secret: string,
  ): boolean {
    const expected = createHmac('sha256', secret).update(payload).digest('hex');
    const expectedBuffer = Buffer.from(expected);
    const signatureBuffer = Buffer.from(signatureHeader);

    if (expectedBuffer.length !== signatureBuffer.length) {
      return false;
    }

    return timingSafeEqual(expectedBuffer, signatureBuffer);
  }

  /**
   * Simple token decryption.
   */
  private decryptToken(encryptedToken: string): string {
    return Buffer.from(encryptedToken, 'base64').toString('utf-8');
  }
}
