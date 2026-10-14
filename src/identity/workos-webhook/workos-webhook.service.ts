import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { WorkOS } from '@workos-inc/node';
import { createHmac, timingSafeEqual } from 'crypto';
import { and, eq } from 'drizzle-orm';
import { ConfigService } from '@/core/config/config.service';
import { DrizzleService } from '@/database/drizzle.service';
import { invitation, member } from '@/database/schema';
import { JITProvisioningService } from '@/identity/session/services/jit-provisioning.service';
import { BillingService } from '@/commerce/billing/billing.service';
import { AgentAccessService } from '@/agent/agent-access/agent-access.service';

interface WorkosWebhookEvent {
  id: string;
  event: string;
  data: Record<string, unknown>;
}

interface WorkosUser {
  id: string;
  email: string;
  firstName: string | null;
  lastName: string | null;
  profilePictureUrl?: string | null;
}

@Injectable()
export class WorkosWebhookService {
  private readonly logger = new Logger(WorkosWebhookService.name);
  private readonly workos: WorkOS;
  private readonly webhookSecret: string;

  constructor(
    private readonly configService: ConfigService,
    private readonly drizzle: DrizzleService,
    private readonly jitProvisioning: JITProvisioningService,
    private readonly billingService: BillingService,
    private readonly agentAccess: AgentAccessService,
  ) {
    this.workos = new WorkOS(this.configService.get('WORKOS_API_KEY'));
    this.webhookSecret = this.configService.get('WORKOS_WEBHOOK_SECRET');
  }

  async handleWebhook(payload: string, signatureHeader?: string): Promise<void> {
    if (!signatureHeader) {
      throw new BadRequestException('Missing WorkOS signature header');
    }

    if (!this.isValidSignature(payload, signatureHeader)) {
      throw new BadRequestException('Invalid WorkOS signature');
    }

    let event: WorkosWebhookEvent;
    try {
      event = JSON.parse(payload) as WorkosWebhookEvent;
    } catch (error) {
      this.logger.warn('Failed to parse WorkOS webhook payload', error);
      throw new BadRequestException('Invalid webhook payload');
    }

    await this.handleEvent(event);
  }

  private async handleEvent(event: WorkosWebhookEvent): Promise<void> {
    const eventType = this.normalizeEventType(event.event);

    switch (eventType) {
      case 'invitation.accepted':
        await this.handleInvitationAccepted(event.data);
        return;
      case 'invitation.revoked':
        await this.handleInvitationStatus(event.data, 'revoked');
        return;
      case 'invitation.expired':
        await this.handleInvitationStatus(event.data, 'expired');
        return;
      case 'organization_membership.created':
      case 'organization_membership.updated':
        await this.handleMembershipEvent(event.data);
        return;
      case 'organization_membership.deleted':
        await this.removeMembership(event.data);
        return;
      case 'user.created':
      case 'user.updated':
        await this.handleUserProfileEvent(event.data);
        return;
      default:
        this.logger.debug(`Ignoring WorkOS event: ${event.event}`);
    }
  }

  private async handleUserProfileEvent(data: Record<string, unknown>): Promise<void> {
    const userId = this.getString(data, ['id', 'user_id', 'userId']);
    if (!userId) {
      this.logger.warn('WorkOS user event missing user id');
      return;
    }

    const workosUser = (await this.workos.userManagement.getUser(userId)) as WorkosUser;
    await this.jitProvisioning.provisionUser(
      workosUser.id,
      workosUser.email,
      this.formatName(workosUser.firstName, workosUser.lastName),
      workosUser.profilePictureUrl ?? null,
    );
  }

  private async handleInvitationAccepted(data: Record<string, unknown>): Promise<void> {
    await this.handleInvitationStatus(data, 'accepted');

    const organizationId = this.getString(data, ['organization_id', 'organizationId']);
    const userId = this.getString(data, ['user_id', 'userId']);

    if (!organizationId || !userId) {
      return;
    }

    await this.provisionMembership(userId, organizationId);
  }

  private async handleInvitationStatus(
    data: Record<string, unknown>,
    status: 'accepted' | 'revoked' | 'expired',
  ): Promise<void> {
    const invitationId = this.getString(data, ['id', 'invitation_id', 'invitationId']);
    const organizationId = this.getString(data, ['organization_id', 'organizationId']);
    const email = this.getString(data, ['email']);

    if (invitationId) {
      await this.updateInvitationStatusById(invitationId, status);
      if (organizationId && status !== 'accepted') {
        this.billingService.scheduleSeatQuantitySync(organizationId);
      }
      return;
    }

    if (organizationId && email) {
      await this.updateInvitationStatusByEmail(organizationId, email, status);
      if (status !== 'accepted') {
        this.billingService.scheduleSeatQuantitySync(organizationId);
      }
      return;
    }

    this.logger.warn('WorkOS invitation event missing identifiers');
  }

