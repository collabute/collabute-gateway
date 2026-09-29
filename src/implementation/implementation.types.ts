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

export const preflightImplementationBodySchema = z.object({
  provider: CodingAgentProviderSchema.optional(),
  repo: z.string().trim().min(1),
  branch: z.string().trim().min(1),
});

export type PreflightImplementationBody = z.infer<typeof preflightImplementationBodySchema>;

export const reviewImplementationBodySchema = z.object({
  action: z.enum(['accept', 'request_changes']),
  note: z.string().trim().min(1).optional(),
});

export type ReviewImplementationBody = z.infer<typeof reviewImplementationBodySchema>;

export interface ImplementationReviewCheckDto {
  name: string;
  conclusion: string | null;
}

export interface ImplementationReviewDto {
  runId: string;
  status: ImplementationRunStatus;
  prUrl: string | null;
  agentUrl: string | null;
  repoFullName: string;
  branch: string | null;
  available: boolean;
  unavailableReason: string | null;
  title: string | null;
  summary: string | null;
  filesChanged: number | null;
  additions: number | null;
  deletions: number | null;
  ci: ImplementationReviewCheckDto[];
}

export interface ImplementationReviewActionDto {
  run: ImplementationRunDto;
  proposal: ImplementationProposalDto | null;
}

export interface ImplementationPreflightDto {
  ok: boolean;
  provider: CodingAgentProvider | null;
  repoFullName: string;
  branch: string;
  errors: string[];
}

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
  sessionAgentId?: string | null;
  agentUrl?: string | null;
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
  agentUrl: string | null;
  error: string | null;
  createdAt: string;
  updatedAt: string;
}

export { CODING_AGENT_PROVIDERS, IMPLEMENTATION_RUN_STATUSES };
export type { CodingAgentProvider, ImplementationRunStatus };
