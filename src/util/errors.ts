/**
 * Base error for Deputy MCP operations that should surface cleanly to users/tools
 * without exposing stack traces or secrets.
 */
export class DeputyMcpError extends Error {
  readonly code: string;
  readonly statusCode?: number;

  constructor(message: string, code = 'DEPUTY_ERROR', statusCode?: number) {
    super(message);
    this.name = 'DeputyMcpError';
    this.code = code;
    this.statusCode = statusCode;
  }
}

export class AuthError extends DeputyMcpError {
  constructor(message = 'Not logged in, run deputy_login', statusCode = 401) {
    super(message, 'AUTH_ERROR', statusCode);
    this.name = 'AuthError';
  }
}

/**
 * Formats any thrown value into a concise user-facing error message without stack traces.
 */
export function formatToolError(err: unknown): string {
  if (err instanceof DeputyMcpError) {
    return err.message;
  }
  if (err instanceof Error) {
    return err.message;
  }
  return String(err);
}
