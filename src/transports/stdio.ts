import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { logger } from '../util/logger.js';

/**
 * Connects an McpServer instance to stdio transport.
 * All diagnostic logging goes strictly to stderr so stdout remains clean for JSON-RPC.
 */
export async function startStdioTransport(server: McpServer): Promise<StdioServerTransport> {
  const transport = new StdioServerTransport();
  await server.connect(transport);
  logger.info('Deputy MCP server running on stdio transport');
  return transport;
}
