export interface NotionStatus {
  connected: boolean;
  workspaceName?: string;
  workspaceIcon?: string;
}

export interface NotionOAuthCallbackResult {
  status: 'success' | 'error';
  error?: string;
  returnTo?: 'mobile' | 'web';
}

export interface NotionInternalStatus {
  status: 'connected' | 'not_connected';
  workspaceName?: string;
}

/**
 * Thrown by NotionApiService when Notion rejects the stored token (revoked
 * in Notion's UI). The MCP registry converts this into a connect prompt.
 */
export class NotionNotConnectedError extends Error {
  constructor(message = 'Notion is not connected') {
    super(message);
    this.name = 'NotionNotConnectedError';
  }
}

export interface NotionSearchResult {
  results: Array<{
    id: string;
    objectType: 'page' | 'data_source';
    title: string;
    url?: string;
    parentType?: string;
    lastEditedTime?: string;
  }>;
  nextCursor: string | null;
}

export interface NotionPageContent {
  id: string;
  title: string;
  url: string;
  properties: Record<string, unknown>;
  markdown: string;
  truncated: boolean;
  lastEditedTime?: string;
}

export interface NotionDataSourceSchema {
  dataSourceId: string;
  databaseId?: string;
  title: string;
  url?: string;
  properties: Array<{
    name: string;
    type: string;
    options?: string[];
  }>;
}

export interface NotionQueryResult {
  rows: Array<{
    pageId: string;
    url: string;
    properties: Record<string, unknown>;
  }>;
  nextCursor: string | null;
}

export interface NotionWriteResult {
  pageId: string;
  url: string;
  title?: string;
}
