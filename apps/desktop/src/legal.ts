import fs from 'node:fs';
import path from 'node:path';
import {
  LEGAL_VERSION,
  buildLegalGateState,
  normalizeLegalAcceptance,
  type LegalAcceptanceRecord,
  type LegalGateState,
} from '@noma/shared';

export const LEGAL_ACCEPTANCE_FILE = 'legal-acceptance.json';

/** Reads the local acceptance record from the data folder. Never creates or changes data. */
export function readLegalAcceptance(dataDir: string): LegalAcceptanceRecord | null {
  try {
    const raw = fs.readFileSync(path.join(dataDir, LEGAL_ACCEPTANCE_FILE), 'utf8');
    return normalizeLegalAcceptance(JSON.parse(raw));
  } catch {
    return null;
  }
}

/** Complete state for the accept gate and the Legal section in Settings. */
export function getLegalGateState(dataDir: string, currentVersion: string = LEGAL_VERSION): LegalGateState {
  return buildLegalGateState(readLegalAcceptance(dataDir), currentVersion);
}

/**
 * Saves that the user accepted the current document version. It only writes legal-acceptance.json
 * in the Noma data folder. Existing data, servers, worlds and settings are not touched.
 */
export function acceptLegalDocuments(
  dataDir: string,
  currentVersion: string = LEGAL_VERSION,
  acceptedAt: string = new Date().toISOString(),
): LegalAcceptanceRecord {
  if (typeof dataDir !== 'string' || !path.isAbsolute(dataDir)) {
    throw new Error('The Noma data folder must be an absolute path.');
  }
  const record: LegalAcceptanceRecord = { version: currentVersion, acceptedAt };
  fs.mkdirSync(dataDir, { recursive: true });
  const file = path.join(dataDir, LEGAL_ACCEPTANCE_FILE);
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(record, null, 2), 'utf8');
  try {
    fs.renameSync(tmp, file);
  } catch (e) {
    try {
      fs.rmSync(tmp, { force: true });
    } catch {
      // ignore
    }
    throw e;
  }
  return record;
}
