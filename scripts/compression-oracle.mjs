/** Одинаковый gzip на всех версиях Node. Для Brotli используем системный кодек. */
import { brotliCompressSync, constants as zlibConstants } from 'node:zlib';
import { gzip } from 'pako';

export const CANONICAL_GZIP_OPTIONS = Object.freeze({
  level: 9,
  windowBits: 15,
  memLevel: 8,
  strategy: 0,
  legacyHash: false,
});

export const canonicalGzip = (bytes) => gzip(bytes, CANONICAL_GZIP_OPTIONS);

export const observationalBrotli = (bytes) =>
  brotliCompressSync(bytes, {
    params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 11 },
  });
