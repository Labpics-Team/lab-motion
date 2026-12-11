// Forced GC изолирован от timing. Отрицательная delta не превращается в ноль.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { runTransformLifecycleSample } from './bench-transform-support.mjs';
const repetitions = 8;
const scenes = [
  { id: 'scalar-live-100', lifecycle: 'live', count: 100, channels: 1 },
  { id: 'transform-fresh-1000', lifecycle: 'fresh', count: 1000, channels: 7 },
  { id: 'value-create-animate-dispose', workload: 'value', callsPerRepetition: 2000, warmupBatches: 2 },
];

if (typeof globalThis.gc !== 'function' || process.argv.length > 3) throw new Error('Использование: node --expose-gc scripts/bench-retention.mjs [package directory]');
const directory = path.resolve(process.argv[2] ?? fileURLToPath(new URL('../', import.meta.url)));
const metadata = JSON.parse(readFileSync(path.join(directory, 'package.json'), 'utf8'));
const { animate } = await import(pathToFileURL(path.join(directory, metadata.exports['./animate'].import.default)).href);
const { value } = await import(pathToFileURL(path.join(directory, metadata.exports['.'].import.default)).href);
const rows = [];
let failure = null;
try {
  for (const scene of scenes) {
    const run = async () => {
      if (scene.workload !== 'value') return runTransformLifecycleSample({ animate, ...scene });
      for (let operation = 0; operation < scene.callsPerRepetition; operation++) {
        const current = value(0);
        let observed = 0;
        const unsubscribe = current.subscribe(next => { observed = next; });
        try {
          await current.animate(100, { duration: 0 }).finished;
          if (current.get() !== 100 || observed !== 100) throw new Error('retention: value не завершил движение и уведомление');
        } finally {
          unsubscribe();
          current.dispose();
        }
      }
    };
    for (let warmup = 0; warmup < (scene.warmupBatches ?? 1); warmup++) await run();
    // Микрозадача Promise не освобождает временно удерживаемые цели WeakRef в текущем обороте очереди.
    // Новый оборот очереди отделяет это удержание от оставшейся памяти.
    await new Promise((resolve) => setImmediate(resolve));
    globalThis.gc(); globalThis.gc();
    const before = process.memoryUsage();
    for (let repeat = 0; repeat < repetitions; repeat++) await run();
    await new Promise((resolve) => setImmediate(resolve));
    globalThis.gc(); globalThis.gc();
    const after = process.memoryUsage();
    rows.push({ scene: scene.id, before, after, retainedHeapDeltaBytes: after.heapUsed - before.heapUsed });
  }
} catch (error) {
  failure = { name: error.name, message: error.message, ...(error.raw ? { raw: error.raw } : {}) };
  process.exitCode = 1;
}
process.stdout.write(`${JSON.stringify({ package: metadata.name, version: metadata.version, repetitions, failure,
  scope: 'пакет + oracle; observational retained heap после host turn и двух GC; не тайминг и не точная атрибуция утечки', rows })}\n`);
