import type { OAuthProvider } from '../auth/OAuthProvider.js';
import { resolveDateRange } from '../util/dates.js';
import { AuthError, DeputyMcpError } from '../util/errors.js';
import { logger } from '../util/logger.js';
import { DEFAULT_CACHE_TTL_MS, TtlCache } from './cache.js';
import { ENDPOINTS } from './endpoints.js';
import {
  normalizeBid,
  normalizeMe,
  normalizeOpenShift,
  normalizeSetup,
  normalizeShift,
} from './normalize.js';
import type {
  NormalizedBid,
  NormalizedOpenShift,
  NormalizedSetup,
  NormalizedShift,
  NormalizedUser,
  RawMe,
  RawSetup,
  RawShift,
} from './types.js';

const DEFAULT_TIMEOUT_MS = 15_000;
const MAX_GET_RETRIES = 2;
const MAX_RETRY_AFTER_MS = 30_000;

export function parseRetryAfterMs(headerValue: string | null, nowMs = Date.now()): number {
  if (!headerValue) {
    return 1000;
  }
  const seconds = Number(headerValue.trim());
  if (Number.isFinite(seconds) && seconds >= 0) {
    return Math.min(seconds * 1000, MAX_RETRY_AFTER_MS);
  }
  const dateMs = Date.parse(headerValue);
  if (!Number.isNaN(dateMs)) {
    return Math.min(Math.max(0, dateMs - nowMs), MAX_RETRY_AFTER_MS);
  }
  return 1000;
}

export function mapHttpError(status: number, detail?: string): DeputyMcpError {
  if (status === 401) {
    return new AuthError('Not logged in, run deputy_login', 401);
  }
  if (status === 403) {
    return new DeputyMcpError("Your role or workplace doesn't allow this", 'FORBIDDEN', 403);
  }
  if (status === 404 || status === 409) {
    return new DeputyMcpError(
      'Shift was not found or was already taken',
      'NOT_FOUND_OR_TAKEN',
      status,
    );
  }
  if (status === 429) {
    return new DeputyMcpError(
      'Deputy API rate limit exceeded; please try again shortly',
      'RATE_LIMITED',
      429,
    );
  }
  if (status >= 500) {
    return new DeputyMcpError(
      `Deputy API is temporarily unavailable (HTTP ${status})`,
      'SERVER_ERROR',
      status,
    );
  }
  const suffix = detail ? `: ${detail}` : '';
  return new DeputyMcpError(
    `Deputy rejected the request (HTTP ${status})${suffix}`,
    'BAD_REQUEST',
    status,
  );
}

export interface DeputyClientOptions {
  oauthProvider: OAuthProvider;
  timezoneOverride?: string;
  timeoutMs?: number;
  fetchFn?: typeof fetch;
  sleepFn?: (ms: number) => Promise<void>;
  cacheTtlMs?: number;
}

/**
 * HTTP client and domain service for the Deputy /api/v1/my/* endpoints.
 * Enforces 15s timeout, GET-only retries (max 2), 429 Retry-After backoff,
 * single-flight 401 refresh, and 10-minute caching for /me and /my/setup.
 */
export class DeputyClient {
  private readonly oauthProvider: OAuthProvider;
  private readonly timezoneOverride?: string;
  private readonly timeoutMs: number;
  private readonly fetchFn: typeof fetch;
  private readonly sleepFn: (ms: number) => Promise<void>;
  private readonly meCache: TtlCache<string, NormalizedUser>;
  private readonly setupCache: TtlCache<string, NormalizedSetup>;

  constructor(options: DeputyClientOptions) {
    this.oauthProvider = options.oauthProvider;
    this.timezoneOverride = options.timezoneOverride;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.fetchFn = options.fetchFn ?? fetch;
    this.sleepFn = options.sleepFn ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    const ttl = options.cacheTtlMs ?? DEFAULT_CACHE_TTL_MS;
    this.meCache = new TtlCache(ttl);
    this.setupCache = new TtlCache(ttl);
  }

  clearCache(): void {
    this.meCache.clear();
    this.setupCache.clear();
  }

  async get<T>(path: string): Promise<T> {
    return this.request<T>('GET', path);
  }

  async post<T>(path: string, body?: unknown): Promise<T> {
    // POST requests are NEVER retried on network/5xx/429 to prevent duplicate mutations.
    return this.request<T>('POST', path, body);
  }

