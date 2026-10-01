/** Where the 2FA secret lives: data/2fa.secret (0600), created by `qb 2fa setup`. Separate from .env so
 *  it is never printed with the rest of the config. Returns undefined when 2FA isn't set up. */
import fs from 'node:fs';
import path from 'node:path';

const file = (dataDir: string) => path.join(dataDir, '2fa.secret');

export function loadTotpSecret(dataDir: string): string | undefined {
  try {
    const s = fs.readFileSync(file(dataDir), 'utf8').trim();
    return s || undefined;
  } catch {
    return process.env.QB_TOTP_SECRET || undefined;
  }
}

export function saveTotpSecret(dataDir: string, secret: string): string {
  fs.mkdirSync(dataDir, { recursive: true });
  fs.writeFileSync(file(dataDir), secret, { mode: 0o600 });
  return file(dataDir);
}
