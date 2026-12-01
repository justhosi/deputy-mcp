import { describe, it, expect, afterEach } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { loadConfig, defaultTokenPath } from '../src/config.js';
import { createServer, SERVER_NAME, SERVER_VERSION } from '../src/server.js';
import { createLogger, redactSecrets } from '../src/util/logger.js';
import { parseArgs } from '../src/cli.js';

const baseEnv: NodeJS.ProcessEnv = {
  DEPUTY_CLIENT_ID: 'test-client-id',
  DEPUTY_CLIENT_SECRET: 'test-client-secret-value',
};

describe('config', () => {
  it('loads valid defaults for stdio mode', () => {
    const cfg = loadConfig(baseEnv);
    expect(cfg.deputyClientId).toBe('test-client-id');
    expect(cfg.deputyClientSecret).toBe('test-client-secret-value');
    expect(cfg.deputyRedirectUri).toBe('http://localhost:8788/callback');
    expect(cfg.deputyTokenPath).toBe(defaultTokenPath());
    expect(cfg.deputyReadOnly).toBe(false);
    expect(cfg.deputyEnableUnverifiedWrites).toBe(false);
    expect(cfg.mcpTransport).toBe('stdio');
    expect(cfg.mcpHttpHost).toBe('127.0.0.1');
    expect(cfg.mcpHttpPort).toBe(3000);
  });

  it('throws when DEPUTY_CLIENT_ID or DEPUTY_CLIENT_SECRET is missing', () => {
    expect(() => loadConfig({})).toThrow(/DEPUTY_CLIENT_ID/);
    expect(() => loadConfig({ DEPUTY_CLIENT_ID: 'id' })).toThrow(/DEPUTY_CLIENT_SECRET/);
  });

  it('requires MCP_HTTP_API_KEY when MCP_TRANSPORT=http', () => {
    expect(() =>
      loadConfig({
        ...baseEnv,
        MCP_TRANSPORT: 'http',
      }),
    ).toThrow(/MCP_HTTP_API_KEY/);

    const httpCfg = loadConfig({
      ...baseEnv,
      MCP_TRANSPORT: 'http',
      MCP_HTTP_API_KEY: 'super-secret-http-key',
    });
    expect(httpCfg.mcpTransport).toBe('http');
    expect(httpCfg.mcpHttpApiKey).toBe('super-secret-http-key');
  });
});

describe('logger', () => {
  it('redacts bearer tokens, JSON secrets, and registered secrets', () => {
    const lines: string[] = [];
    const log = createLogger('info', (line) => lines.push(line));
    log.addSecret('my-top-secret-1234');

    log.info('auth header Bearer abc.def.ghi and secret my-top-secret-1234', {
      access_token: 'tok-999',
      refresh_token: 'ref-888',
    });

    expect(lines).toHaveLength(1);
    const out = lines[0]!;
    expect(out).not.toContain('abc.def.ghi');
    expect(out).not.toContain('my-top-secret-1234');
    expect(out).not.toContain('tok-999');
    expect(out).not.toContain('ref-888');
    expect(out).toContain('[REDACTED]');
    expect(redactSecrets('code=xyz123&state=ok')).toBe('code=[REDACTED]&state=ok');
  });
});

describe('cli arg parsing', () => {
  it('parses subcommands and --http flag', () => {
    expect(parseArgs([])).toEqual({ command: 'serve', httpFlag: false });
    expect(parseArgs(['serve', '--http'])).toEqual({ command: 'serve', httpFlag: true });
    expect(parseArgs(['login'])).toEqual({ command: 'login', httpFlag: false });
    expect(parseArgs(['logout'])).toEqual({ command: 'logout', httpFlag: false });
    expect(parseArgs(['status'])).toEqual({ command: 'status', httpFlag: false });
    expect(parseArgs(['--help'])).toEqual({ command: 'help', httpFlag: false });
    expect(() => parseArgs(['bogus'])).toThrow(/Unknown command/);
  });
});

describe('mcp server (in-memory client)', () => {
  let client: Client | undefined;
  let serverClose: (() => Promise<void>) | undefined;

  afterEach(async () => {
    await client?.close();
    await serverClose?.();
  });

  it('lists and calls deputy_ping tool', async () => {
    const cfg = loadConfig(baseEnv);
    const server = createServer(cfg);
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();

    await server.connect(serverTransport);
    serverClose = () => server.close();

    client = new Client({ name: 'test-client', version: '1.0.0' });
    await client.connect(clientTransport);

    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name)).toContain('deputy_ping');

    const result = await client.callTool({ name: 'deputy_ping', arguments: {} });
    expect(result.isError).not.toBe(true);
    expect(result.structuredContent).toEqual({
      status: 'ok',
      server: SERVER_NAME,
      version: SERVER_VERSION,
      readOnly: false,
      unverifiedWritesEnabled: false,
    });
  });
});
