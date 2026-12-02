import crypto from 'node:crypto';
import http from 'node:http';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { isInitializeRequest } from '@modelcontextprotocol/sdk/types.js';
import type { AppConfig } from '../config.js';
import { logger } from '../util/logger.js';

const MAX_BODY_BYTES = 2 * 1024 * 1024;
const MAX_SESSIONS = 20;

function sha256(value: string): Buffer {
  return crypto.createHash('sha256').update(value, 'utf8').digest();
}

/**
 * Compares the Authorization: Bearer <token> header against expectedKey in constant time.
 */
export function verifyBearerToken(authHeader: string | undefined, expectedKey: string): boolean {
  if (!authHeader) {
    return false;
  }
  const match = /^Bearer\s+(.+)$/i.exec(authHeader.trim());
  if (!match?.[1]) {
    return false;
  }
  return crypto.timingSafeEqual(sha256(match[1]), sha256(expectedKey));
}

/**
 * Validates the Origin header (when present) to prevent DNS rebinding attacks.
 * Non-browser clients that omit Origin are allowed (they still require Bearer auth).
 */
export function isAllowedOrigin(originHeader: string | undefined, configuredHost: string): boolean {
  if (!originHeader) {
    return true;
  }
  let parsed: URL;
  try {
    parsed = new URL(originHeader);
  } catch {
    return false;
  }
  const host = parsed.hostname.toLowerCase();
  if (host === 'localhost' || host === '127.0.0.1' || host === '[::1]') {
    return true;
  }
  if (configuredHost !== '0.0.0.0' && host === configuredHost.toLowerCase()) {
    return true;
  }
  return false;
}

async function readJsonBody(req: http.IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = chunk as Buffer;
    total += buf.length;
    if (total > MAX_BODY_BYTES) {
      throw Object.assign(new Error('Request body too large'), { statusCode: 413 });
    }
    chunks.push(buf);
  }
  const raw = Buffer.concat(chunks).toString('utf8');
  if (!raw.trim()) {
    return undefined;
  }
  try {
    return JSON.parse(raw);
  } catch {
    throw Object.assign(new Error('Invalid JSON body'), { statusCode: 400 });
  }
}

export interface HttpTransportHandle {
  server: http.Server;
  host: string;
  port: number;
  close: () => Promise<void>;
}

/**
 * Starts the Streamable HTTP transport on /mcp, protected by MCP_HTTP_API_KEY
 * and Origin validation. Refuses to start if MCP_HTTP_API_KEY is missing.
 */
export async function startHttpTransport(
  config: AppConfig,
  serverFactory: () => McpServer,
): Promise<HttpTransportHandle> {
  const apiKey = config.mcpHttpApiKey;
  if (!apiKey) {
    throw new Error('MCP_HTTP_API_KEY is required when MCP_TRANSPORT=http');
  }

  const sessions = new Map<string, StreamableHTTPServerTransport>();

  const httpServer = http.createServer(async (req, res) => {
    try {
      const reqUrl = new URL(req.url ?? '/', `http://${req.headers.host ?? '127.0.0.1'}`);
      if (reqUrl.pathname !== '/mcp') {
        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Not found' }));
        return;
      }

      if (!isAllowedOrigin(req.headers.origin, config.mcpHttpHost)) {
        res.writeHead(403, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Forbidden origin' }));
        return;
      }

      if (!verifyBearerToken(req.headers.authorization, apiKey)) {
        res.writeHead(401, {
          'Content-Type': 'application/json',
          'WWW-Authenticate': 'Bearer',
        });
        res.end(JSON.stringify({ error: 'Unauthorized' }));
        return;
      }

      const sessionIdHeader = req.headers['mcp-session-id'];
      const sessionId = Array.isArray(sessionIdHeader) ? sessionIdHeader[0] : sessionIdHeader;

      if (req.method === 'POST') {
        const body = await readJsonBody(req);

        if (sessionId) {
          const existing = sessions.get(sessionId);
          if (!existing) {
            res.writeHead(404, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: 'Session not found' }));
            return;
          }
          await existing.handleRequest(req, res, body);
          return;
        }

        if (!isInitializeRequest(body)) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'Bad Request: missing session ID or initialize request' }));
          return;
        }

        if (sessions.size >= MAX_SESSIONS) {
          res.writeHead(503, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'Too many active MCP sessions' }));
          return;
        }

        const mcpServer = serverFactory();
        const transport = new StreamableHTTPServerTransport({
          sessionIdGenerator: () => crypto.randomUUID(),
          onsessioninitialized: (sid) => {
            sessions.set(sid, transport);
          },
        });

        transport.onclose = () => {
          if (transport.sessionId) {
            sessions.delete(transport.sessionId);
          }
          void mcpServer.close();
        };

        await mcpServer.connect(transport);
        await transport.handleRequest(req, res, body);
        return;
      }

      if (req.method === 'GET' || req.method === 'DELETE') {
        if (!sessionId || !sessions.has(sessionId)) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'Invalid or missing mcp-session-id' }));
          return;
        }
        const transport = sessions.get(sessionId)!;
        await transport.handleRequest(req, res);
        return;
      }

      res.writeHead(405, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Method not allowed' }));
    } catch (err) {
      const statusCode =
        typeof (err as { statusCode?: unknown }).statusCode === 'number'
          ? (err as { statusCode: number }).statusCode
          : 500;
      logger.error('HTTP transport error', {
        statusCode,
        error: err instanceof Error ? err.message : String(err),
      });
      if (!res.headersSent) {
        res.writeHead(statusCode, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            error: statusCode >= 500 ? 'Internal server error' : (err as Error).message,
          }),
        );
      }
    }
  });

  await new Promise<void>((resolve, reject) => {
    httpServer.once('error', reject);
    httpServer.listen(config.mcpHttpPort, config.mcpHttpHost, () => {
      httpServer.removeListener('error', reject);
      resolve();
    });
  });

  const addr = httpServer.address();
  const actualPort = addr && typeof addr !== 'string' ? addr.port : config.mcpHttpPort;

  logger.info('Deputy MCP server running on Streamable HTTP transport', {
    host: config.mcpHttpHost,
    port: actualPort,
    path: '/mcp',
  });

  return {
    server: httpServer,
    host: config.mcpHttpHost,
    port: actualPort,
    close: async () => {
      for (const transport of sessions.values()) {
        await transport.close().catch(() => {});
      }
      sessions.clear();
      await new Promise<void>((resolve) => httpServer.close(() => resolve()));
    },
  };
}
