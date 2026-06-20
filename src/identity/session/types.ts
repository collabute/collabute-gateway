export interface SealedSession {
  accessToken: string;
  refreshToken: string;
  userId: string;
  expiresAt: number;
}

export interface SessionUser {
  id: string;
  workosId: string;
  email: string;
  name: string | null;
  image: string | null;
  organizationId?: string;
}

export interface RequestUser {
  id: string;
  email: string;
  name: string | null;
  jobTitle?: string | null;
  image: string | null;
  emailVerified: boolean | null;
  createdAt: Date;
  updatedAt: Date;
  session: {
    id: string;
    userId: string;
    token: string;
    expiresAt: Date;
    createdAt: Date;
    updatedAt: Date;
    ipAddress: string | null;
    userAgent: string | null;
    activeOrganizationId: string | null;
  };
  activeOrganizationId: string | null;
  organizationName?: string | null;
  membership: {
    id: string;
    organizationId: string;
    userId: string;
    role: string;
    createdAt: Date;
  } | null;
  /** Effective permissions for the user based on their role */
  permissions: readonly string[];
  slackIdentity: {
    id: string;
    userId: string;
    workspaceId: string;
    slackUserId: string;
    slackUsername: string | null;
    slackEmail: string | null;
    slackDisplayName: string | null;
    slackAvatar: string | null;
    createdAt: Date;
    updatedAt: Date;
  } | null;
}
