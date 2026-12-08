import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { normalizeEndpoint, OAuthProvider } from '../src/auth/OAuthProvider.js';
import { TokenStore } from '../src/auth/tokenStore.js';
import { loadConfig } from '../src/config.js';
import { DeputyClient } from '../src/deputy/client.js';
import { createServer } from '../src/server.js';

describe('endpoint HTTPS enforcement (M3 carry-over)', () => {
  it('rejects non-HTTPS remote endpoints while allowing localhost HTTP for tests', () => {
    expect(() => normalizeEndpoint('http://evil.deputy.com')).toThrow(/HTTPS/i);
    expect(normalizeEndpoint('https://myco.au.deputy.com/')).toBe('https://myco.au.deputy.com');
    expect(normalizeEndpoint('http://127.0.0.1:8788/')).toBe('http://127.0.0.1:8788');
  });
});

describe('MCP take/bid/withdraw/confirm tools', () => {
  let tmpDir: string;
  let client: Client | undefined;
  let closeServer: (() => Promise<void>) | undefined;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'deputy-mcp-m4-'));
  });

  afterEach(async () => {
    await client?.close();
    await closeServer?.();
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  async function setup(envOverrides: NodeJS.ProcessEnv = {}) {
    const tokenPath = path.join(tmpDir, 'tokens.json');
    const store = new TokenStore(tokenPath);
    await store.write({
      access_token: 'tok-ok',
      refresh_token: 'ref-ok',
      expires_at: Date.now() + 3600_000,
      endpoint: 'https://test.deputy.com',
      scope: 'longlife_refresh_token',
    });

    const futureStart = Math.floor(Date.now() / 1000) + 86400;
    const futureEnd = futureStart + 8 * 3600;
    const getCalls: string[] = [];
    const postCalls: Array<{ path: string; body: unknown }> = [];
    let bidWithdrawn = false;

    const fakeFetch: typeof fetch = async (input, init) => {
      const pathPart = new URL(String(input)).pathname;
      const method = init?.method ?? 'GET';

      if (method === 'POST') {
        const body = init?.body ? JSON.parse(String(init.body)) : undefined;
        postCalls.push({ path: pathPart, body });
        if (pathPart === '/api/v1/my/roster/bids/withdraw') {
          bidWithdrawn = true;
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
      getCalls.push(pathPart);

      if (pathPart === '/api/v1/my/setup') {
        return new Response(
          JSON.stringify({
            Locations: [{ Id: 1, CompanyName: 'Sydney', Timezone: 'Australia/Sydney' }],
            OperationalUnits: [{ Id: 5, OperationalUnitName: 'Bar', Company: 1 }],
          }),
          { status: 200 },
        );
      }
      if (pathPart === '/api/v1/my/roster' || /^\/api\/v1\/my\/roster\/\d{4}-\d{2}-\d{2}\/\d{4}-\d{2}-\d{2}$/.test(pathPart)) {
        return new Response(
          JSON.stringify([
            { Id: 101, StartTime: futureStart, EndTime: futureEnd, OperationalUnit: 5, Company: 1 },
          ]),
          { status: 200 },
        );
      }
      if (pathPart === '/api/v1/my/roster/101') {
        return new Response(
          JSON.stringify({
            Id: 101,
            StartTime: futureStart,
            EndTime: futureEnd,
            OperationalUnit: 5,
            Company: 1,
            ConfirmStatus: 1,
          }),
          { status: 200 },
        );
      }
      if (pathPart === '/api/v1/my/roster/203') {
        return new Response(
          JSON.stringify({
            Id: 203,
            StartTime: futureEnd + 7200,
            EndTime: futureEnd + 21600,
            OperationalUnit: 5,
            Company: 1,
            Open: false,
          }),
          { status: 200 },
        );
      }
      if (pathPart === '/api/v1/my/roster/open' || pathPart.startsWith('/api/v1/my/roster/open/')) {
        return new Response(
          JSON.stringify([
            {
              Id: 201,
              StartTime: futureStart + 3600, // overlaps #101
              EndTime: futureEnd + 3600,
              OperationalUnit: 5,
              Company: 1,
              ApprovalRequired: false,
            },
            {
              Id: 202,
              StartTime: futureEnd + 86400, // no overlap, needs approval (bid)
              EndTime: futureEnd + 100800,
              OperationalUnit: 5,
              Company: 1,
              ApprovalRequired: true,
            },
            {
              Id: 203,
              StartTime: futureEnd + 7200, // no overlap, instant claim
              EndTime: futureEnd + 21600,
              OperationalUnit: 5,
              Company: 1,
              ApprovalRequired: false,
            },
          ]),
          { status: 200 },
        );
      }
      if (pathPart === '/api/v1/my/roster/bids') {
        return new Response(
          JSON.stringify(bidWithdrawn ? [] : [{ Roster: 202, Status: 'pending' }]),
          { status: 200 },
        );
      }
      return new Response('Not found', { status: 404 });
    };

    const oauth = new OAuthProvider({
      clientId: 'cid',
      clientSecret: 'csec',
      redirectUri: 'http://localhost:8788/callback',
      tokenStore: store,
      fetchFn: fakeFetch,
    });
    const deputyClient = new DeputyClient({ oauthProvider: oauth, fetchFn: fakeFetch });
    const cfg = loadConfig({
      DEPUTY_CLIENT_ID: 'cid',
      DEPUTY_CLIENT_SECRET: 'csec',
      DEPUTY_TOKEN_PATH: tokenPath,
      ...envOverrides,
    });

    const server = createServer(cfg, { tokenStore: store, oauthProvider: oauth, deputyClient });
    const [ct, st] = InMemoryTransport.createLinkedPair();
    await server.connect(st);
    closeServer = () => server.close();

    client = new Client({ name: 'test-client', version: '1.0.0' });
    await client.connect(ct);
    return { client, getCalls, postCalls };
  }

  it('hides write tools when DEPUTY_READ_ONLY=true', async () => {
    const { client: c } = await setup({ DEPUTY_READ_ONLY: 'true' });
    const { tools } = await c.listTools();
    const names = tools.map((t) => t.name);
    expect(names).not.toContain('deputy_take_open_shift');
    expect(names).not.toContain('deputy_withdraw_bid');
    expect(names).not.toContain('deputy_confirm_shift');
    expect(names).toContain('deputy_list_open_shifts');
  });

  it('allows verified claim_open_shift even when DEPUTY_ENABLE_UNVERIFIED_WRITES=false and sends intRosterArray', async () => {
    const { client: c, postCalls } = await setup({ DEPUTY_ENABLE_UNVERIFIED_WRITES: 'false' });

    const preview = await c.callTool({
      name: 'deputy_take_open_shift',
      arguments: { shiftId: 203, confirm: false },
    });
    expect(preview.isError).not.toBe(true);
    expect(preview.structuredContent).toMatchObject({ preview: true, claimMode: 'claim' });

    const confirmed = await c.callTool({
      name: 'deputy_take_open_shift',
      arguments: { shiftId: 203, confirm: true },
    });
    expect(confirmed.isError).not.toBe(true);
    expect(postCalls).toHaveLength(1);
    expect(postCalls[0]).toEqual({
      path: '/api/v1/my/roster/open',
      body: { intRosterArray: [203] },
    });
  });

  it('blocks overlapping shifts unless allowOverlap=true, and handles claim vs bid', async () => {
    const { client: c, postCalls } = await setup({ DEPUTY_ENABLE_UNVERIFIED_WRITES: 'true' });

    // Overlap blocked
    const overlapErr = await c.callTool({
      name: 'deputy_take_open_shift',
      arguments: { shiftId: 201, confirm: true },
    });
    expect(overlapErr.isError).toBe(true);
    expect(JSON.stringify(overlapErr.content)).toMatch(/allowOverlap=true/);
    expect(postCalls).toHaveLength(0);

    // Overlap overridden
    const overlapOk = await c.callTool({
      name: 'deputy_take_open_shift',
      arguments: { shiftId: 201, allowOverlap: true, confirm: true },
    });
    expect(overlapOk.isError).not.toBe(true);
    expect(overlapOk.structuredContent).toMatchObject({ confirmed: true, status: 'assigned' });
    expect(postCalls[0]!.path).toBe('/api/v1/my/roster/open');

    // Bid branch
    const bidRes = await c.callTool({
      name: 'deputy_take_open_shift',
      arguments: { shiftId: 202, comment: 'Happy to cover', confirm: true },
    });
    expect(bidRes.isError).not.toBe(true);
    expect(bidRes.structuredContent).toMatchObject({
      confirmed: true,
      status: 'pending_approval',
      claimMode: 'bid',
    });
    expect(postCalls[1]).toEqual({
      path: '/api/v1/my/roster/bids/request',
      body: { intRosterArray: [202] },
    });
  });

  it('supports preview and confirm for deputy_withdraw_bid and deputy_confirm_shift with verified payloads', async () => {
    const { client: c, postCalls } = await setup({ DEPUTY_ENABLE_UNVERIFIED_WRITES: 'true' });

    const withdrawPreview = await c.callTool({
      name: 'deputy_withdraw_bid',
      arguments: { shiftId: 202 },
    });
    expect(withdrawPreview.structuredContent).toMatchObject({ preview: true, action: 'withdraw_bid' });

    const withdrawOk = await c.callTool({
      name: 'deputy_withdraw_bid',
      arguments: { shiftId: 202, confirm: true },
    });
    expect(withdrawOk.structuredContent).toMatchObject({
      confirmed: true,
      status: 'withdrawn',
      shiftId: 202,
    });
    expect(postCalls[0]).toEqual({
      path: '/api/v1/my/roster/bids/withdraw',
      body: { intRosterArray: [202] },
    });

    const confirmPreview = await c.callTool({
      name: 'deputy_confirm_shift',
      arguments: { shiftId: 101 },
    });
    expect(confirmPreview.structuredContent).toMatchObject({ preview: true, action: 'confirm_shift' });

    const confirmOk = await c.callTool({
      name: 'deputy_confirm_shift',
      arguments: { shiftId: 101, confirm: true },
    });
    expect(confirmOk.structuredContent).toMatchObject({
      confirmed: true,
      status: 'confirmed',
    });
    expect(postCalls[1]).toEqual({
      path: '/api/v1/my/roster/confirm',
      body: { intRosterArray: [101], blnConfirm: true },
    });
  });

  it('calls listOpenShifts only once on normal confirm=true and sends 0 GETs / 1 POST on fast=true', async () => {
    const { client: c, getCalls, postCalls } = await setup({
      DEPUTY_ENABLE_UNVERIFIED_WRITES: 'true',
    });

    // Normal confirm=true: should call /v1/my/roster/open only ONCE (not twice)
    const normalRes = await c.callTool({
      name: 'deputy_take_open_shift',
      arguments: { shiftId: 203, confirm: true },
    });
    expect(normalRes.isError).not.toBe(true);
    expect(getCalls.filter((p) => p === '/api/v1/my/roster/open')).toHaveLength(1);
    expect(postCalls).toHaveLength(1);

    // fast=true claim: 0 GETs, 1 POST
    getCalls.length = 0;
    const fastClaim = await c.callTool({
      name: 'deputy_take_open_shift',
      arguments: { shiftId: 203, confirm: true, fast: true, claimMode: 'claim' },
    });
    expect(fastClaim.isError).not.toBe(true);
    expect(fastClaim.structuredContent).toMatchObject({
      confirmed: true,
      status: 'assigned',
      claimMode: 'claim',
      fast: true,
      shiftId: 203,
    });
    expect(getCalls).toHaveLength(0);
    expect(postCalls[1]!.path).toBe('/api/v1/my/roster/open');

    // fast=true bid: 0 GETs, 1 POST
    const fastBid = await c.callTool({
      name: 'deputy_take_open_shift',
      arguments: { shiftId: 202, confirm: true, fast: true, claimMode: 'bid', comment: 'fast' },
    });
    expect(fastBid.isError).not.toBe(true);
    expect(fastBid.structuredContent).toMatchObject({
      confirmed: true,
      status: 'pending_approval',
      claimMode: 'bid',
      fast: true,
      shiftId: 202,
    });
    expect(getCalls).toHaveLength(0);
    expect(postCalls[2]!.path).toBe('/api/v1/my/roster/bids/request');
  });
});
