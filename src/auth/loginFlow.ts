import crypto from 'node:crypto';
import http from 'node:http';
import open from 'open';
import { AuthError } from '../util/errors.js';
import { logger } from '../util/logger.js';
import type { OAuthProvider } from './OAuthProvider.js';
import type { StoredTokens } from './tokenStore.js';

const STATE_TTL_MS = 10 * 60 * 1000;
const CALLBACK_TIMEOUT_MS = 5 * 60 * 1000;

export interface ParsedRedirect {
  code: string;
  state: string;
}

/**
 * Extracts and validates the OAuth authorization code and state from a callback URL.
 */
export function parseRedirectedUrl(redirectedUrl: string, expectedState: string): ParsedRedirect {
  if (!expectedState) {
    throw new AuthError('No login in progress; run deputy_login first');
  }

  let url: URL;
  try {
    url = new URL(redirectedUrl.trim());
  } catch {
    throw new AuthError('Invalid redirected URL; paste the full callback URL from your browser');
  }

  const oauthError = url.searchParams.get('error');
  if (oauthError) {
    const desc = url.searchParams.get('error_description');
    throw new AuthError(`Deputy OAuth denied: ${oauthError}${desc ? ` (${desc})` : ''}`);
  }

  const code = url.searchParams.get('code');
  const state = url.searchParams.get('state');
  if (!code || !state) {
    throw new AuthError('Redirected URL is missing required "code" or "state" parameters');
  }

  if (state !== expectedState) {
    throw new AuthError('OAuth state mismatch; possible CSRF or stale login URL. Run deputy_login again.');
  }

  return { code, state };
}

export interface StartedLogin {
  authorizeUrl: string;
  state: string;
  redirectUri: string;
  callbackListening: boolean;
  completionPromise: Promise<StoredTokens>;
}

/**
 * Coordinates interactive OAuth login via both a temporary localhost callback server
 * and manual paste-back (deputy_login_complete).
 */
export class LoginSessionManager {
  private readonly oauthProvider: OAuthProvider;
  private readonly callbackHost?: string;
  private pendingState: { value: string; createdAt: number } | null = null;
  private activeServer: http.Server | null = null;
  private activeTimer: NodeJS.Timeout | null = null;

  constructor(oauthProvider: OAuthProvider, options?: { callbackHost?: string }) {
    this.oauthProvider = oauthProvider;
    this.callbackHost = options?.callbackHost;
  }

  async stopCallbackServer(): Promise<void> {
    if (this.activeTimer) {
      clearTimeout(this.activeTimer);
      this.activeTimer = null;
    }
    const srv = this.activeServer;
    this.activeServer = null;
    if (srv) {
      await new Promise<void>((resolve) => {
        srv.close(() => resolve());
      });
    }
  }

  async startLogin(options?: { timeoutMs?: number }): Promise<StartedLogin> {
    await this.stopCallbackServer();

    const state = crypto.randomBytes(24).toString('hex');
    this.pendingState = { value: state, createdAt: Date.now() };
    const authorizeUrl = this.oauthProvider.buildAuthorizeUrl(state);
    const redirect = new URL(this.oauthProvider.redirectUri);
    const expectedPath = redirect.pathname || '/callback';
    const port = redirect.port ? Number(redirect.port) : redirect.protocol === 'https:' ? 443 : 80;
    const hostname =
      this.callbackHost ?? (redirect.hostname === 'localhost' ? '127.0.0.1' : redirect.hostname);

    let resolveCompletion!: (tokens: StoredTokens) => void;
    let rejectCompletion!: (err: Error) => void;
    const completionPromise = new Promise<StoredTokens>((resolve, reject) => {
      resolveCompletion = resolve;
      rejectCompletion = reject;
    });
    // Prevent unhandled rejection if caller uses paste-back instead of awaiting completionPromise
    completionPromise.catch(() => {});

    let callbackListening = false;
    const server = http.createServer(async (req, res) => {
      try {
        const reqUrl = new URL(req.url ?? '/', `http://${hostname}:${port}`);
        if (reqUrl.pathname !== expectedPath) {
          res.writeHead(404, { 'Content-Type': 'text/plain' });
          res.end('Not found');
          return;
        }

        const { code } = parseRedirectedUrl(reqUrl.toString(), state);
        const tokens = await this.oauthProvider.exchangeCode(code);
        this.pendingState = null;

        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(
          '<!doctype html><html><body><h2>Deputy MCP login successful</h2><p>You can close this tab and return to your assistant.</p></body></html>',
        );

        await this.stopCallbackServer();
        resolveCompletion(tokens);
      } catch (err) {
        // Keep the callback server and pendingState alive on invalid/mismatched requests
        // so a stray localhost hit cannot DoS an active login; only success or timeout closes it.
        res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end(`Login failed: ${(err as Error).message}`);
      }
    });

    try {
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, hostname, () => {
          server.removeListener('error', reject);
          resolve();
        });
      });
      this.activeServer = server;
      callbackListening = true;

      const timeoutMs = options?.timeoutMs ?? CALLBACK_TIMEOUT_MS;
      this.activeTimer = setTimeout(() => {
        void this.stopCallbackServer();
        rejectCompletion(new AuthError('OAuth login timed out waiting for callback'));
      }, timeoutMs);
      this.activeTimer.unref();
    } catch (err) {
      logger.warn('Could not bind local OAuth callback server; paste-back still available', {
        error: (err as Error).message,
      });
      server.close();
    }

    return {
      authorizeUrl,
      state,
      redirectUri: this.oauthProvider.redirectUri,
      callbackListening,
      completionPromise,
    };
  }

  async completeFromUrl(redirectedUrl: string): Promise<StoredTokens> {
    if (!this.pendingState) {
      throw new AuthError('No login in progress; run deputy_login first');
    }
    if (Date.now() - this.pendingState.createdAt > STATE_TTL_MS) {
      this.pendingState = null;
      throw new AuthError('Login session expired; run deputy_login again');
    }

    const { code } = parseRedirectedUrl(redirectedUrl, this.pendingState.value);
    const tokens = await this.oauthProvider.exchangeCode(code);
    this.pendingState = null;
    await this.stopCallbackServer();
    return tokens;
  }

  async loginViaCli(): Promise<StoredTokens> {
    const session = await this.startLogin();
    process.stderr.write(
      [
        'Open this URL in your browser to authorize Deputy MCP:',
        '',
        `  ${session.authorizeUrl}`,
        '',
        session.callbackListening
          ? `Waiting for OAuth callback on ${session.redirectUri}...`
          : 'Callback listener unavailable; complete login via deputy_login_complete.',
        '',
      ].join('\n'),
    );

    try {
      await open(session.authorizeUrl);
    } catch {
      // Browser launch is optional (e.g. headless/SSH/Docker)
    }

    return session.completionPromise;
  }
}
