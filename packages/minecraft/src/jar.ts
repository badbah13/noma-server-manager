import yauzl from 'yauzl';
import { NomaError } from '@noma/shared';

export interface ZipEntryContent {
  name: string;
  data: Buffer;
}

/**
 * Reads selected entries of a zip/jar. Only the central directory and matched entries are read,
 * so scanning a 50 MB server jar for its version.json is cheap.
 */
export function readZipEntries(
  file: string,
  matcher: (name: string) => boolean,
  opts: { maxEntries?: number; maxEntryBytes?: number; maxTotalBytes?: number } = {},
): Promise<ZipEntryContent[]> {
  const { maxEntries = 40, maxEntryBytes = 8 * 1024 * 1024, maxTotalBytes = 32 * 1024 * 1024 } = opts;
  return new Promise((resolve, reject) => {
    yauzl.open(file, { lazyEntries: true, autoClose: true }, (err, zip) => {
      if (err || !zip) {
        reject(new NomaError('ARCHIVE_INVALID', 'The archive could not be read.', { details: err?.message ?? null }));
        return;
      }
      const out: ZipEntryContent[] = [];
      let total = 0;
      let finished = false;
      const fail = (e: Error) => {
        if (finished) return;
        finished = true;
        try {
          zip.close();
        } catch {
          // ignore close errors
        }
        reject(e);
      };
      zip.on('error', (e) => fail(e instanceof NomaError ? e : new NomaError('ARCHIVE_INVALID', 'The archive is damaged.', { details: e.message })));
      zip.on('end', () => {
        if (finished) return;
        finished = true;
        resolve(out);
      });
      zip.on('entry', (entry: yauzl.Entry) => {
        if (finished) return;
        if (entry.fileName.endsWith('/') || out.length >= maxEntries || !matcher(entry.fileName)) {
          zip.readEntry();
          return;
        }
        if (entry.uncompressedSize > maxEntryBytes || total + entry.uncompressedSize > maxTotalBytes) {
          zip.readEntry();
          return;
        }
        zip.openReadStream(entry, (streamErr, stream) => {
          if (streamErr || !stream) {
            fail(new NomaError('ARCHIVE_INVALID', 'An archive entry could not be read.'));
            return;
          }
          const bufs: Buffer[] = [];
          let size = 0;
          stream.on('data', (chunk: Buffer) => {
            size += chunk.length;
            if (size > maxEntryBytes) {
              stream.destroy();
              fail(new NomaError('ARCHIVE_INVALID', 'An archive entry is too large.'));
              return;
            }
            bufs.push(chunk);
          });
          stream.on('error', (e) => fail(new NomaError('ARCHIVE_INVALID', 'The archive is damaged.', { details: e.message })));
          stream.on('end', () => {
            if (finished) return;
            total += size;
            out.push({ name: entry.fileName, data: Buffer.concat(bufs) });
            zip.readEntry();
          });
        });
      });
      zip.readEntry();
    });
  });
}

export async function readZipEntry(file: string, name: string): Promise<Buffer | null> {
  try {
    const entries = await readZipEntries(file, (n) => n === name, { maxEntries: 1 });
    return entries[0]?.data ?? null;
  } catch {
    return null;
  }
}
