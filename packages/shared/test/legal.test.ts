import { describe, expect, it } from 'vitest';
import {
  LEGAL_DOCUMENTS,
  LEGAL_VERSION,
  buildLegalGateState,
  needsLegalAcceptance,
  normalizeLegalAcceptance,
} from '../src/legal';

const accepted = (version = LEGAL_VERSION) => ({ version, acceptedAt: '2026-12-28T10:00:00.000Z' });

describe('legal acceptance gate', () => {
  it('blocks use when there is no acceptance record', () => {
    expect(needsLegalAcceptance(null)).toBe(true);
    expect(needsLegalAcceptance(undefined)).toBe(true);
    const state = buildLegalGateState(null);
    expect(state.needsAcceptance).toBe(true);
    expect(state.acceptedVersion).toBeNull();
    expect(state.acceptedAt).toBeNull();
    expect(state.currentVersion).toBe(LEGAL_VERSION);
  });

  it('passes when the current document version is accepted and gives the version and date', () => {
    expect(needsLegalAcceptance(accepted())).toBe(false);
    const state = buildLegalGateState(accepted());
    expect(state.needsAcceptance).toBe(false);
    expect(state.acceptedVersion).toBe(LEGAL_VERSION);
    expect(state.acceptedAt).toBe('2026-12-28T10:00:00.000Z');
  });

  it('asks again when the document version changes', () => {
    expect(needsLegalAcceptance(accepted('0.9'), '1.0')).toBe(true);
    expect(needsLegalAcceptance(accepted('1.0'), '2.0')).toBe(true);
    const state = buildLegalGateState(accepted('0.9'), '1.0');
    expect(state.needsAcceptance).toBe(true);
    expect(state.acceptedVersion).toBe('0.9');
    expect(state.acceptedAt).toBe('2026-12-28T10:00:00.000Z');
  });

  it('ignores missing, broken or undated records', () => {
    expect(normalizeLegalAcceptance(null)).toBeNull();
    expect(normalizeLegalAcceptance('yes')).toBeNull();
    expect(normalizeLegalAcceptance({ acceptedAt: '2026-12-28T10:00:00.000Z' })).toBeNull();
    expect(normalizeLegalAcceptance({ version: '', acceptedAt: '2026-12-28T10:00:00.000Z' })).toBeNull();
    expect(normalizeLegalAcceptance({ version: '1.0' })).toBeNull();
    expect(normalizeLegalAcceptance({ version: '1.0', acceptedAt: 'not-a-date' })).toBeNull();
    expect(needsLegalAcceptance({ version: '1.0', acceptedAt: 'not-a-date' })).toBe(true);
    expect(normalizeLegalAcceptance({ version: ' 1.0 ', acceptedAt: '2026-12-28T10:00:00.000Z' })).toEqual(accepted());
  });
});

describe('legal documents', () => {
  it('includes both Terms of Use and Privacy Policy with the current version', () => {
    expect(LEGAL_DOCUMENTS.map((d) => d.id)).toEqual(['terms', 'privacy']);
    expect(LEGAL_DOCUMENTS.map((d) => d.title)).toEqual(['Terms of Use', 'Privacy Policy']);
    for (const doc of LEGAL_DOCUMENTS) {
      expect(doc.version).toBe(LEGAL_VERSION);
      expect(doc.sections.length).toBeGreaterThan(3);
      expect(doc.updated.length).toBeGreaterThan(5);
    }
  });

  it('states the real privacy direction and names GitHub update and Fix app requests', () => {
    const privacy = LEGAL_DOCUMENTS.find((d) => d.id === 'privacy')!;
    const text = privacy.sections.flatMap((s) => [s.heading, ...s.paragraphs]).join('\n');
    expect(text).toContain('no accounts');
    expect(text).toContain('no ads');
    expect(text).toContain('no telemetry');
    expect(text).toContain('no Noma cloud');
    expect(text).toContain('Backups are stored locally');
    expect(text).toContain('Update check and Fix app (GitHub)');
    expect(text).toContain('api.github.com');
    expect(text).toContain('Fix app');
    expect(text).toContain('Discord');
    expect(text).toContain('Modrinth');
    expect(text).toContain('Eclipse Adoptium');
    expect(text).toContain('local network');
  });

  it('states that Minecraft is not affiliated and that the user must own or be allowed to use accounts and servers', () => {
    const terms = LEGAL_DOCUMENTS.find((d) => d.id === 'terms')!;
    const text = terms.sections.flatMap((s) => [s.heading, ...s.paragraphs]).join('\n');
    expect(text).toContain('free, open source');
    expect(text).toContain('no accounts, no cloud service, no ads and no tracking');
    expect(text).toContain('Not affiliated with Minecraft');
    expect(text).toContain('not affiliated with, endorsed by or connected to Mojang Studios, Microsoft or Minecraft');
    expect(text).toContain('You must own or have permission to use every Minecraft account, server, world, mod, plugin and other file you add to Noma.');
    expect(text).toContain('Declining does not delete your data, servers or settings.');
  });
});
