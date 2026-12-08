import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { OAuthProvider } from '../src/auth/OAuthProvider.js';
import { TokenStore } from '../src/auth/tokenStore.js';
import { loadConfig } from '../src/config.js';
import { DeputyClient } from '../src/deputy/client.js';
import { createServer } from '../src/server.js';

describe('MCP swap and offer tools', () => {
  let tmpDir: string;
  let client: Client | undefined;
  let closeServer: (() => Promise<void>) | undefined;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'deputy-mcp-m5-'));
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

    const baseStart = Math.floor(Date.now() / 1000) + 86400;
    const baseEnd = baseStart + 8 * 3600;
    const postCalls: Array<{ path: string; body: unknown }> = [];

    const shifts: Record<number, Record<string, unknown>> = {
      101: { Id: 101, StartTime: baseStart, EndTime: baseEnd, OperationalUnit: 5, Company: 1 },
      // 102 is another existing shift later in the week
      102: {
        Id: 102,
        StartTime: baseStart + 2 * 86400,
        EndTime: baseStart + 2 * 86400 + 8 * 3600,
        OperationalUnit: 5,
        Company: 1,
      },
      // 301 overlaps 102
      301: {
        Id: 301,
        StartTime: baseStart + 2 * 86400 + 3600,
        EndTime: baseStart + 2 * 86400 + 9 * 3600,
        OperationalUnit: 5,
        Company: 1,
      },
      // 302 has no overlap
      302: {
        Id: 302,
        StartTime: baseStart + 4 * 86400,
        EndTime: baseStart + 4 * 86400 + 8 * 3600,
        OperationalUnit: 5,
        Company: 1,
      },
    };

    const fakeFetch: typeof fetch = async (input, init) => {
      const pathPart = new URL(String(input)).pathname;
      const method = init?.method ?? 'GET';

      if (method === 'POST') {
        postCalls.push({
          path: pathPart,
          body: init?.body ? JSON.parse(String(init.body)) : undefined,
        });
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }

      if (pathPart === '/api/v1/my/setup') {
        return new Response(
          JSON.stringify({
            Locations: [{ Id: 1, CompanyName: 'Sydney', Timezone: 'Australia/Sydney' }],
            OperationalUnits: [{ Id: 5, OperationalUnitName: 'Floor', Company: 1 }],
          }),
          { status: 200 },
        );
      }
      if (pathPart === '/api/v1/my/roster' || /^\/api\/v1\/my\/roster\/\d{4}-\d{2}-\d{2}\/\d{4}-\d{2}-\d{2}$/.test(pathPart)) {
        return new Response(JSON.stringify([shifts[101], shifts[102]]), { status: 200 });
      }
      const singleMatch = /^\/api\/v1\/my\/roster\/(\d+)$/.exec(pathPart);
      if (singleMatch) {
        const id = Number(singleMatch[1]);
        if (shifts[id]) {
          return new Response(JSON.stringify(shifts[id]), { status: 200 });
        }
      }
      if (/^\/api\/v1\/my\/roster\/\d+\/swapdetails$/.test(pathPart)) {
        return new Response(JSON.stringify({ SwapStatus: 'pending', SourceRoster: 101 }), {
          status: 200,
        });
      }
      if (/^\/api\/v1\/my\/roster\/\d+\/offer\/status$/.test(pathPart)) {
        return new Response(JSON.stringify({ Offered: true }), { status: 200 });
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
    return { client, postCalls };
  }

  it('hides swap and offer tools when DEPUTY_READ_ONLY=true', async () => {
    const { client: c } = await setup({ DEPUTY_READ_ONLY: 'true' });
    const { tools } = await c.listTools();
    const names = tools.map((t) => t.name);
    expect(names).not.toContain('deputy_request_swap');
    expect(names).not.toContain('deputy_respond_swap');
    expect(names).not.toContain('deputy_cancel_swap');
    expect(names).not.toContain('deputy_offer_shift');
    expect(names).not.toContain('deputy_cancel_offer');
  });

  it('allows preview but blocks confirm=true on unverified cancel_offer when DEPUTY_ENABLE_UNVERIFIED_WRITES=false', async () => {
    const { client: c, postCalls } = await setup({ DEPUTY_ENABLE_UNVERIFIED_WRITES: 'false' });

    const preview = await c.callTool({
      name: 'deputy_cancel_offer',
      arguments: { shiftId: 101, confirm: false },
    });
    expect(preview.isError).not.toBe(true);
    expect(preview.structuredContent).toMatchObject({ preview: true, action: 'cancel_offer' });

    const blocked = await c.callTool({
      name: 'deputy_cancel_offer',
      arguments: { shiftId: 101, confirm: true },
    });
    expect(blocked.isError).toBe(true);
    expect(JSON.stringify(blocked.content)).toMatch(/not yet verified/i);
    expect(postCalls).toHaveLength(0);
  });

  it('handles request_swap (overlap block + override), respond_swap (accept/decline), and cancel_swap', async () => {
    const { client: c, postCalls } = await setup({ DEPUTY_ENABLE_UNVERIFIED_WRITES: 'true' });

    // Overlap blocked on target 301 (overlaps 102)
    const overlapErr = await c.callTool({
      name: 'deputy_request_swap',
      arguments: { myShiftId: 101, targetShiftId: 301, confirm: true },
    });
    expect(overlapErr.isError).toBe(true);
    expect(JSON.stringify(overlapErr.content)).toMatch(/allowOverlap=true/);
    expect(postCalls).toHaveLength(0);

    // Non-overlapping swap 101 -> 302 preview then confirm
    const reqPreview = await c.callTool({
      name: 'deputy_request_swap',
      arguments: { myShiftId: 101, targetShiftId: 302 },
    });
    expect(reqPreview.structuredContent).toMatchObject({ preview: true, action: 'request_swap' });

    const reqOk = await c.callTool({
      name: 'deputy_request_swap',
      arguments: { myShiftId: 101, targetShiftId: 302, message: 'Please swap', confirm: true },
    });
    expect(reqOk.structuredContent).toMatchObject({
      confirmed: true,
      status: 'swap_requested',
      myShiftId: 101,
      targetShiftId: 302,
    });
    expect(postCalls[0]).toEqual({
      path: '/api/v1/my/roster/101/swap/request',
      body: { arrRosterId: [302], strRequestMessage: 'Please swap' },
    });

    // Respond swap: accept overlapping 301 blocked, decline 301 allowed, accept 302 allowed
    const acceptBlocked = await c.callTool({
      name: 'deputy_respond_swap',
      arguments: { shiftId: 301, action: 'accept', confirm: true },
    });
    expect(acceptBlocked.isError).toBe(true);

    const declineOk = await c.callTool({
      name: 'deputy_respond_swap',
      arguments: { shiftId: 301, action: 'decline', message: 'Busy', confirm: true },
    });
    expect(declineOk.structuredContent).toMatchObject({ confirmed: true, status: 'swap_declined' });
    expect(postCalls[1]).toEqual({
      path: '/api/v1/my/roster/301/swap/decline',
      body: { intSourceRosterId: 101, strDeclinedMessage: 'Busy' },
    });

    const acceptOk = await c.callTool({
      name: 'deputy_respond_swap',
      arguments: { shiftId: 302, action: 'accept', confirm: true },
    });
    expect(acceptOk.structuredContent).toMatchObject({ confirmed: true, status: 'swap_accepted' });
    expect(postCalls[2]).toEqual({
      path: '/api/v1/my/roster/302/swap/accept',
      body: { intSourceRosterId: 101 },
    });

    // Cancel swap
    const cancelOk = await c.callTool({
      name: 'deputy_cancel_swap',
      arguments: { shiftId: 101, confirm: true },
    });
    expect(cancelOk.structuredContent).toMatchObject({ confirmed: true, status: 'swap_cancelled' });
    expect(postCalls[3]!.path).toBe('/api/v1/my/roster/101/swap/cancel');
  });

  it('handles offer_shift and cancel_offer preview and confirm', async () => {
    const { client: c, postCalls } = await setup({ DEPUTY_ENABLE_UNVERIFIED_WRITES: 'true' });

    const offerOk = await c.callTool({
      name: 'deputy_offer_shift',
      arguments: { shiftId: 101, employeeIds: [7, 8], message: 'Up for grabs', confirm: true },
    });
    expect(offerOk.structuredContent).toMatchObject({ confirmed: true, status: 'offered', shiftId: 101 });
    expect(postCalls[0]).toEqual({
      path: '/api/v1/my/roster/101/offer',
      body: { arrEmployeeId: [7, 8], strOpenShiftMessage: 'Up for grabs' },
    });

    const cancelPreview = await c.callTool({
      name: 'deputy_cancel_offer',
      arguments: { shiftId: 101 },
    });
    expect(cancelPreview.structuredContent).toMatchObject({ preview: true, action: 'cancel_offer' });

    const cancelOk = await c.callTool({
      name: 'deputy_cancel_offer',
      arguments: { shiftId: 101, confirm: true },
    });
    expect(cancelOk.structuredContent).toMatchObject({
      confirmed: true,
      status: 'offer_cancelled',
      shiftId: 101,
    });
    expect(postCalls[1]!.path).toBe('/api/v1/my/roster/101/offer/cancel');
  });
});
