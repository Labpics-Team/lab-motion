import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
import { measureEsmTransfer } from '../scripts/size-gate.mjs';

it('React including the shared frame stays within 4550 gzip bytes', () => {
  const root = fileURLToPath(new URL('../', import.meta.url));
  expect(measureEsmTransfer('dist/react/index.js', root).gzBytes).toBeLessThanOrEqual(4550);
});
