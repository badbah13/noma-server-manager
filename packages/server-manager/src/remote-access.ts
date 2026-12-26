import { randomBytes } from 'node:crypto';
import type { ServerRecord } from '@noma/shared';

export const PASSCODE_LENGTH = 6;
/** Port of the LAN remote API that the phone app calls. */
export const REMOTE_API_PORT = 8765;
const MAX_FAILED_ATTEMPTS = 5;
const LOCKOUT_DURATION_MS = 5 * 60_000; // 5 minutes

export interface PasscodeRecord {
  serverId: string;
  passcodeHash: string;
  failedAttempts: number;
  lockedUntil: number; // epoch ms, 0 if not locked
}

/** In-memory store of per-server passcodes. Persists while the daemon runs. */
const passcodeStore = new Map<string, PasscodeRecord>();

/**
 * Generate a new random numeric passcode for a server.
 * Returns the passcode string (to show to the user) and its SHA-256 hash.
 */
export function generatePasscode(): string {
  return randomBytes(3).toString('hex').slice(0, PASSCODE_LENGTH);
}

/**
 * Hash a passcode for storage.
 */
export function hashPasscode(passcode: string): string {
  return randomBytes(16).toString('hex') + ':' + require('node:crypto').createHash('sha256').update(passcode).digest('hex');
}

/**
 * Verify a passcode against a stored hash.
 */
export function verifyPasscode(passcode: string, hash: string): boolean {
  const [salt, expected] = hash.split(':');
  const computed = require('node:crypto').createHash('sha256').update(passcode).digest('hex');
  return computed === expected;
}

/**
 * Record a failed passcode attempt for a server.
 * Returns the updated record and whether the account is now locked.
 */
export function recordFailedAttempt(serverId: string): { record: PasscodeRecord; locked: boolean } {
  const record = passcodeStore.get(serverId) || {
    serverId,
    passcodeHash: '',
    failedAttempts: 0,
    lockedUntil: 0,
  };

  record.failedAttempts += 1;
  if (record.failedAttempts >= MAX_FAILED_ATTEMPTS) {
    record.lockedUntil = Date.now() + LOCKOUT_DURATION_MS;
  }
  passcodeStore.set(serverId, record);
  const locked = record.lockedUntil > Date.now();
  return { record, locked };
}

/**
 * Reset the passcode failure state for a server (e.g. after successful pairing).
 */
export function resetPasscodeState(serverId: string): void {
  passcodeStore.delete(serverId);
}

/**
 * Check if a server is currently locked out.
 */
export function isServerLocked(serverId: string): boolean {
  const record = passcodeStore.get(serverId);
  if (!record) return false;
  return record.lockedUntil > Date.now();
}

/**
 * Get the remaining lockout time for a server.
 */
export function getLockoutRemaining(serverId: string): number {
  const record = passcodeStore.get(serverId);
  if (!record) return 0;
  return Math.max(0, record.lockedUntil - Date.now());
}

/**
 * Set a passcode hash for a server (called after user sets it in the UI).
 */
export function setPasscode(serverId: string, passcode: string): void {
  const hash = hashPasscode(passcode);
  passcodeStore.set(serverId, {
    serverId,
    passcodeHash: hash,
    failedAttempts: 0,
    lockedUntil: 0,
  });
}

/** Default passcode - no passcode required (remote disabled) */
export const DEFAULT_PASSCODE_HASH = hashPasscode('');

/** Get the passcode record for a server, or null if not set */
export function getPasscodeRecord(serverId: string): PasscodeRecord | null {
  return passcodeStore.get(serverId) || null;
}

/**
 * For testing / serialization.
 */
export function getAllPasscodes(): Map<string, PasscodeRecord> {
  return new Map(passcodeStore);
}
