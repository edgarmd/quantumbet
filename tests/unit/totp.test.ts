import { describe, expect, it } from 'vitest';
import { base32Decode, base32Encode, generateSecret, otpauthUri, totp, verifyTotp } from '../../src/app/totp.js';

describe('TOTP (Google Authenticator second factor)', () => {
  // RFC 6238 test vector: secret "12345678901234567890" (ASCII) → base32, SHA1, 6 digits
  const SECRET = base32Encode(Buffer.from('12345678901234567890'));
  it('matches the RFC 6238 vectors', () => {
    expect(totp(SECRET, 59_000)).toBe('287082');
    expect(totp(SECRET, 1111111109_000)).toBe('081804');
    expect(totp(SECRET, 1234567890_000)).toBe('005924');
  });

  it('base32 round-trips', () => {
    const b = Buffer.from('quantumbet-2fa!!');
    expect(base32Decode(base32Encode(b)).equals(b)).toBe(true);
  });

  it('verifies the current code and tolerates ±1 step of drift, rejects the rest', () => {
    const s = generateSecret();
    const now = 1_700_000_000_000;
    expect(verifyTotp(s, totp(s, now), { atMs: now })).toBe(true);
    expect(verifyTotp(s, totp(s, now - 30_000), { atMs: now })).toBe(true); // previous step
    expect(verifyTotp(s, totp(s, now + 30_000), { atMs: now })).toBe(true); // next step
    expect(verifyTotp(s, totp(s, now + 120_000), { atMs: now })).toBe(false); // too far
    expect(verifyTotp(s, '000000', { atMs: now })).toBe(false);
    expect(verifyTotp(s, 'abc', { atMs: now })).toBe(false);
    expect(verifyTotp(s, totp(s, now).slice(0, 5), { atMs: now })).toBe(false);
  });

  it('builds an otpauth URI an authenticator app can read', () => {
    const s = generateSecret();
    expect(otpauthUri(s)).toMatch(new RegExp(`^otpauth://totp/QuantumBet\\?secret=${s}&issuer=QuantumBet&digits=6&period=30$`));
  });
});
