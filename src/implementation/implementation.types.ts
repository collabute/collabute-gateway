import { z } from 'zod';
import {
  AGENT_WRITE_PROPOSAL_ACTION,
  CODING_AGENT_PROVIDERS,
  IMPLEMENTATION_RUN_STATUSES,
  type CodingAgentProvider,
  type ImplementationRunStatus,
} from '@/database/schema';
import { CodingAgentProviderSchema } from '@/integrations/coding-agents/coding-agents.types';
import {
  IMPLEMENTATION_LAUNCH_EVENT,
  type ImplementationLaunchEventData,
} from '@/jobs/inngest/inngest.types';

export { IMPLEMENTATION_LAUNCH_EVENT };
export type { ImplementationLaunchEventData };

export const createImplementationBodySchema = z
  .object({
    taskId: z.string().trim().min(1).optional(),
    title: z.string().trim().min(1).optional(),
    prompt: z.string().trim().min(1).optional(),
    provider: CodingAgentProviderSchema.optional(),
    repo: z.string().trim().min(1).optional(),
    branch: z.string().trim().min(1).optional(),
    followUp: z.boolean().optional(),
    runId: z.string().trim().min(1).optional(),
  })
  .refine((body) => Boolean(body.taskId || body.title || body.prompt), {
    message: 'Describe the work to implement.',
  });

export type CreateImplementationBody = z.infer<typeof createImplementationBodySchema>;

export interface LaunchImplementationPayload {
  taskId: string;
  provider: CodingAgentProvider;
  repoFullName: string;
  baseBranch: string;
  prompt: string;
  issueUrl?: string | null;
  meetingId?: string | null;
  prUrl?: string | null;
  followUp?: boolean;
}

export interface ImplementationProposalDto {
  proposalId: string;
  status: string;
  autoApproved: boolean;
  actionType: typeof AGENT_WRITE_PROPOSAL_ACTION.LAUNCH_IMPLEMENTATION;
  provider: CodingAgentProvider;
  repoFullName: string;
  branch: string;
  taskId: string;
}

export interface ImplementationListDto {
  items: ImplementationRunDto[];
  pendingProposal: ImplementationProposalDto | null;
}

export interface ImplementationRunDto {
  id: string;
  taskId: string;
  proposalId: string;
  provider: CodingAgentProvider;
  status: ImplementationRunStatus;
  repoFullName: string;
  branch: string | null;
  prUrl: string | null;
  externalRunId: string | null;
  error: string | null;
  createdAt: string;
  updatedAt: string;
}

export { CODING_AGENT_PROVIDERS, IMPLEMENTATION_RUN_STATUSES };
export type { CodingAgentProvider, ImplementationRunStatus };
