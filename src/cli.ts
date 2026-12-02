#!/usr/bin/env node
import { LoginSessionManager } from './auth/loginFlow.js';
import { OAuthProvider } from './auth/OAuthProvider.js';
import { TokenStore } from './auth/tokenStore.js';
import { loadConfig, resolveTokenPath } from './config.js';
import { createServer, createServerDeps } from './server.js';
import { startHttpTransport } from './transports/http.js';
import { startStdioTransport } from './transports/stdio.js';
import { formatToolError } from './util/errors.js';
import { logger } from './util/logger.js';

export type CliCommand = 'serve' | 'login' | 'logout' | 'status' | 'help';

export interface ParsedArgs {
  command: CliCommand;
  httpFlag: boolean;
}

export function parseArgs(argv: readonly string[]): ParsedArgs {
  const args = [...argv];
  let httpFlag = false;
  const positional: string[] = [];

  for (const arg of args) {
    if (arg === '--http') {
      httpFlag = true;
    } else if (arg === '-h' || arg === '--help') {
      return { command: 'help', httpFlag: false };
    } else if (!arg.startsWith('-')) {
      positional.push(arg);
    } else {
      throw new Error(`Unknown option: ${arg}`);
    }
  }

  const cmd = positional[0] ?? 'serve';
  if (cmd === 'serve' || cmd === 'login' || cmd === 'logout' || cmd === 'status') {
    return { command: cmd, httpFlag };
  }
  throw new Error(`Unknown command: ${cmd}`);
}

function printHelp(): void {
  process.stderr.write(
    [
      'Usage: deputy-mcp <command> [options]',
      '',
      'Commands:',
      '  serve [--http]   Start the MCP server (default: stdio, or HTTP with --http / MCP_TRANSPORT=http)',
      '  login            Authenticate with Deputy OAuth 2.0',
      '  logout           Remove stored Deputy OAuth tokens',
      '  status           Show current authentication status',
      '',
    ].join('\n'),
  );
}

async function runStatus(): Promise<void> {
  const tokenStore = new TokenStore(resolveTokenPath());
  const tokens = await tokenStore.read();
  if (!tokens) {
    process.stdout.write(`Not logged in (no tokens at ${tokenStore.filePath}).\n`);
    return;
  }
  const expiresAt = new Date(tokens.expires_at).toISOString();
  const expired = tokens.expires_at <= Date.now();
  process.stdout.write(
    `Logged in to ${tokens.endpoint}\nExpires: ${expiresAt}${expired ? ' (expired — will refresh on next call)' : ''}\nToken file: ${tokenStore.filePath}\n`,
  );
}

async function runLogout(): Promise<void> {
  const tokenStore = new TokenStore(resolveTokenPath());
  await tokenStore.clear();
  process.stdout.write(`Logged out; removed ${tokenStore.filePath}\n`);
}

async function runLogin(): Promise<void> {
  const config = loadConfig();
  logger.addSecret(config.deputyClientSecret);
  const tokenStore = new TokenStore(config.deputyTokenPath);
  const oauth = new OAuthProvider({
    clientId: config.deputyClientId,
    clientSecret: config.deputyClientSecret,
    redirectUri: config.deputyRedirectUri,
    tokenStore,
  });
  const loginManager = new LoginSessionManager(oauth, {
    callbackHost: config.deputyCallbackHost,
  });
  const tokens = await loginManager.loginViaCli();
  process.stdout.write(
    `Login successful!\nEndpoint: ${tokens.endpoint}\nExpires: ${new Date(tokens.expires_at).toISOString()}\n`,
  );
}

export async function main(argv: readonly string[] = process.argv.slice(2)): Promise<void> {
  const { command, httpFlag } = parseArgs(argv);

  if (command === 'help') {
    printHelp();
    return;
  }

  if (command === 'status') {
    await runStatus();
    return;
  }

  if (command === 'logout') {
    await runLogout();
    return;
  }

  if (command === 'login') {
    await runLogin();
    return;
  }

  const env: NodeJS.ProcessEnv = httpFlag
    ? { ...process.env, MCP_TRANSPORT: 'http' }
    : process.env;
  const config = loadConfig(env);

  if (config.mcpTransport === 'http') {
    const sharedDeps = createServerDeps(config);
    await startHttpTransport(config, () => createServer(config, sharedDeps));
    return;
  }

  const server = createServer(config);
  await startStdioTransport(server);
}

const isEntrypoint =
  typeof process.argv[1] === 'string' &&
  (process.argv[1].endsWith('cli.js') || process.argv[1].endsWith('cli.ts'));

if (isEntrypoint) {
  main().catch((err) => {
    logger.error(formatToolError(err));
    process.exit(1);
  });
}
