// Zips that are the same for the same files: fixed time and mode, given order.

import { readFile } from 'node:fs/promises';

import yauzl from 'yauzl';
import yazl from 'yazl';

/** Every entry gets this time, so that the same files always give the same zip. */
const ENTRY_TIME = new Date('2020-01-01T00:00:00Z');

/**
 * Zips `files` (`Map<path, Buffer | absolute path>`, in iteration order)
 * into a Buffer.
 */
export async function zipFiles(files) {
  const zip = new yazl.ZipFile();
  for (const [path, content] of files) {
    const bytes = Buffer.isBuffer(content) ? content : await readFile(content);
    zip.addBuffer(bytes, path, { mtime: ENTRY_TIME, mode: 0o100644 });
  }
  zip.end();
  const chunks = [];
  for await (const chunk of zip.outputStream) chunks.push(chunk);
  return Buffer.concat(chunks);
}

/** Reads a zip into `Map<path, Buffer>` (files only). */
export function unzip(buffer) {
  return new Promise((resolve, reject) => {
    yauzl.fromBuffer(buffer, { lazyEntries: true }, (error, zip) => {
      if (error) return reject(error);
      const files = new Map();
      zip.on('error', reject);
      zip.on('end', () => resolve(files));
      zip.on('entry', (entry) => {
        if (entry.fileName.endsWith('/')) return zip.readEntry();
        zip.openReadStream(entry, (streamError, stream) => {
          if (streamError) return reject(streamError);
          const chunks = [];
          stream.on('data', (chunk) => chunks.push(chunk));
          stream.on('error', reject);
          stream.on('end', () => {
            files.set(entry.fileName, Buffer.concat(chunks));
            zip.readEntry();
          });
        });
      });
      zip.readEntry();
    });
  });
}
