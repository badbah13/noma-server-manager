import { describe, expect, it } from 'vitest';
import { parseBorePublicAddress } from '../src/connectivity/tunnel/bore';

describe('Bore.pub client helper', () => {
  it('parses the public address from bore output', () => {
    expect(parseBorePublicAddress('listening at bore.pub:43210')).toEqual({
      host: 'bore.pub',
      port: 43210,
      display: 'bore.pub:43210',
    });
  });

  it('returns null when no address is present', () => {
    expect(parseBorePublicAddress('starting...')).toBeNull();
    expect(parseBorePublicAddress('')).toBeNull();
  });

  it('rejects invalid ports', () => {
    expect(parseBorePublicAddress('listening at bore.pub:70000')).toBeNull();
  });
});
