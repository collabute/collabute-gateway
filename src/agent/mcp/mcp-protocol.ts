export const LATEST_MCP_PROTOCOL_VERSION = '2025-11-25';

// Stateless Streamable HTTP requests cannot retain a negotiated version in a
// server-side session. Keep the currently deployed wire-compatible revisions
// explicit so older MCP clients continue to work while new clients negotiate
// the 2025-11-25 revision.
export const SUPPORTED_MCP_PROTOCOL_VERSIONS = [
  LATEST_MCP_PROTOCOL_VERSION,
  '2025-06-18',
  '2025-03-26',
] as const;

export type McpProtocolVersion = (typeof SUPPORTED_MCP_PROTOCOL_VERSIONS)[number];

export function isSupportedMcpProtocolVersion(value: string): value is McpProtocolVersion {
  return (SUPPORTED_MCP_PROTOCOL_VERSIONS as readonly string[]).includes(value);
}

export function negotiateMcpProtocolVersion(value: string): McpProtocolVersion {
  return isSupportedMcpProtocolVersion(value) ? value : LATEST_MCP_PROTOCOL_VERSION;
}
