import { EventEmitter } from 'node:events';
import type net from 'node:net';
import {
  MAX_FRAME_BYTES,
  decodeDataPayload,
  decryptFrame,
  encodeDataPayload,
  encryptFrame,
  type TunnelControlMessage,
} from './protocol';

/**
 * Encrypted frame channel over a TCP/TLS socket. One instance per connection.
 * Events: 'control' (TunnelControlMessage), 'data' (streamId, Buffer), 'close', 'error' (Error)
 */
export class SecureChannel extends EventEmitter {
  private buffer: Buffer = Buffer.alloc(0);
  private closed = false;
  private readonly key: Buffer;

  constructor(
    private readonly socket: net.Socket,
    key: Buffer,
  ) {
    super();
    this.key = key;
    socket.on('data', (chunk: Buffer) => this.onData(chunk));
    socket.on('error', (e) => this.fail(e));
    socket.on('close', () => this.markClosed());
    socket.on('drain', () => this.emit('drain'));
  }

  get isClosed(): boolean {
    return this.closed;
  }

  sendControl(message: TunnelControlMessage): void {
    if (this.closed) return;
    const payload = Buffer.from(JSON.stringify(message), 'utf8');
    if (payload.length > MAX_FRAME_BYTES - 8) {
      this.fail(new Error('Control message is too large.'));
      return;
    }
    this.socket.write(encryptFrame(this.key, 0, payload));
  }

  sendData(streamId: number, data: Buffer): void {
    if (this.closed) return;
    // Split large chunks so every encrypted frame stays under the size limit.
    let offset = 0;
    while (offset < data.length) {
      const piece = data.subarray(offset, offset + 60_000);
      this.socket.write(encryptFrame(this.key, 1, encodeDataPayload(streamId, piece)));
      offset += piece.length;
    }
  }

  /** True when the socket buffer is full and the caller should pause its source. */
  get congested(): boolean {
    return this.socket.writableLength > 512 * 1024;
  }

  destroy(): void {
    if (this.closed) return;
    this.socket.destroy();
  }

  private onData(chunk: Buffer): void {
    if (this.closed) return;
    this.buffer = this.buffer.length === 0 ? chunk : Buffer.concat([this.buffer, chunk]);
    for (;;) {
      if (this.buffer.length < 4) break;
      const length = this.buffer.readUInt32BE(0);
      if (length < 28 || length > MAX_FRAME_BYTES) {
        this.fail(new Error('Received an invalid tunnel frame.'));
        return;
      }
      if (this.buffer.length < 4 + length) break;
      const frame = this.buffer.subarray(4, 4 + length);
      this.buffer = this.buffer.subarray(4 + length);
      const decoded = decryptFrame(this.key, frame);
      if (!decoded) {
        this.fail(new Error('A tunnel frame could not be authenticated.'));
        return;
      }
      if (decoded.type === 0) {
        try {
          const message = JSON.parse(decoded.payload.toString('utf8')) as TunnelControlMessage;
          if (message && typeof message === 'object' && typeof (message as { t?: unknown }).t === 'string') {
            this.emit('control', message);
          } else {
            this.fail(new Error('Received an invalid control message.'));
            return;
          }
        } catch {
          this.fail(new Error('Received an invalid control message.'));
          return;
        }
      } else {
        const data = decodeDataPayload(decoded.payload);
        if (!data) {
          this.fail(new Error('Received an invalid data frame.'));
          return;
        }
        this.emit('data', data.streamId, data.data);
      }
      if (this.closed) return;
    }
  }

  private fail(error: Error): void {
    if (this.closed) return;
    this.emit('error', error);
    this.markClosed();
    this.socket.destroy();
  }

  private markClosed(): void {
    if (this.closed) return;
    this.closed = true;
    this.emit('close');
  }
}
