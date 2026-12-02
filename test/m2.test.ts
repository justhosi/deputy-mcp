import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { LoginSessionManager, parseRedirectedUrl } from '../src/auth/loginFlow.js';
import { OAuthProvider } from '../src/auth/OAuthProvider.js';
import { TokenStore } from '../src/auth/tokenStore.js';
import { loadConfig } from '../src/config.js';
import { createServer } from '../src/server.js';

interface MockOAuthState {
  tokenRequests: Array<{ url: string; body: Record<string, string> }>;
  nextRefreshReject?: number;
  refreshDelayMs?: number;
}

async function startMockOAuthServer(state: MockOAuthState): Promise<{
  baseUrl: string;
  close: () => Promise<void>;
}> {
  const srv = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) {
      chunks.push(chunk as Buffer);
    }
    const rawBody = Buffer.concat(chunks).toString('utf8');
    const params = Object.fromEntries(new URLSearchParams(rawBody).entries());
    state.tokenRequests.push({ url: req.url ?? '', body: params });

    if (req.url === '/my/oauth/access_token' && params.grant_type === 'authorization_code') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          access_token: 'access-1',
          refresh_token: 'refresh-1',
          expires_in: 3600,
          endpoint: baseUrl,
          scope: 'longlife_refresh_token',
        }),
      );
      return;
    }

    if (req.url === '/oauth/access_token' && params.grant_type === 'refresh_token') {
      if (state.refreshDelayMs) {
        await new Promise((r) => setTimeout(r, state.refreshDelayMs));
      }
      if (state.nextRefreshReject) {
        res.writeHead(state.nextRefreshReject, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'invalid_grant' }));
        return;
      }
      const count = state.tokenRequests.filter((r) => r.url === '/oauth/access_token').length;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          access_token: `access-refreshed-${count}`,
          refresh_token: `refresh-rotated-${count}`,
          expires_in: 3600,
        }),
      );
      return;
    }

    res.writeHead(404);
    res.end();
  });

  await new Promise<void>((resolve) => srv.listen(0, '127.0.0.1', resolve));
  const addr = srv.address();
  if (!addr || typeof addr === 'string') {
    throw new Error('Failed to bind mock OAuth server');
  }
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  return {
    baseUrl,
    close: () => new Promise((resolve) => srv.close(() => resolve())),
  };
}

describe('TokenStore', () => {
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'deputy-mcp-m2-'));
  });

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it('writes tokens atomically with 0600 permissions and clears cleanly', async () => {
    const tokenPath = path.join(tmpDir, 'nested', 'tokens.json');
    const store = new TokenStore(tokenPath);
    expect(await store.read()).toBeNull();

    await store.write({
      access_token: 'acc',
      refresh_token: 'ref',
      expires_at: Date.now() + 60_000,
      endpoint: 'https://example.deputy.com',
      scope: 'longlife_refresh_token',
    });

    const stat = await fs.stat(tokenPath);
    expect(stat.mode & 0o777).toBe(0o600);

    const files = await fs.readdir(path.dirname(tokenPath));
    expect(files).toEqual(['tokens.json']);

    const readBack = await store.read();
    expect(readBack?.access_token).toBe('acc');

    await store.clear();
    expect(await store.read()).toBeNull();
  });

  it('throws AuthError on corrupted JSON', async () => {
    const tokenPath = path.join(tmpDir, 'tokens.json');
    await fs.writeFile(tokenPath, '{bad json', 'utf8');
    const store = new TokenStore(tokenPath);
    await expect(store.read()).rejects.toThrow(/corrupted/i);
  });
});

