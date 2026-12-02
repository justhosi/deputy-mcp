import { z } from 'zod';
import { AuthError } from '../util/errors.js';
import { logger } from '../util/logger.js';
import type { StoredTokens, TokenStore } from './tokenStore.js';

export const DEFAULT_AUTHORIZE_URL = 'https://once.deputy.com/my/oauth/login';
export const DEFAULT_TOKEN_URL = 'https://once.deputy.com/my/oauth/access_token';
export const OAUTH_SCOPE = 'longlife_refresh_token';
const REFRESH_MARGIN_MS = 5 * 60 * 1000;

const tokenResponseSchema = z.object({
  access_token: z.string().min(1),
  refresh_token: z.string().min(1),
  expires_in: z.coerce.number().positive(),
  endpoint: z.string().min(1).optional(),
  scope: z.string().optional(),
});

export function normalizeEndpoint(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, '');
  const withScheme =
    trimmed.startsWith('http://') || trimmed.startsWith('https://')
      ? trimmed
      : `https://${trimmed}`;

  const parsed = new URL(withScheme);
  const isLocalhost =
    parsed.hostname === 'localhost' ||
    parsed.hostname === '127.0.0.1' ||
    parsed.hostname === '[::1]';
  if (parsed.protocol !== 'https:' && !isLocalhost) {
    throw new AuthError('Deputy endpoint must use HTTPS (http:// is only allowed for localhost)');
  }
  return withScheme;
}

export interface OAuthProviderOptions {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  tokenStore: TokenStore;
  authorizeUrl?: string;
  tokenUrl?: string;
  fetchFn?: typeof fetch;
}

export interface AuthStatus {
  loggedIn: boolean;
  endpoint?: string;
  expiresAt?: string;
  expired?: boolean;
  tokenPath: string;
}

/**
 * Manages Deputy OAuth 2.0 authorization URLs, code exchange, token refresh
 * (serialized behind a single-flight lock with refresh-token rotation), and logout.
 */
export class OAuthProvider {
  readonly clientId: string;
  readonly clientSecret: string;
  readonly redirectUri: string;
  readonly tokenStore: TokenStore;
  readonly authorizeUrl: string;
  readonly tokenUrl: string;
  private readonly fetchFn: typeof fetch;
  private refreshPromise: Promise<StoredTokens> | null = null;

  constructor(options: OAuthProviderOptions) {
    this.clientId = options.clientId;
    this.clientSecret = options.clientSecret;
    this.redirectUri = options.redirectUri;
    this.tokenStore = options.tokenStore;
    this.authorizeUrl = options.authorizeUrl ?? DEFAULT_AUTHORIZE_URL;
    this.tokenUrl = options.tokenUrl ?? DEFAULT_TOKEN_URL;
    this.fetchFn = options.fetchFn ?? fetch;
  }

  buildAuthorizeUrl(state: string): string {
    const url = new URL(this.authorizeUrl);
    url.searchParams.set('client_id', this.clientId);
    url.searchParams.set('redirect_uri', this.redirectUri);
    url.searchParams.set('response_type', 'code');
    url.searchParams.set('scope', OAUTH_SCOPE);
    url.searchParams.set('state', state);
    return url.toString();
  }

  async exchangeCode(code: string): Promise<StoredTokens> {
    const body = new URLSearchParams({
      client_id: this.clientId,
      client_secret: this.clientSecret,
      redirect_uri: this.redirectUri,
      grant_type: 'authorization_code',
      code,
      scope: OAUTH_SCOPE,
    });

    const response = await this.fetchFn(this.tokenUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
    });

    if (!response.ok) {
      throw new AuthError(
        `OAuth code exchange failed (HTTP ${response.status}); run deputy_login again`,
        response.status,
      );
    }

    const json = await response.json();
    const parsed = tokenResponseSchema.safeParse(json);
    if (!parsed.success || !parsed.data.endpoint) {
      throw new AuthError('Invalid OAuth token response from Deputy (missing endpoint or tokens)');
    }

