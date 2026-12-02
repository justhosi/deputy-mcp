import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { AuthError } from '../util/errors.js';

export const storedTokensSchema = z.object({
  access_token: z.string().min(1),
  refresh_token: z.string().min(1),
  expires_at: z.number().finite(),
  endpoint: z.string().min(1),
  scope: z.string().default('longlife_refresh_token'),
});

export type StoredTokens = z.infer<typeof storedTokensSchema>;

/**
 * Persists OAuth tokens atomically with 0600 permissions.
 */
export class TokenStore {
  readonly filePath: string;

  constructor(filePath: string) {
    this.filePath = filePath;
  }

  async read(): Promise<StoredTokens | null> {
    let raw: string;
    try {
      raw = await fs.readFile(this.filePath, 'utf8');
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
        return null;
      }
      throw new AuthError(`Failed to read token file: ${(err as Error).message}`);
    }

    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(raw);
    } catch {
      throw new AuthError('Stored token file is corrupted; run deputy_login');
    }

    const result = storedTokensSchema.safeParse(parsedJson);
    if (!result.success) {
      throw new AuthError('Stored token file is invalid; run deputy_login');
    }
    return result.data;
  }

  async write(tokens: StoredTokens): Promise<void> {
    const validated = storedTokensSchema.parse(tokens);
    const dir = path.dirname(this.filePath);
    await fs.mkdir(dir, { recursive: true, mode: 0o700 });

    const tmpPath = path.join(
      dir,
      `.${path.basename(this.filePath)}.tmp.${process.pid}.${crypto.randomUUID()}`,
    );

    try {
      await fs.writeFile(tmpPath, JSON.stringify(validated, null, 2) + '\n', {
        encoding: 'utf8',
        mode: 0o600,
      });
      await fs.chmod(tmpPath, 0o600);
      await fs.rename(tmpPath, this.filePath);
    } catch (err) {
      await fs.rm(tmpPath, { force: true }).catch(() => {});
      throw err;
    }
  }

  async clear(): Promise<void> {
    await fs.rm(this.filePath, { force: true });
  }
}
