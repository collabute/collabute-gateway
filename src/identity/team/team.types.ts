import { z } from 'zod';

export const sendInvitationSchema = z.object({
  email: z.string().email(),
});

export type SendInvitationDto = z.infer<typeof sendInvitationSchema>;

export const updateMemberRoleSchema = z.object({
  role: z.enum(['member', 'pm', 'admin', 'owner']),
});

export type UpdateMemberRoleDto = z.infer<typeof updateMemberRoleSchema>;

export const updateOrgSettingsSchema = z.object({
  displayName: z.string().min(1).max(100).optional(),
  timezone: z.string().optional(),
  allowMemberInvites: z.boolean().optional(),
  requireAdminApproval: z.boolean().optional(),
  meetingAutoShareMode: z.enum(['off', 'organization', 'selected']).optional(),
  meetingAutoShareUserIds: z.array(z.string().min(1)).max(250).optional(),
  defaultTaskDestination: z.enum(['COLLABUTE', 'LINEAR', 'JIRA']).optional(),
});

export type UpdateOrgSettingsDto = z.infer<typeof updateOrgSettingsSchema>;

export const updateIntegrationSettingsSchema = z.object({
  enabled: z.boolean().optional(),
  allowedRoles: z.array(z.string()).optional(),
  config: z.record(z.string(), z.unknown()).optional(),
});

export type UpdateIntegrationSettingsDto = z.infer<typeof updateIntegrationSettingsSchema>;

export interface TeamMemberResponse {
  id: string;
  userId: string;
  name: string | null;
  email: string;
  role: string;
  jobTitle: string | null;
  image: string | null;
  joinedAt: Date;
}

export interface TeamInvitationResponse {
  id: string;
  email: string;
  role: string | null;
  status: string;
  expiresAt: Date;
  createdAt: Date;
  inviterName: string | null;
}

export interface TeamBillingErrorResponse {
  code: 'PLAN_UPGRADE_REQUIRED';
  message: string;
  requiredTier: 'starter' | 'teams' | 'businesses';
  billingTeamSize: number;
}

export interface OrgSettingsResponse {
  id: string;
  organizationId: string;
  displayName: string | null;
  timezone: string | null;
  allowMemberInvites: boolean;
  requireAdminApproval: boolean;
  meetingAutoShareMode: 'off' | 'organization' | 'selected';
  meetingAutoShareUserIds: string[];
  defaultTaskDestination: 'COLLABUTE' | 'LINEAR' | 'JIRA';
  createdAt: Date;
  updatedAt: Date;
}

export interface IntegrationSettingsResponse {
  id: string;
  organizationId: string;
  integrationType: string;
  enabled: boolean;
  allowedRoles: string[];
  config: Record<string, unknown>;
  installedBy: string | null;
  installedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface ActivityLogResponse {
  id: string;
  organizationId: string;
  actorId: string | null;
  actorName: string | null;
  actorEmail: string | null;
  action: string;
  resourceType: string;
  resourceId: string | null;
  metadata: Record<string, unknown>;
  createdAt: Date;
}