describe('OAuthProvider & LoginSessionManager (mock OAuth server)', () => {
  let tmpDir: string;
  let mockState: MockOAuthState;
  let mockServer: { baseUrl: string; close: () => Promise<void> };

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'deputy-mcp-oauth-'));
    mockState = { tokenRequests: [] };
    mockServer = await startMockOAuthServer(mockState);
  });

  afterEach(async () => {
    await mockServer.close();
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it('exchanges code, serializes concurrent refreshes, and rotates refresh token', async () => {
    const store = new TokenStore(path.join(tmpDir, 'tokens.json'));
    const oauth = new OAuthProvider({
      clientId: 'cid',
      clientSecret: 'csecret',
      redirectUri: 'http://127.0.0.1:8788/callback',
      tokenStore: store,
      authorizeUrl: `${mockServer.baseUrl}/my/oauth/login`,
      tokenUrl: `${mockServer.baseUrl}/my/oauth/access_token`,
    });

    const initial = await oauth.exchangeCode('auth-code-123');
    expect(initial.access_token).toBe('access-1');
    expect(initial.refresh_token).toBe('refresh-1');
    expect(initial.endpoint).toBe(mockServer.baseUrl);

    // Force near-expiry so two concurrent getValidToken() calls both want a refresh
    await store.write({ ...initial, expires_at: Date.now() + 1000 });
    mockState.refreshDelayMs = 40;

    const [t1, t2] = await Promise.all([oauth.getValidToken(), oauth.getValidToken()]);
    expect(t1.access_token).toBe('access-refreshed-1');
    expect(t2.access_token).toBe('access-refreshed-1');

    const refreshCalls = mockState.tokenRequests.filter((r) => r.url === '/oauth/access_token');
    expect(refreshCalls).toHaveLength(1);

    const persisted = await store.read();
    expect(persisted?.refresh_token).toBe('refresh-rotated-1');
  });

  it('throws "run deputy_login" when refresh token is rejected', async () => {
    const store = new TokenStore(path.join(tmpDir, 'tokens.json'));
    const oauth = new OAuthProvider({
      clientId: 'cid',
      clientSecret: 'csecret',
      redirectUri: 'http://127.0.0.1:8788/callback',
      tokenStore: store,
      authorizeUrl: `${mockServer.baseUrl}/my/oauth/login`,
      tokenUrl: `${mockServer.baseUrl}/my/oauth/access_token`,
    });

    await store.write({
      access_token: 'old',
      refresh_token: 'revoked',
      expires_at: Date.now() - 1000,
      endpoint: mockServer.baseUrl,
      scope: 'longlife_refresh_token',
    });
    mockState.nextRefreshReject = 401;

    await expect(oauth.getValidToken()).rejects.toThrow(/deputy_login/);
  });

  it('validates OAuth state on redirect URLs and supports callback listener', async () => {
    expect(() =>
      parseRedirectedUrl('http://localhost:8788/callback?code=abc&state=wrong', 'expected'),
    ).toThrow(/state mismatch/i);

    expect(
      parseRedirectedUrl('http://localhost:8788/callback?code=abc&state=expected', 'expected'),
    ).toEqual({ code: 'abc', state: 'expected' });

    const store = new TokenStore(path.join(tmpDir, 'tokens.json'));
    const oauth = new OAuthProvider({
      clientId: 'cid',
      clientSecret: 'csecret',
      // Use ephemeral port? We can pick a free high port for callback test
      redirectUri: 'http://127.0.0.1:18789/callback',
      tokenStore: store,
      authorizeUrl: `${mockServer.baseUrl}/my/oauth/login`,
      tokenUrl: `${mockServer.baseUrl}/my/oauth/access_token`,
    });
    const loginManager = new LoginSessionManager(oauth);

    const session = await loginManager.startLogin({ timeoutMs: 5000 });
    expect(session.callbackListening).toBe(true);
    expect(session.authorizeUrl).toContain(`state=${session.state}`);

    // A stray request with wrong state should return 400 without aborting the active login
    const badRes = await fetch(
      'http://127.0.0.1:18789/callback?code=bad-code&state=wrong-state',
    );
    expect(badRes.status).toBe(400);

    const cbRes = await fetch(
      `http://127.0.0.1:18789/callback?code=cb-code&state=${session.state}`,
    );
    expect(cbRes.status).toBe(200);

    const tokens = await session.completionPromise;
    expect(tokens.access_token).toBe('access-1');
    expect((await store.read())?.endpoint).toBe(mockServer.baseUrl);
  });

  it('rejects completeFromUrl when no login is in progress without exchanging code', async () => {
    const store = new TokenStore(path.join(tmpDir, 'tokens.json'));
    const oauth = new OAuthProvider({
      clientId: 'cid',
      clientSecret: 'csecret',
      redirectUri: 'http://127.0.0.1:18791/callback',
      tokenStore: store,
      authorizeUrl: `${mockServer.baseUrl}/my/oauth/login`,
      tokenUrl: `${mockServer.baseUrl}/my/oauth/access_token`,
    });
    const loginManager = new LoginSessionManager(oauth);

    await expect(
      loginManager.completeFromUrl('http://127.0.0.1:18791/callback?code=abc&state=any'),
    ).rejects.toThrow(/No login in progress/i);
    expect(mockState.tokenRequests).toHaveLength(0);
  });

  it('binds callback server to configured DEPUTY_CALLBACK_HOST', async () => {
    const cfg = loadConfig({
      DEPUTY_CLIENT_ID: 'cid',
      DEPUTY_CLIENT_SECRET: 'csec',
      DEPUTY_CALLBACK_HOST: '0.0.0.0',
    });
    expect(cfg.deputyCallbackHost).toBe('0.0.0.0');

    const store = new TokenStore(path.join(tmpDir, 'tokens.json'));
    const oauth = new OAuthProvider({
      clientId: 'cid',
      clientSecret: 'csec',
      redirectUri: 'http://localhost:18793/callback',
      tokenStore: store,
      authorizeUrl: `${mockServer.baseUrl}/my/oauth/login`,
      tokenUrl: `${mockServer.baseUrl}/my/oauth/access_token`,
    });
    const loginManager = new LoginSessionManager(oauth, { callbackHost: cfg.deputyCallbackHost });
    const session = await loginManager.startLogin({ timeoutMs: 5000 });
    expect(session.callbackListening).toBe(true);

    const cbRes = await fetch(
      `http://127.0.0.1:18793/callback?code=docker-code&state=${session.state}`,
    );
    expect(cbRes.status).toBe(200);
    await session.completionPromise;
  });
});