    const tokens: StoredTokens = {
      access_token: parsed.data.access_token,
      refresh_token: parsed.data.refresh_token,
      expires_at: Date.now() + parsed.data.expires_in * 1000,
      endpoint: normalizeEndpoint(parsed.data.endpoint),
      scope: parsed.data.scope ?? OAUTH_SCOPE,
    };

    await this.tokenStore.write(tokens);
    logger.info('Deputy OAuth login completed', { endpoint: tokens.endpoint });
    return tokens;
  }

  async getValidToken(): Promise<StoredTokens> {
    const tokens = await this.tokenStore.read();
    if (!tokens) {
      throw new AuthError('Not logged in, run deputy_login');
    }

    if (tokens.expires_at - Date.now() < REFRESH_MARGIN_MS) {
      return this.refresh(tokens.refresh_token);
    }
    return tokens;
  }

  /**
   * Refreshes the access token using the stored refresh token.
   * Serialized behind a single-flight lock so concurrent 401s or near-expiry
   * requests perform only one refresh and persist the rotated refresh token.
   */
  async refresh(expectedRefreshToken?: string): Promise<StoredTokens> {
    if (this.refreshPromise) {
      return this.refreshPromise;
    }

    this.refreshPromise = this.performRefresh(expectedRefreshToken).finally(() => {
      this.refreshPromise = null;
    });
    return this.refreshPromise;
  }

  private async performRefresh(expectedRefreshToken?: string): Promise<StoredTokens> {
    const current = await this.tokenStore.read();
    if (!current) {
      throw new AuthError('Not logged in, run deputy_login');
    }

    // If another caller already rotated the refresh token while we waited, reuse it.
    if (expectedRefreshToken && current.refresh_token !== expectedRefreshToken) {
      return current;
    }

    const refreshUrl = `${normalizeEndpoint(current.endpoint)}/oauth/access_token`;
    const body = new URLSearchParams({
      client_id: this.clientId,
      client_secret: this.clientSecret,
      redirect_uri: this.redirectUri,
      grant_type: 'refresh_token',
      refresh_token: current.refresh_token,
    });

    const response = await this.fetchFn(refreshUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
    });

    if (response.status === 400 || response.status === 401 || response.status === 403) {
      throw new AuthError('Not logged in, run deputy_login', response.status);
    }
    if (!response.ok) {
      throw new AuthError(
        `OAuth token refresh failed (HTTP ${response.status}); run deputy_login`,
        response.status,
      );
    }

    const json = await response.json();
    const parsed = tokenResponseSchema.safeParse(json);
    if (!parsed.success) {
      throw new AuthError('Invalid refresh response from Deputy; run deputy_login');
    }

    const updated: StoredTokens = {
      access_token: parsed.data.access_token,
      refresh_token: parsed.data.refresh_token,
      expires_at: Date.now() + parsed.data.expires_in * 1000,
      endpoint: parsed.data.endpoint
        ? normalizeEndpoint(parsed.data.endpoint)
        : current.endpoint,
      scope: parsed.data.scope ?? current.scope,
    };

    await this.tokenStore.write(updated);
    logger.info('Refreshed Deputy OAuth token', { endpoint: updated.endpoint });
    return updated;
  }

  async getStatus(): Promise<AuthStatus> {
    const tokens = await this.tokenStore.read();
    if (!tokens) {
      return {
        loggedIn: false,
        tokenPath: this.tokenStore.filePath,
      };
    }

    return {
      loggedIn: true,
      endpoint: tokens.endpoint,
      expiresAt: new Date(tokens.expires_at).toISOString(),
      expired: tokens.expires_at <= Date.now(),
      tokenPath: this.tokenStore.filePath,
    };
  }

  async logout(): Promise<void> {
    await this.tokenStore.clear();
    logger.info('Cleared Deputy OAuth tokens');
  }
}
