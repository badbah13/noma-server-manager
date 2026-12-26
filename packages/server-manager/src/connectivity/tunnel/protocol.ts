import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';

/**
 * Protocol for the Noma tunnel (agent <-> relay).
 *
 * Handshake (first line, JSON, sent before any encrypted frame):
 *   { v: 1, tunnelId: "noma-...", token: "<32+ char secret>" }
 * Both sides then derive a session key from the token and tunnel id with HKDF and wrap the TCP
 * connection in AES-256-GCM frames. Each frame is:
 *   [uint32 length][12 byte IV][16 byte tag][ciphertext]
 * Plaintext starts with 1 type byte:
 *   0 = JSON control message (utf8)
 *   1 = stream data: [uint32 streamId][payload bytes]
 *
 * The relay never forwards anything except the configured Minecraft TCP port: stream ids are
 * created only by the relay for incoming public connections, and the agent only opens its fixed
 * local target port for them.
 */

export const PROTOCOL_VERSION = 1;
export const MAX_FRAME_BYTES = 64 * 1024;
const MAX_PLAINTEXT = MAX_FRAME_BYTES - 1 - 4;
const HEADER_BYTES = 4 + 12 + 16;

export function deriveSessionKey(tunnelId: string, token: string): Buffer {
  return Buffer.from(hkdfSync('sha256', Buffer.from(token, 'utf8'), Buffer.from(tunnelId, 'utf8'), 'noma-tunnel-v1', 32));
}

export function encryptFrame(key: Buffer, type: number, payload: Buffer): Buffer {
  if (payload.length > MAX_PLAINTEXT) throw new Error('Frame payload is too large.');
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from([type]));
  const ciphertext = Buffer.concat([cipher.update(payload), cipher.final()]);
  const tag = cipher.getAuthTag();
  const frame = Buffer.allocUnsafe(HEADER_BYTES + ciphertext.length);
  frame.writeUInt32BE(12 + 16 + ciphertext.length, 0);
  iv.copy(frame, 4);
  tag.copy(frame, 16);
  ciphertext.copy(frame, 32);
  return frame;
}

export function decryptFrame(key: Buffer, frame: Buffer): { type: number; payload: Buffer } | null {
  if (frame.length < HEADER_BYTES) return null;
  const iv = frame.subarray(0, 12);
  const tag = frame.subarray(12, 28);
  const ciphertext = frame.subarray(28);
  const type = ciphertext.length > 0 ? 0 : 0;
  // The frame type is authenticated as AAD. Both values are tried so the type does not need its
  // own byte on the wire; the authentication tag decides which one is genuine.
  for (const candidate of [0, 1, type]) {
    try {
      const decipher = createDecipheriv('aes-256-gcm', key, iv);
      decipher.setAAD(Buffer.from([candidate]));
      decipher.setAuthTag(tag);
      const payload = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
      return { type: candidate, payload };
    } catch {
      // try the next candidate type
    }
  }
  return null;
}

/** Encodes a data frame payload: [uint32 streamId][bytes]. */
export function encodeDataPayload(streamId: number, data: Buffer): Buffer {
  const out = Buffer.allocUnsafe(4 + data.length);
  out.writeUInt32BE(streamId, 0);
  data.copy(out, 4);
  return out;
}

export function decodeDataPayload(payload: Buffer): { streamId: number; data: Buffer } | null {
  if (payload.length < 4) return null;
  return { streamId: payload.readUInt32BE(0), data: payload.subarray(4) };
}

/** Highest-level message types exchanged as JSON control frames. */
export type TunnelControlMessage =
  | { t: 'registered'; tunnelId: string; publicHost: string; publicPort: number; expiresAt: string }
  | { t: 'open'; sid: number }
  | { t: 'open-ok'; sid: number }
  | { t: 'open-fail'; sid: number; error?: string }
  | { t: 'close'; sid: number }
  | { t: 'pause'; sid: number }
  | { t: 'resume'; sid: number }
  | { t: 'ping'; ts: number }
  | { t: 'pong'; ts: number }
  | { t: 'error'; code: string; message: string };

/** Plain handshake line sent by the relay when it refuses a connection. */
export interface TunnelRejectMessage {
  error: string;
  message: string;
}

export const TUNNEL_ID_PATTERN = /^[a-z0-9][a-z0-9_-]{3,63}$/;

export function isValidTunnelId(id: string): boolean {
  return typeof id === 'string' && TUNNEL_ID_PATTERN.test(id) && !id.includes('--');
}

export function isValidTunnelToken(token: string): boolean {
  return typeof token === 'string' && /^[A-Za-z0-9_-]{32,128}$/.test(token);
}
