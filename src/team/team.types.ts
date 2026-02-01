import { z } from 'zod';

export const sendInvitationSchema = z.object({
  email: z.string().email(),
});

export type SendInvitationDto = z.infer<typeof sendInvitationSchema>;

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
