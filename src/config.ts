import os from 'node:os';
import path from 'node:path';
import { z } from 'zod';

const booleanEnv = (defaultValue: boolean) =>
  z
    .string()
    .optional()
    .transform((val, ctx) => {
      if (val === undefined || val === '') {
        return defaultValue;
      }
      const normalized = val.trim().toLowerCase();
      if (normalized === 'true' || normalized === '1' || normalized === 'yes') {
        return true;
      }
      if (normalized === 'false' || normalized === '0' || normalized === 'no') {
        return false;
      }
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `Invalid boolean value "${val}"; expected true or false`,
      });
      return z.NEVER;
    });

export function defaultTokenPath(): string {
  return path.join(os.homedir(), '.config', 'deputy-mcp', 'tokens.json');
}

export function resolveTokenPath(env: NodeJS.ProcessEnv = process.env): string {
  const raw = env.DEPUTY_TOKEN_PATH?.trim();
  return raw && raw.length > 0 ? raw : defaultTokenPath();
}

const rawEnvSchema = z.object({
  DEPUTY_CLIENT_ID: z.string().trim().min(1, 'DEPUTY_CLIENT_ID is required'),
  DEPUTY_CLIENT_SECRET: z.string().trim().min(1, 'DEPUTY_CLIENT_SECRET is required'),
  DEPUTY_REDIRECT_URI: z
    .string()
    .trim()
    .url('DEPUTY_REDIRECT_URI must be a valid URL')
    .default('http://localhost:8788/callback'),
  DEPUTY_CALLBACK_HOST: z
    .string()
    .trim()
    .optional()
    .transform((val) => (val && val.length > 0 ? val : undefined)),
  DEPUTY_TOKEN_PATH: z
    .string()
    .trim()
    .optional()
    .transform((val) => (val && val.length > 0 ? val : defaultTokenPath())),
  DEPUTY_TIMEZONE: z
    .string()
    .trim()
    .optional()
    .transform((val) => (val && val.length > 0 ? val : undefined)),
  DEPUTY_READ_ONLY: booleanEnv(false),
  DEPUTY_ENABLE_UNVERIFIED_WRITES: booleanEnv(false),
  MCP_TRANSPORT: z.enum(['stdio', 'http']).default('stdio'),
  MCP_HTTP_HOST: z
    .string()
    .trim()
    .min(1)
    .default('127.0.0.1'),
  MCP_HTTP_PORT: z.coerce
    .number()
    .int()
    .min(1)
    .max(65535)
    .default(3000),
  MCP_HTTP_API_KEY: z
    .string()
    .trim()
    .optional()
    .transform((val) => (val && val.length > 0 ? val : undefined)),
});

export interface AppConfig {
  deputyClientId: string;
  deputyClientSecret: string;
  deputyRedirectUri: string;
  deputyCallbackHost?: string;
  deputyTokenPath: string;
  deputyTimezone?: string;
  deputyReadOnly: boolean;
  deputyEnableUnverifiedWrites: boolean;
  mcpTransport: 'stdio' | 'http';
  mcpHttpHost: string;
  mcpHttpPort: number;
  mcpHttpApiKey?: string;
}

/**
 * Parses and validates environment variables into a typed AppConfig.
 * Enforces that MCP_HTTP_API_KEY is present whenever MCP_TRANSPORT is "http".
 */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const parsed = rawEnvSchema.safeParse(env);
  if (!parsed.success) {
    const issues = parsed.error.issues
      .map((issue) => `${issue.path.join('.') || 'env'}: ${issue.message}`)
      .join('; ');
    throw new Error(`Invalid configuration: ${issues}`);
  }

  const data = parsed.data;
  if (data.MCP_TRANSPORT === 'http' && !data.MCP_HTTP_API_KEY) {
    throw new Error(
      'Invalid configuration: MCP_HTTP_API_KEY is required when MCP_TRANSPORT=http',
    );
  }

  return {
    deputyClientId: data.DEPUTY_CLIENT_ID,
    deputyClientSecret: data.DEPUTY_CLIENT_SECRET,
    deputyRedirectUri: data.DEPUTY_REDIRECT_URI,
    deputyCallbackHost: data.DEPUTY_CALLBACK_HOST,
    deputyTokenPath: data.DEPUTY_TOKEN_PATH,
    deputyTimezone: data.DEPUTY_TIMEZONE,
    deputyReadOnly: data.DEPUTY_READ_ONLY,
    deputyEnableUnverifiedWrites: data.DEPUTY_ENABLE_UNVERIFIED_WRITES,
    mcpTransport: data.MCP_TRANSPORT,
    mcpHttpHost: data.MCP_HTTP_HOST,
    mcpHttpPort: data.MCP_HTTP_PORT,
    mcpHttpApiKey: data.MCP_HTTP_API_KEY,
  };
}
