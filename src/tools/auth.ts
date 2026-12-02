import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { LoginSessionManager } from '../auth/loginFlow.js';
import type { OAuthProvider } from '../auth/OAuthProvider.js';
import { formatToolError } from '../util/errors.js';

export function registerAuthTools(
  server: McpServer,
  oauthProvider: OAuthProvider,
  loginManager: LoginSessionManager,
): void {
  server.registerTool(
    'deputy_auth_status',
    {
      title: 'Deputy Auth Status',
      description: 'Check whether Deputy OAuth tokens are present and when they expire.',
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async () => {
      try {
        const status = await oauthProvider.getStatus();
        const text = status.loggedIn
          ? `Logged in to ${status.endpoint} (expires ${status.expiresAt}${status.expired ? ', expired — will refresh on next call' : ''}).`
          : 'Not logged in. Run deputy_login (or `deputy-mcp login` in a terminal).';
        return {
          content: [{ type: 'text', text }],
          structuredContent: status as unknown as Record<string, unknown>,
        };
      } catch (err) {
        return {
          isError: true,
          content: [{ type: 'text', text: formatToolError(err) }],
        };
      }
    },
  );

  server.registerTool(
    'deputy_login',
    {
      title: 'Start Deputy OAuth Login',
      description:
        'Start Deputy OAuth login: returns the authorization URL and starts a temporary localhost callback listener. If the callback cannot reach the server (e.g. Docker/remote), paste the redirected URL into deputy_login_complete.',
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: true,
      },
    },
    async () => {
      try {
        const started = await loginManager.startLogin();
        const payload = {
          authorizeUrl: started.authorizeUrl,
          redirectUri: started.redirectUri,
          callbackListening: started.callbackListening,
        };
        const text = [
          `Open this URL to authorize Deputy MCP:\n${started.authorizeUrl}`,
          started.callbackListening
            ? `Listening for callback on ${started.redirectUri}. If the browser cannot reach localhost, copy the redirected URL and pass it to deputy_login_complete.`
            : 'Local callback listener could not bind; after authorizing, copy the redirected URL and pass it to deputy_login_complete.',
        ].join('\n\n');
        return {
          content: [{ type: 'text', text }],
          structuredContent: payload,
        };
      } catch (err) {
        return {
          isError: true,
          content: [{ type: 'text', text: formatToolError(err) }],
        };
      }
    },
  );

  server.registerTool(
    'deputy_login_complete',
    {
      title: 'Complete Deputy OAuth Login',
      description:
        'Complete Deputy OAuth login by pasting the full redirected callback URL (for remote or Docker setups).',
      inputSchema: {
        redirectedUrl: z
          .string()
          .min(1)
          .describe('The full callback URL the browser was redirected to after authorizing.'),
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: true,
      },
    },
    async ({ redirectedUrl }) => {
      try {
        const tokens = await loginManager.completeFromUrl(redirectedUrl);
        const payload = {
          loggedIn: true,
          endpoint: tokens.endpoint,
          expiresAt: new Date(tokens.expires_at).toISOString(),
        };
        return {
          content: [
            {
              type: 'text',
              text: `Logged in to ${payload.endpoint} (expires ${payload.expiresAt}).`,
            },
          ],
          structuredContent: payload,
        };
      } catch (err) {
        return {
          isError: true,
          content: [{ type: 'text', text: formatToolError(err) }],
        };
      }
    },
  );

  server.registerTool(
    'deputy_logout',
    {
      title: 'Deputy Logout',
      description: 'Remove locally stored Deputy OAuth tokens.',
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async () => {
      try {
        await oauthProvider.logout();
        const payload = { loggedIn: false };
        return {
          content: [{ type: 'text', text: 'Logged out; stored Deputy tokens removed.' }],
          structuredContent: payload,
        };
      } catch (err) {
        return {
          isError: true,
          content: [{ type: 'text', text: formatToolError(err) }],
        };
      }
    },
  );
}