describe('MCP auth tools (in-memory client)', () => {
  let tmpDir: string;
  let mockState: MockOAuthState;
  let mockServer: { baseUrl: string; close: () => Promise<void> };
  let client: Client | undefined;
  let closeServer: (() => Promise<void>) | undefined;
  let loginManager: LoginSessionManager | undefined;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'deputy-mcp-auth-tools-'));
    mockState = { tokenRequests: [] };
    mockServer = await startMockOAuthServer(mockState);
  });

  afterEach(async () => {
    await loginManager?.stopCallbackServer();
    await client?.close();
    await closeServer?.();
    await mockServer.close();
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it('supports deputy_auth_status -> deputy_login -> deputy_login_complete -> deputy_logout without leaking tokens', async () => {
    const tokenPath = path.join(tmpDir, 'tokens.json');
    const store = new TokenStore(tokenPath);
    const oauth = new OAuthProvider({
      clientId: 'cid',
      clientSecret: 'csecret',
      redirectUri: 'http://127.0.0.1:18790/callback',
      tokenStore: store,
      authorizeUrl: `${mockServer.baseUrl}/my/oauth/login`,
      tokenUrl: `${mockServer.baseUrl}/my/oauth/access_token`,
    });
    loginManager = new LoginSessionManager(oauth);

    const cfg = loadConfig({
      DEPUTY_CLIENT_ID: 'cid',
      DEPUTY_CLIENT_SECRET: 'csecret',
      DEPUTY_REDIRECT_URI: 'http://127.0.0.1:18790/callback',
      DEPUTY_TOKEN_PATH: tokenPath,
    });

    const mcpServer = createServer(cfg, { tokenStore: store, oauthProvider: oauth, loginManager });
    const [ct, st] = InMemoryTransport.createLinkedPair();
    await mcpServer.connect(st);
    closeServer = () => mcpServer.close();

    client = new Client({ name: 'test-client', version: '1.0.0' });
    await client.connect(ct);

    const statusBefore = await client.callTool({ name: 'deputy_auth_status', arguments: {} });
    expect(statusBefore.structuredContent).toMatchObject({ loggedIn: false });

    const loginRes = await client.callTool({ name: 'deputy_login', arguments: {} });
    const loginPayload = loginRes.structuredContent as { authorizeUrl: string };
    const state = new URL(loginPayload.authorizeUrl).searchParams.get('state')!;
    expect(state).toBeTruthy();

    const completeRes = await client.callTool({
      name: 'deputy_login_complete',
      arguments: {
        redirectedUrl: `http://127.0.0.1:18790/callback?code=paste-code&state=${state}`,
      },
    });
    expect(completeRes.isError).not.toBe(true);
    expect(completeRes.structuredContent).toMatchObject({
      loggedIn: true,
      endpoint: mockServer.baseUrl,
    });
    expect(JSON.stringify(completeRes)).not.toContain('access-1');
    expect(JSON.stringify(completeRes)).not.toContain('refresh-1');

    const statusAfter = await client.callTool({ name: 'deputy_auth_status', arguments: {} });
    expect(statusAfter.structuredContent).toMatchObject({
      loggedIn: true,
      endpoint: mockServer.baseUrl,
    });
    expect(JSON.stringify(statusAfter)).not.toContain('access-1');

    const logoutRes = await client.callTool({ name: 'deputy_logout', arguments: {} });
    expect(logoutRes.structuredContent).toEqual({ loggedIn: false });
    expect(await store.read()).toBeNull();
  });
});