  private async handleMembershipEvent(data: Record<string, unknown>): Promise<void> {
    // WorkOS membership statuses: active | inactive | pending.
    // Only a deactivated membership removes the local member row; a pending one
    // is an unaccepted invite and is already counted as a seat via invitations.
    const status = this.getString(data, ['status']);
    if (status === 'inactive') {
      await this.removeMembership(data);
      return;
    }
    if (status === 'pending') {
      return;
    }

    const organizationId = this.getString(data, ['organization_id', 'organizationId']);
    const userId = this.getString(data, ['user_id', 'userId']);

    if (!organizationId || !userId) {
      this.logger.warn('WorkOS membership event missing identifiers');
      return;
    }

    await this.provisionMembership(userId, organizationId);
  }

  private async removeMembership(data: Record<string, unknown>): Promise<void> {
    const organizationId = this.getString(data, ['organization_id', 'organizationId']);
    const userId = this.getString(data, ['user_id', 'userId']);
    if (!organizationId || !userId) {
      this.logger.warn('WorkOS membership removal event missing identifiers');
      return;
    }

    await this.drizzle.db
      .delete(member)
      .where(
        and(
          eq(member.organizationId, organizationId),
          eq(member.userId, userId),
        ),
      );
    await this.agentAccess.revokeAllForMember(userId, organizationId);
    this.billingService.scheduleSeatQuantitySync(organizationId);
  }

  private async provisionMembership(userId: string, organizationId: string): Promise<void> {
    try {
      const workosUser = (await this.workos.userManagement.getUser(userId)) as WorkosUser;
      const name = this.formatName(workosUser.firstName, workosUser.lastName);
      const image = workosUser.profilePictureUrl ?? null;

      await this.jitProvisioning.provisionUser(
        workosUser.id,
        workosUser.email,
        name,
        image,
        organizationId,
      );

      await this.updateInvitationStatusByEmail(organizationId, workosUser.email, 'accepted');
      this.billingService.scheduleSeatQuantitySync(organizationId);
    } catch (error) {
      this.logger.error('Failed to provision membership from WorkOS webhook', error);
    }
  }

  private async updateInvitationStatusById(
    invitationId: string,
    status: 'accepted' | 'revoked' | 'expired',
  ): Promise<void> {
    await this.drizzle.db.update(invitation).set({ status }).where(eq(invitation.id, invitationId));
  }

  private async updateInvitationStatusByEmail(
    organizationId: string,
    email: string,
    status: 'accepted' | 'revoked' | 'expired',
  ): Promise<void> {
    // Only update invitations that were actually sent via WorkOS (status='pending').
    // Never touch 'pending_approval' entries — those are local requests awaiting admin review.
    await this.drizzle.db
      .update(invitation)
      .set({ status })
      .where(
        and(
          eq(invitation.organizationId, organizationId),
          eq(invitation.email, email),
          eq(invitation.status, 'pending'),
        ),
      );
  }

  private normalizeEventType(eventType: string): string {
    return eventType.replace(/^user_management\./, '');
  }

  private formatName(firstName: string | null, lastName: string | null): string | null {
    const combined = [firstName, lastName].filter(Boolean).join(' ').trim();
    return combined.length > 0 ? combined : null;
  }

  private getString(data: Record<string, unknown>, keys: string[]): string | null {
    for (const key of keys) {
      const value = data[key];
      if (typeof value === 'string' && value.trim().length > 0) {
        return value;
      }
    }
    return null;
  }

  private isValidSignature(payload: string, signatureHeader: string): boolean {
    const { timestamp, signature } = this.parseSignatureHeader(signatureHeader);
    if (!timestamp || !signature) {
      return false;
    }

    const timestampMs = this.normalizeTimestamp(timestamp);
    const toleranceMs = 5 * 60 * 1000;
    if (Math.abs(Date.now() - timestampMs) > toleranceMs) {
      return false;
    }

    const signedPayload = `${timestamp}.${payload}`;
    const expected = createHmac('sha256', this.webhookSecret).update(signedPayload).digest('hex');

    const expectedBuffer = Buffer.from(expected);
    const signatureBuffer = Buffer.from(signature);

    if (expectedBuffer.length !== signatureBuffer.length) {
      return false;
    }

    return timingSafeEqual(expectedBuffer, signatureBuffer);
  }

  private parseSignatureHeader(header: string): {
    timestamp: string | null;
    signature: string | null;
  } {
    const parts = header.split(',').map((part) => part.trim());
    const values = new Map<string, string>();

    for (const part of parts) {
      const [key, value] = part.split('=');
      if (key && value) {
        values.set(key, value);
      }
    }

    return {
      timestamp: values.get('t') ?? null,
      signature: values.get('v1') ?? null,
    };
  }

  private normalizeTimestamp(timestamp: string): number {
    const parsed = Number(timestamp);
    if (!Number.isFinite(parsed)) {
      return 0;
    }
    return parsed < 1e12 ? parsed * 1000 : parsed;
  }
}
