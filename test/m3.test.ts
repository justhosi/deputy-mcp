import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { OAuthProvider } from '../src/auth/OAuthProvider.js';
import { TokenStore } from '../src/auth/tokenStore.js';
import { loadConfig } from '../src/config.js';
import { TtlCache } from '../src/deputy/cache.js';
import { DeputyClient, mapHttpError, parseRetryAfterMs } from '../src/deputy/client.js';
import { createServer } from '../src/server.js';
import { formatShiftTimes, parseMealbreakMinutes, resolveDateRange } from '../src/util/dates.js';
import { findOverlappingShifts, intervalsOverlap } from '../src/util/overlap.js';

describe('dates & overlap & cache', () => {
  it('formats shift times in location timezone with ISO and human string', () => {
    // 2025-12-09 09:00:00 to 17:30:00 in Australia/Sydney (AEDT, UTC+11)
    const startUnix = Math.floor(Date.parse('2025-12-08T22:00:00Z') / 1000);
    const endUnix = Math.floor(Date.parse('2025-12-09T06:30:00Z') / 1000);
    const formatted = formatShiftTimes(startUnix, endUnix, 'Australia/Sydney', 30);

    expect(formatted.startIso).toBe('2025-12-09T09:00:00+11:00');
    expect(formatted.endIso).toBe('2025-12-09T17:30:00+11:00');
    expect(formatted.durationHours).toBe(8);
    expect(formatted.human).toContain('09:00–17:30, 8.0h, 30m break');
    expect(formatted.human).toMatch(/^Tue.*9.*Dec/);
  });

  it('parses mealbreak formats and validates date ranges (max 62 days)', () => {
    expect(parseMealbreakMinutes('00:30:00')).toBe(30);
    expect(parseMealbreakMinutes('45')).toBe(45);
    expect(parseMealbreakMinutes(15)).toBe(15);

    const def = resolveDateRange(undefined, undefined, 'UTC', new Date('2025-12-01T12:00:00Z'));
    expect(def).toEqual({ from: '2025-12-01', to: '2025-12-15' });

    expect(() => resolveDateRange('2025-12-10', '2025-12-01')).toThrow(/on or after/);
    expect(() => resolveDateRange('2025-12-01', '2026-03-01')).toThrow(/62 days/);
  });

  it('detects overlapping intervals while allowing adjacent shifts', () => {
    expect(intervalsOverlap({ startUnix: 100, endUnix: 200 }, { startUnix: 200, endUnix: 300 })).toBe(
      false,
    );
    expect(intervalsOverlap({ startUnix: 100, endUnix: 200 }, { startUnix: 150, endUnix: 250 })).toBe(
      true,
    );
    const hits = findOverlappingShifts(
      { id: 1, startUnix: 100, endUnix: 200 },
      [
        { id: 1, startUnix: 100, endUnix: 200 },
        { id: 2, startUnix: 199, endUnix: 300 },
        { id: 3, startUnix: 200, endUnix: 300 },
      ],
    );
    expect(hits.map((h) => h.id)).toEqual([2]);
  });

  it('expires TTL cache entries after ttlMs', () => {
    let now = 1000;
    const cache = new TtlCache<string, string>(500, () => now);
    cache.set('k', 'v');
    expect(cache.get('k')).toBe('v');
    now = 1500;
    expect(cache.get('k')).toBeUndefined();
  });
});

