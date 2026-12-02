import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { LoginSessionManager } from '../src/auth/loginFlow.js';
import { OAuthProvider } from '../src/auth/OAuthProvider.js';
import { TokenStore } from '../src/auth/tokenStore.js';
import { loadConfig } from '../src/config.js';
import { DeputyClient } from '../src/deputy/client.js';
import { createServer } from '../src/server.js';
import {
  isAllowedOrigin,
  startHttpTransport,
  verifyBearerToken,
  type HttpTransportHandle,
} from '../src/transports/http.js';

describe('Streamable HTTP transport', () => {
  let handle: HttpTransportHandle | undefined;
  let client: Client | undefined;

  afterEach(async () => {
    await client?.close().catch(() => {});
    await handle?.close();
    client = undefined;
    handle = undefined;
  });

  it('refuses to start without MCP_HTTP_API_KEY', async () => {
    const cfg = loadConfig({
      DEPUTY_CLIENT_ID: 'cid',
      DEPUTY_CLIENT_SECRET: 'csec',
    });
    await expect(startHttpTransport(cfg, () => createServer(cfg))).rejects.toThrow(
      /MCP_HTTP_API_KEY/,
    );
  });

  it('validates bearer tokens in constant time and checks Origin', () => {
    expect(verifyBearerToken('Bearer secret-key', 'secret-key')).toBe(true);
    expect(verifyBearerToken('bearer secret-key', 'secret-key')).toBe(true);
    expect(verifyBearerToken('Bearer wrong-key', 'secret-key')).toBe(false);
    expect(verifyBearerToken(undefined, 'secret-key')).toBe(false);

    expect(isAllowedOrigin(undefined, '127.0.0.1')).toBe(true);
    expect(isAllowedOrigin('http://localhost:3000', '127.0.0.1')).toBe(true);
    expect(isAllowedOrigin('http://127.0.0.1:8788', '127.0.0.1')).toBe(true);
    expect(isAllowedOrigin('https://evil.example.com', '127.0.0.1')).toBe(false);
  });

  it('returns 401 on missing/wrong key, 403 on bad Origin, and serves MCP over /mcp with valid key', async () => {
    const apiKey = 'test-http-api-key-12345';
    const cfg = loadConfig({
      DEPUTY_CLIENT_ID: 'cid',
      DEPUTY_CLIENT_SECRET: 'csec',
      MCP_TRANSPORT: 'http',
      MCP_HTTP_HOST: '127.0.0.1',
      MCP_HTTP_PORT: '3000',
      MCP_HTTP_API_KEY: apiKey,
    });
    // Use ephemeral port 0 in test
    const testCfg = { ...cfg, mcpHttpPort: 0 };

    handle = await startHttpTransport(testCfg, () => createServer(testCfg));
    const url = `http://127.0.0.1:${handle.port}/mcp`;

    // Missing auth -> 401
    const noAuth = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    });
    expect(noAuth.status).toBe(401);

    // Wrong auth -> 401
    const wrongAuth = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer wrong-key',
      },
      body: '{}',
    });
    expect(wrongAuth.status).toBe(401);

    // Bad Origin -> 403
    const badOrigin = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
        Origin: 'https://evil.example.com',
      },
      body: '{}',
    });
    expect(badOrigin.status).toBe(403);

    // Valid MCP client over Streamable HTTP
    const transport = new StreamableHTTPClientTransport(new URL(url), {
      requestInit: {
        headers: {
          Authorization: `Bearer ${apiKey}`,
        },
      },
    });
    client = new Client({ name: 'http-test-client', version: '1.0.0' });
    await client.connect(transport);

    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name)).toContain('deputy_ping');

    const ping = await client.callTool({ name: 'deputy_ping', arguments: {} });
    expect(ping.structuredContent).toMatchObject({ status: 'ok', server: 'deputy-mcp' });
  });

  it('shares OAuthProvider and LoginSessionManager across HTTP sessions (login in A, complete in B)', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'deputy-mcp-m6-shared-'));
    let clientB: Client | undefined;
    let loginManager: LoginSessionManager | undefined;
    try {
      const tokenPath = path.join(tmpDir, 'tokens.json');
      const store = new TokenStore(tokenPath);
      const fakeFetch: typeof fetch = async () =>
        new Response(
          JSON.stringify({
            access_token: 'shared-access',
            refresh_token: 'shared-refresh',
            expires_in: 3600,
            endpoint: 'https://shared.deputy.com',
          }),
          { status: 200 },
        );

      const oauthProvider = new OAuthProvider({
        clientId: 'cid',
        clientSecret: 'csec',
        redirectUri: 'http://127.0.0.1:18792/callback',
        tokenStore: store,
        fetchFn: fakeFetch,
      });
      loginManager = new LoginSessionManager(oauthProvider);
      const deputyClient = new DeputyClient({ oauthProvider, fetchFn: fakeFetch });
      const sharedDeps = { tokenStore: store, oauthProvider, loginManager, deputyClient };

      const apiKey = 'shared-sessions-key';
      const cfg = {
        ...loadConfig({
          DEPUTY_CLIENT_ID: 'cid',
          DEPUTY_CLIENT_SECRET: 'csec',
          DEPUTY_REDIRECT_URI: 'http://127.0.0.1:18792/callback',
          DEPUTY_TOKEN_PATH: tokenPath,
          MCP_TRANSPORT: 'http',
          MCP_HTTP_API_KEY: apiKey,
        }),
        mcpHttpPort: 0,
      };

      handle = await startHttpTransport(cfg, () => createServer(cfg, sharedDeps));
      const url = new URL(`http://127.0.0.1:${handle.port}/mcp`);

      client = new Client({ name: 'session-a', version: '1.0.0' });
      await client.connect(
        new StreamableHTTPClientTransport(url, {
          requestInit: { headers: { Authorization: `Bearer ${apiKey}` } },
        }),
      );

      clientB = new Client({ name: 'session-b', version: '1.0.0' });
      await clientB.connect(
        new StreamableHTTPClientTransport(url, {
          requestInit: { headers: { Authorization: `Bearer ${apiKey}` } },
        }),
      );

      const loginRes = await client.callTool({ name: 'deputy_login', arguments: {} });
      const authorizeUrl = (loginRes.structuredContent as { authorizeUrl: string }).authorizeUrl;
      const state = new URL(authorizeUrl).searchParams.get('state')!;

      const completeRes = await clientB.callTool({
        name: 'deputy_login_complete',
        arguments: {
          redirectedUrl: `http://127.0.0.1:18792/callback?code=cross-session-code&state=${state}`,
        },
      });
      expect(completeRes.isError).not.toBe(true);
      expect(completeRes.structuredContent).toMatchObject({
        loggedIn: true,
        endpoint: 'https://shared.deputy.com',
      });
      expect((await store.read())?.access_token).toBe('shared-access');
    } finally {
      await loginManager?.stopCallbackServer();
      await clientB?.close().catch(() => {});
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });
});
