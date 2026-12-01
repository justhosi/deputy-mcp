export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

const LEVEL_ORDER: Record<LogLevel, number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
};

const SECRET_KEY_RE =
  /("(?:access_token|refresh_token|client_secret|api_key|authorization|mcp_http_api_key|deputy_client_secret)"\s*:\s*")[^"]*(")/gi;
const BEARER_RE = /(Bearer\s+)[A-Za-z0-9._~+/=-]+/gi;
const PARAM_SECRET_RE =
  /((?:access_token|refresh_token|client_secret|api_key|code)=)[^&\s]+/gi;

/**
 * Redacts known secret/token patterns from log strings so credentials never leak to stderr.
 */
export function redactSecrets(input: string, extraSecrets: readonly string[] = []): string {
  let out = input
    .replace(BEARER_RE, '$1[REDACTED]')
    .replace(SECRET_KEY_RE, '$1[REDACTED]$2')
    .replace(PARAM_SECRET_RE, '$1[REDACTED]');

  for (const secret of extraSecrets) {
    if (secret && secret.length >= 4) {
      out = out.split(secret).join('[REDACTED]');
    }
  }
  return out;
}

export interface Logger {
  debug(message: string, meta?: Record<string, unknown>): void;
  info(message: string, meta?: Record<string, unknown>): void;
  warn(message: string, meta?: Record<string, unknown>): void;
  error(message: string, meta?: Record<string, unknown>): void;
  addSecret(secret: string): void;
}

export function createLogger(
  minLevel: LogLevel = 'info',
  sink: (line: string) => void = (line) => {
    process.stderr.write(line);
  },
): Logger {
  const secrets: string[] = [];

  function shouldLog(level: LogLevel): boolean {
    return LEVEL_ORDER[level] >= LEVEL_ORDER[minLevel];
  }

  function write(level: LogLevel, message: string, meta?: Record<string, unknown>): void {
    if (!shouldLog(level)) {
      return;
    }
    const ts = new Date().toISOString();
    const metaStr = meta ? ` ${JSON.stringify(meta)}` : '';
    const raw = `[${ts}] ${level.toUpperCase()} ${message}${metaStr}\n`;
    sink(redactSecrets(raw, secrets));
  }

  return {
    debug: (message, meta) => write('debug', message, meta),
    info: (message, meta) => write('info', message, meta),
    warn: (message, meta) => write('warn', message, meta),
    error: (message, meta) => write('error', message, meta),
    addSecret(secret: string) {
      if (secret && !secrets.includes(secret)) {
        secrets.push(secret);
      }
    },
  };
}

function parseLogLevel(raw: string | undefined): LogLevel {
  if (raw === 'debug' || raw === 'info' || raw === 'warn' || raw === 'error') {
    return raw;
  }
  return 'info';
}

export const logger = createLogger(parseLogLevel(process.env.LOG_LEVEL));
