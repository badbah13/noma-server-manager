import { describe, expect, it } from 'vitest';
import { serverEditionForType, serverTransportForType, isBedrockType } from '../src/types';

describe('server edition and transport', () => {
  it('Java types use tcp', () => {
    for (const t of ['vanilla', 'paper', 'purpur', 'fabric', 'forge', 'neoforge'] as const) {
      expect(serverEditionForType(t)).toBe('java');
      expect(serverTransportForType(t)).toBe('tcp');
      expect(isBedrockType(t)).toBe(false);
    }
  });

  it('Bedrock uses udp', () => {
    expect(serverEditionForType('bedrock')).toBe('bedrock');
    expect(serverTransportForType('bedrock')).toBe('udp');
    expect(isBedrockType('bedrock')).toBe(true);
  });
});