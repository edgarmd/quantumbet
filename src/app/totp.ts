/**
 * TOTP (RFC 6238) — the 6-digit code from Google Authenticator / Authy. Used as a second factor before
 * the bot places a real bet: pressing "Apostar" asks for the current code, and only a valid one lets the
 * single placement click happen. Pure crypto (node:crypto), no network, fully unit-tested.
 *
 * Setup: `qb 2fa setup` prints a secret + otpauth:// URI to add to the authenticator app, once.
 */
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'; // RFC 4648 base32

export function base32Encode(buf: Buffer): string {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of buf) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += ALPHABET[(value << (5 - bits)) & 31];
  return out;
}

export function base32Decode(s: string): Buffer {
  const clean = s.toUpperCase().replace(/[^A-Z2-7]/g, '');
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const ch of clean) {
    const idx = ALPHABET.indexOf(ch);
    if (idx < 0) continue;
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

/** A new random base32 secret (160 bits, the Authenticator default). */
export function generateSecret(): string {
  return base32Encode(randomBytes(20));
}

/** The 6-digit code for a given secret at time `atMs` (default now), step 30 s. */
export function totp(secret: string, atMs: number = Date.now(), step = 30, digits = 6): string {
  const counter = Math.floor(atMs / 1000 / step);
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(counter));
  const hmac = createHmac('sha1', base32Decode(secret)).update(msg).digest();
  const offset = hmac[hmac.length - 1]! & 0x0f;
  const bin = ((hmac[offset]! & 0x7f) << 24) | (hmac[offset + 1]! << 16) | (hmac[offset + 2]! << 8) | hmac[offset + 3]!;
  return String(bin % 10 ** digits).padStart(digits, '0');
}

/**
 * True when `code` matches the secret now, allowing ±`window` steps for clock drift (1 = ±30 s).
 * Constant-time compare of the digits; a non-numeric / wrong-length code is rejected without hashing.
 */
export function verifyTotp(secret: string, code: string, opts: { atMs?: number; window?: number; step?: number } = {}): boolean {
  const clean = (code ?? '').replace(/\D/g, '');
  if (clean.length !== 6 || !secret) return false;
  const at = opts.atMs ?? Date.now();
  const window = opts.window ?? 1;
  const step = opts.step ?? 30;
  for (let w = -window; w <= window; w++) {
    const expected = totp(secret, at + w * step * 1000, step);
    if (clean.length === expected.length && timingSafeEqual(Buffer.from(clean), Buffer.from(expected))) return true;
  }
  return false;
}

/** otpauth:// URI for the QR / manual entry in the authenticator app. */
export function otpauthUri(secret: string, label = 'QuantumBet', issuer = 'QuantumBet'): string {
  return `otpauth://totp/${encodeURIComponent(label)}?secret=${secret}&issuer=${encodeURIComponent(issuer)}&digits=6&period=30`;
}
