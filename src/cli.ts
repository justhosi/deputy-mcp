#!/usr/bin/env node
import { loadConfig } from './config.js';
import { createServer } from './server.js';
import { startStdioTransport } from './transports/stdio.js';
import { logger } from './util/logger.js';
import { formatToolError } from './util/errors.js';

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

export async function main(argv: readonly string[] = process.argv.slice(2)): Promise<void> {
  const { command, httpFlag } = parseArgs(argv);

  if (command === 'help') {
    printHelp();
    return;
  }

  if (command === 'login' || command === 'logout' || command === 'status') {
    process.stderr.write(`Command "${command}" is not yet implemented (scheduled for M2).\n`);
    return;
  }

  const env: NodeJS.ProcessEnv = httpFlag
    ? { ...process.env, MCP_TRANSPORT: 'http' }
    : process.env;
  const config = loadConfig(env);

  if (config.mcpTransport === 'http') {
    throw new Error('HTTP transport is not yet implemented (scheduled for M6).');
  }

  const server = createServer(config);
  await startStdioTransport(server);
}

// Execute only when invoked as the CLI entrypoint
const isEntrypoint =
  typeof process.argv[1] === 'string' &&
  (process.argv[1].endsWith('cli.js') || process.argv[1].endsWith('cli.ts'));

if (isEntrypoint) {
  main().catch((err) => {
    logger.error(formatToolError(err));
    process.exit(1);
  });
}