describe('DeputyClient HTTP behavior', () => {
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'deputy-mcp-m3-client-'));
  });

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  async function makeClient(fetchFn: typeof fetch) {
    const store = new TokenStore(path.join(tmpDir, 'tokens.json'));
    await store.write({
      access_token: 'tok-valid',
      refresh_token: 'ref-1',
      expires_at: Date.now() + 3600_000,
      endpoint: 'https://test.deputy.com',
      scope: 'longlife_refresh_token',
    });
    const oauth = new OAuthProvider({
      clientId: 'cid',
      clientSecret: 'csec',
      redirectUri: 'http://localhost:8788/callback',
      tokenStore: store,
      fetchFn,
    });
    const slept: number[] = [];
    const client = new DeputyClient({
      oauthProvider: oauth,
      fetchFn,
      sleepFn: async (ms) => {
        slept.push(ms);
      },
    });
    return { client, slept };
  }

  it('retries GET up to 2 times on 500 and respects 429 Retry-After, but NEVER retries POST', async () => {
    let getCalls = 0;
    let postCalls = 0;
    const fakeFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      if (init?.method === 'POST') {
        postCalls++;
        return new Response('server err', { status: 500 });
      }
      getCalls++;
      if (url.endsWith('/v1/me')) {
        if (getCalls === 1) {
          return new Response('rate limited', { status: 429, headers: { 'Retry-After': '2' } });
        }
        if (getCalls === 2) {
          return new Response('temp error', { status: 500 });
        }
        return new Response(JSON.stringify({ UserId: 7, DisplayName: 'Alice' }), { status: 200 });
      }
      return new Response('{}', { status: 404 });
    };

    const { client, slept } = await makeClient(fakeFetch);
    const me = await client.whoami();
    expect(me.name).toBe('Alice');
    expect(getCalls).toBe(3);
    expect(slept).toEqual([2000, 500]);

    // Second call uses 10-minute cache
    await client.whoami();
    expect(getCalls).toBe(3);

    // POST never retries
    await expect(client.post('/v1/my/roster/confirm', { id: 1 })).rejects.toThrow(/unavailable/);
    expect(postCalls).toBe(1);
  });

  it('maps HTTP status codes to clear user-facing errors', () => {
    expect(mapHttpError(401).message).toMatch(/deputy_login/);
    expect(mapHttpError(403).message).toMatch(/doesn't allow/);
    expect(mapHttpError(404).message).toMatch(/already taken/);
    expect(mapHttpError(409).message).toMatch(/already taken/);
    expect(mapHttpError(429).message).toMatch(/rate limit/);
    expect(mapHttpError(502).message).toMatch(/unavailable/);
    expect(parseRetryAfterMs('5')).toBe(5000);
  });
});

