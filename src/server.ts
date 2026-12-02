import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { LoginSessionManager } from './auth/loginFlow.js';
import { OAuthProvider } from './auth/OAuthProvider.js';
import { TokenStore } from './auth/tokenStore.js';
import type { AppConfig } from './config.js';
import { DeputyClient } from './deputy/client.js';
import { registerAuthTools } from './tools/auth.js';
import { registerOfferTools } from './tools/offer.js';
import { registerReadTools } from './tools/read.js';
import { registerSwapTools } from './tools/swap.js';
import { registerTakeTools } from './tools/take.js';
import { logger } from './util/logger.js';

export const SERVER_NAME = 'deputy-mcp';
export const SERVER_VERSION = '0.1.0';

export interface ServerDeps {
  tokenStore?: TokenStore;
  oauthProvider?: OAuthProvider;
  loginManager?: LoginSessionManager;
  deputyClient?: DeputyClient;
}

/**
 * Builds shared auth/API dependencies once so multiple MCP sessions (e.g. over HTTP)
 * share the same OAuth refresh lock, login state, and metadata cache.
 */
export function createServerDeps(config: AppConfig): Required<ServerDeps> {
  const tokenStore = new TokenStore(config.deputyTokenPath);
  const oauthProvider = new OAuthProvider({
    clientId: config.deputyClientId,
    clientSecret: config.deputyClientSecret,
    redirectUri: config.deputyRedirectUri,
    tokenStore,
  });
  const loginManager = new LoginSessionManager(oauthProvider, {
    callbackHost: config.deputyCallbackHost,
  });
  const deputyClient = new DeputyClient({
    oauthProvider,
    timezoneOverride: config.deputyTimezone,
  });
  return { tokenStore, oauthProvider, loginManager, deputyClient };
}

/**
 * Creates and configures the Deputy MCP server instance with registered tools.
 */
export function createServer(config: AppConfig, deps: ServerDeps = {}): McpServer {
  logger.addSecret(config.deputyClientSecret);
  if (config.mcpHttpApiKey) {
    logger.addSecret(config.mcpHttpApiKey);
  }

  const tokenStore = deps.tokenStore ?? new TokenStore(config.deputyTokenPath);
  const oauthProvider =
    deps.oauthProvider ??
    new OAuthProvider({
      clientId: config.deputyClientId,
      clientSecret: config.deputyClientSecret,
      redirectUri: config.deputyRedirectUri,
      tokenStore,
    });
  const loginManager =
    deps.loginManager ??
    new LoginSessionManager(oauthProvider, { callbackHost: config.deputyCallbackHost });
  const deputyClient =
    deps.deputyClient ??
    new DeputyClient({
      oauthProvider,
      timezoneOverride: config.deputyTimezone,
    });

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

  registerAuthTools(server, oauthProvider, loginManager);
  registerReadTools(server, deputyClient);

  if (!config.deputyReadOnly) {
    registerTakeTools(server, deputyClient, config);
    registerSwapTools(server, deputyClient, config);
    registerOfferTools(server, deputyClient, config);
  }

  return server;
}
