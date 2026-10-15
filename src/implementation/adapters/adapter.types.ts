import type { CodingAgentProvider, ImplementationRunStatus } from '@/database/schema';

export interface McpServerAttachment {
  name: string;
  url: string;
  headers?: Record<string, string>;
}

export interface LaunchCodingAgentInput {
  prompt: string;
  repoUrl: string;
  baseBranch: string;
  mcpServers?: McpServerAttachment[];
  issueUrl?: string | null;
  prUrl?: string | null;
}

export interface LaunchCodingAgentResult {
  externalRunId: string;
  agentUrl?: string;
}

export interface CodingAgentStatus {
  status: ImplementationRunStatus;
  prUrl?: string;
  branch?: string;
  error?: string;
  /** The agent's final reply, when the vendor reports one. */
  summary?: string;
}

export interface CodingAgentAdapter {
  readonly provider: CodingAgentProvider;
  /** Whether launches accept per-run MCP servers (and so get a Collabute MCP token). */
  readonly acceptsMcpServers: boolean;
  launch(apiKey: string, input: LaunchCodingAgentInput): Promise<LaunchCodingAgentResult>;
  followUp(
    apiKey: string,
    sessionAgentId: string,
    input: LaunchCodingAgentInput,
  ): Promise<LaunchCodingAgentResult>;
  getStatus(apiKey: string, externalRunId: string): Promise<CodingAgentStatus>;
  cancel(apiKey: string, externalRunId: string): Promise<boolean>;
}