describe('MCP read tools (in-memory client)', () => {
  let tmpDir: string;
  let client: Client | undefined;
  let closeServer: (() => Promise<void>) | undefined;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'deputy-mcp-m3-tools-'));
  });

  afterEach(async () => {
    await client?.close();
    await closeServer?.();
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it('serves all 9 read tools with normalized times, overlaps, and claim/bid flags', async () => {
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

    const fakeFetch: typeof fetch = async (input) => {
      const pathPart = new URL(String(input)).pathname;
      if (pathPart === '/api/v1/me') {
        return new Response(
          JSON.stringify({ UserId: 10, EmployeeId: 42, DisplayName: 'Sam Lee', PrimaryEmail: 'sam@example.com' }),
          { status: 200 },
        );
      }
      if (pathPart === '/api/v1/my/setup') {
        return new Response(
          JSON.stringify({
            Locations: [{ Id: 1, CompanyName: 'Melbourne CBD', Timezone: 'Australia/Sydney' }],
            OperationalUnits: [{ Id: 5, OperationalUnitName: 'Front Desk', Company: 1 }],
          }),
          { status: 200 },
        );
      }
      if (pathPart === '/api/v1/my/roster' || /^\/api\/v1\/my\/roster\/\d{4}-\d{2}-\d{2}\/\d{4}-\d{2}-\d{2}$/.test(pathPart)) {
        return new Response(
          JSON.stringify([
            {
              Id: 101,
              StartTime: futureStart,
              EndTime: futureEnd,
              Mealbreak: '00:30:00',
              OperationalUnit: 5,
              Company: 1,
            },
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
            Mealbreak: '00:30:00',
            OperationalUnit: 5,
            Company: 1,
          }),
          { status: 200 },
        );
      }
      if (pathPart === '/api/v1/my/roster/open' || pathPart.startsWith('/api/v1/my/roster/open/')) {
        return new Response(
          JSON.stringify([
            {
              Id: 201,
              StartTime: futureStart + 3600, // overlaps shift 101
              EndTime: futureEnd + 3600,
              Mealbreak: '00:30:00',
              OperationalUnit: 5,
              Company: 1,
              ApprovalRequired: false,
            },
            {
              Id: 202,
              StartTime: futureEnd + 7200, // no overlap
              EndTime: futureEnd + 21600,
              Mealbreak: '00:00:00',
              OperationalUnit: 5,
              Company: 1,
              ApprovalRequired: true,
            },
          ]),
          { status: 200 },
        );
      }
      if (pathPart === '/api/v1/my/roster/bids') {
        return new Response(JSON.stringify([{ Roster: 202, Status: 'pending' }]), { status: 200 });
      }
      if (pathPart.startsWith('/api/v1/my/roster/swap/')) {
        return new Response(
          JSON.stringify([
            {
              Id: 301,
              StartTime: futureEnd + 86400,
              EndTime: futureEnd + 100800,
              OperationalUnit: 5,
              Company: 1,
            },
          ]),
          { status: 200 },
        );
      }
      if (pathPart === '/api/v1/my/roster/101/swapdetails') {
        return new Response(JSON.stringify({ SwapStatus: 'none' }), { status: 200 });
      }
      if (pathPart === '/api/v1/my/roster/101/offer/status') {
        return new Response(JSON.stringify({ Offered: false }), { status: 200 });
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
    });

    const server = createServer(cfg, { tokenStore: store, oauthProvider: oauth, deputyClient });
    const [ct, st] = InMemoryTransport.createLinkedPair();
    await server.connect(st);
    closeServer = () => server.close();

    client = new Client({ name: 'test-client', version: '1.0.0' });
    await client.connect(ct);

    const whoami = await client.callTool({ name: 'deputy_whoami', arguments: {} });
    expect((whoami.structuredContent as { user: { name: string } }).user.name).toBe('Sam Lee');

    const myShifts = await client.callTool({ name: 'deputy_list_my_shifts', arguments: {} });
    expect((myShifts.structuredContent as { shifts: unknown[] }).shifts).toHaveLength(1);

    const next = await client.callTool({ name: 'deputy_next_shift', arguments: {} });
    expect((next.structuredContent as { shift: { id: number } }).shift.id).toBe(101);

    const one = await client.callTool({ name: 'deputy_get_shift', arguments: { shiftId: 101 } });
    expect((one.structuredContent as { shift: { areaName: string } }).shift.areaName).toBe(
      'Front Desk',
    );

    const open = await client.callTool({
      name: 'deputy_list_open_shifts',
      arguments: { location: 'Melbourne' },
    });
    const openShifts = (open.structuredContent as {
      openShifts: Array<{ id: number; claimMode: string; hasOverlap: boolean }>;
    }).openShifts;
    expect(openShifts).toHaveLength(2);
    expect(openShifts[0]).toMatchObject({ id: 201, claimMode: 'claim', hasOverlap: true });
    expect(openShifts[1]).toMatchObject({ id: 202, claimMode: 'bid', hasOverlap: false });

    const bids = await client.callTool({ name: 'deputy_list_my_bids', arguments: {} });
    expect((bids.structuredContent as { bids: Array<{ shiftId: number }> }).bids[0]!.shiftId).toBe(
      202,
    );

    const swaps = await client.callTool({
      name: 'deputy_list_swap_options',
      arguments: { myShiftId: 101 },
    });
    expect((swaps.structuredContent as { options: Array<{ id: number }> }).options[0]!.id).toBe(
      301,
    );

    const swapDetails = await client.callTool({
      name: 'deputy_get_swap_details',
      arguments: { shiftId: 101 },
    });
    expect(swapDetails.structuredContent).toMatchObject({ shiftId: 101, details: { SwapStatus: 'none' } });

    const offerStatus = await client.callTool({
      name: 'deputy_get_offer_status',
      arguments: { shiftId: 101 },
    });
    expect(offerStatus.structuredContent).toMatchObject({ shiftId: 101, status: { Offered: false } });
  });
});
