import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { AppConfig } from './config.js';
import { logger } from './util/logger.js';

export const SERVER_NAME = 'deputy-mcp';
export const SERVER_VERSION = '0.1.0';

/**
 * Creates and configures the Deputy MCP server instance with registered tools.
 */
export function createServer(config: AppConfig): McpServer {
  logger.addSecret(config.deputyClientSecret);
  if (config.mcpHttpApiKey) {
    logger.addSecret(config.mcpHttpApiKey);
  }

  const server = new McpServer({
    name: SERVER_NAME,
    version: SERVER_VERSION,
  });

  server.registerTool(
    'deputy_ping',
    {
      title: 'Deputy MCP Health Check',
      description: 'Returns server status and configuration summary (no Deputy API calls).',
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async () => {
      const info = {
        status: 'ok',
        server: SERVER_NAME,
        version: SERVER_VERSION,
        readOnly: config.deputyReadOnly,
        unverifiedWritesEnabled: config.deputyEnableUnverifiedWrites,
      };
      return {
        content: [
          {
            type: 'text',
            text: `${SERVER_NAME} v${SERVER_VERSION} ready (readOnly=${info.readOnly})`,
          },
        ],
        structuredContent: info,
      };
    },
  );

  return server;
}