  private async request<T>(method: 'GET' | 'POST', path: string, body?: unknown): Promise<T> {
    let token = await this.oauthProvider.getValidToken();
    let refreshedAfter401 = false;
    const maxAttempts = method === 'GET' ? 1 + MAX_GET_RETRIES : 1;

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      const url = `${token.endpoint}/api${path}`;
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), this.timeoutMs);

      let response: Response;
      try {
        response = await this.fetchFn(url, {
          method,
          headers: {
            Authorization: `Bearer ${token.access_token}`,
            Accept: 'application/json',
            ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
          },
          body: body !== undefined ? JSON.stringify(body) : undefined,
          signal: controller.signal,
        });
      } catch (err) {
        clearTimeout(timer);
        if (method === 'GET' && attempt < maxAttempts) {
          logger.warn('Deputy GET network/timeout error; retrying', {
            path,
            attempt,
            error: (err as Error).message,
          });
          await this.sleepFn(250 * attempt);
          continue;
        }
        throw new DeputyMcpError(
          `Deputy API request failed: ${(err as Error).message}`,
          'NETWORK_ERROR',
        );
      }

      try {
        if (response.status === 401) {
          if (!refreshedAfter401) {
            refreshedAfter401 = true;
            token = await this.oauthProvider.refresh(token.refresh_token);
            if (method === 'GET') {
              // Do not count a 401 token refresh against the network/5xx retry budget
              attempt--;
              continue;
            }
            // For POST, do not automatically retry the mutation; ask caller/user to re-submit
            throw new DeputyMcpError(
              'Access token expired and was refreshed; please confirm and retry the action.',
              'TOKEN_REFRESHED',
              401,
            );
          }
          throw new AuthError('Not logged in, run deputy_login', 401);
        }

        if (response.status === 429 && method === 'GET' && attempt < maxAttempts) {
          const waitMs = parseRetryAfterMs(response.headers.get('Retry-After'));
          logger.warn('Deputy GET rate limited (429); backing off', { path, attempt, waitMs });
          await this.sleepFn(waitMs);
          continue;
        }

        if (response.status >= 500 && method === 'GET' && attempt < maxAttempts) {
          logger.warn('Deputy GET server error; retrying', {
            path,
            attempt,
            status: response.status,
          });
          await this.sleepFn(250 * attempt);
          continue;
        }

        if (!response.ok) {
          let detail: string | undefined;
          try {
            const text = await response.text();
            if (text) {
              try {
                const parsed = JSON.parse(text) as { error?: { message?: string }; message?: string };
                detail = parsed.error?.message ?? parsed.message ?? text.slice(0, 160);
              } catch {
                detail = text.slice(0, 160);
              }
            }
          } catch {
            // ignore body read failures
          }
          throw mapHttpError(response.status, detail);
        }

        if (response.status === 204) {
          return undefined as T;
        }
        return (await response.json()) as T;
      } finally {
        clearTimeout(timer);
      }
    }

    throw new DeputyMcpError('Deputy API request failed after retries', 'RETRY_EXHAUSTED');
  }

  async whoami(): Promise<NormalizedUser> {
    const cached = this.meCache.get('me');
    if (cached) {
      return cached;
    }
    const raw = await this.get<RawMe>(ENDPOINTS.ME);
    const normalized = normalizeMe(raw);
    this.meCache.set('me', normalized);
    return normalized;
  }

  async getSetup(): Promise<NormalizedSetup> {
    const cached = this.setupCache.get('setup');
    if (cached) {
      return cached;
    }
    const raw = await this.get<RawSetup>(ENDPOINTS.MY_SETUP);
    const normalized = normalizeSetup(raw, this.timezoneOverride);
    this.setupCache.set('setup', normalized);
    return normalized;
  }

  private async getTimezone(setup?: NormalizedSetup): Promise<string> {
    if (this.timezoneOverride) {
      return this.timezoneOverride;
    }
    const s = setup ?? (await this.getSetup());
    return s.defaultTimezone;
  }

  async listMyShifts(from?: string, to?: string): Promise<{
    from: string;
    to: string;
    timezone: string;
    shifts: NormalizedShift[];
  }> {
    const setup = await this.getSetup();
    const timezone = await this.getTimezone(setup);
    const range = resolveDateRange(from, to, timezone);
    const rawList = await this.get<RawShift[]>(ENDPOINTS.myRosterRange(range.from, range.to));
    const list = Array.isArray(rawList) ? rawList : [];
    const shifts = list
      .map((s) => normalizeShift(s, setup, this.timezoneOverride))
      .sort((a, b) => a.startUnix - b.startUnix);
    return { from: range.from, to: range.to, timezone, shifts };
  }

  async nextShift(nowUnix = Math.floor(Date.now() / 1000)): Promise<NormalizedShift | null> {
    const setup = await this.getSetup();
    const rawList = await this.get<RawShift[]>(ENDPOINTS.MY_ROSTER);
    const list = Array.isArray(rawList) ? rawList : [];
    const upcoming = list
      .map((s) => normalizeShift(s, setup, this.timezoneOverride))
      .filter((s) => s.endUnix > nowUnix)
      .sort((a, b) => a.startUnix - b.startUnix);
    return upcoming[0] ?? null;
  }

  async getShift(shiftId: number): Promise<NormalizedShift> {
    const setup = await this.getSetup();
    const raw = await this.get<RawShift>(ENDPOINTS.myRosterById(shiftId));
    return normalizeShift(raw, setup, this.timezoneOverride);
  }

  async listOpenShifts(options?: {
    from?: string;
    to?: string;
    location?: string;
    area?: string;
  }): Promise<{
    timezone: string;
    openShifts: NormalizedOpenShift[];
  }> {
    const setup = await this.getSetup();
    const timezone = await this.getTimezone(setup);
    const hasRange = Boolean(options?.from || options?.to);
    const range = resolveDateRange(options?.from, options?.to, timezone);

    const openPath = hasRange
      ? ENDPOINTS.myRosterOpenRange(range.from, range.to, 0)
      : ENDPOINTS.MY_ROSTER_OPEN;

    const [rawOpen, myRoster] = await Promise.all([
      this.get<RawShift[]>(openPath),
      this.listMyShifts(range.from, range.to),
    ]);

    const openList = Array.isArray(rawOpen) ? rawOpen : [];
    let normalized = openList
      .map((s) => normalizeOpenShift(s, myRoster.shifts, setup, this.timezoneOverride))
      .sort((a, b) => a.startUnix - b.startUnix);

    if (options?.location) {
      const q = options.location.trim().toLowerCase();
      normalized = normalized.filter(
        (s) =>
          String(s.locationId ?? '') === q ||
          (s.locationName?.toLowerCase().includes(q) ?? false),
      );
    }

    if (options?.area) {
      const q = options.area.trim().toLowerCase();
      normalized = normalized.filter(
        (s) =>
          String(s.areaId ?? '') === q || (s.areaName?.toLowerCase().includes(q) ?? false),
      );
    }

    return { timezone, openShifts: normalized };
  }

  async listMyBids(): Promise<NormalizedBid[]> {
    const setup = await this.getSetup();
    const rawList = await this.get<Array<Record<string, unknown>>>(ENDPOINTS.MY_ROSTER_BIDS);
    const list = Array.isArray(rawList) ? rawList : [];
    return list.map((b) => normalizeBid(b, setup, this.timezoneOverride));
  }

  async listSwapOptions(
    myShiftId: number,
    from?: string,
    to?: string,
  ): Promise<{
    myShiftId: number;
    from: string;
    to: string;
    timezone: string;
    options: NormalizedShift[];
  }> {
    const setup = await this.getSetup();
    const timezone = await this.getTimezone(setup);
    const range = resolveDateRange(from, to, timezone);
    const rawList = await this.get<RawShift[]>(
      ENDPOINTS.myRosterSwapOptions(range.from, range.to),
    );
    const list = Array.isArray(rawList) ? rawList : [];
    const options = list
      .filter((s) => Number(s.Id) !== myShiftId)
      .map((s) => normalizeShift(s, setup, this.timezoneOverride))
      .sort((a, b) => a.startUnix - b.startUnix);
    return { myShiftId, from: range.from, to: range.to, timezone, options };
  }

  async getSwapDetails(shiftId: number): Promise<Record<string, unknown>> {
    return this.get<Record<string, unknown>>(ENDPOINTS.myRosterSwapDetails(shiftId));
  }

  async getOfferStatus(shiftId: number): Promise<Record<string, unknown>> {
    return this.get<Record<string, unknown>>(ENDPOINTS.myRosterOfferStatus(shiftId));
  }
}
