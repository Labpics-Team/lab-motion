import { afterEach, expect, it, vi } from 'vitest';
import { harness } from './fixtures/motion-runtime.js';
import { frame } from '../src/frame/index.js';
import type { Playback } from '../src/motion/types.js';

const linear = { duration: 100, ease: 'linear' } as const;
afterEach(() => { frame.cancelAll(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

it('последовательные CSS-шаги получают разрешённый конец предшественника', async () => {
  for (const goal of ['100%', 'var(--goal)', '+=50%']) {
    const h = harness(); h.values.set('width', '240px'); h.values.set('--goal', '100%');
    let run: Playback | undefined;
    try {
      run = h.runtime.sequence([[h.element, { width: ['0%', '50%'] }, linear], [h.element, { width: goal }, linear]]);
      expect(run.duration).toBe(200); run.seek(150); expect(h.values.get('width')).toBe('75%');
      run.seek(50); expect(h.values.get('width')).toBe('25%');
      run.finish(); expect(await run.finished).toEqual({ status: 'finished' }); expect(h.values.get('width')).toBe('100%');
    } finally { run?.stop(); }
  }
});

it('sequence сохраняет ранний канал для обратной перемотки и не наследует обычный timeline', async () => {
  const h = harness(); const first = h.runtime.animate(h.element, { x: 100 }, linear);
  let run: Playback | undefined;
  try {
    run = h.runtime.sequence([[h.element, { x: 100 }, linear], [h.element, { y: 100 }, { ...linear, at: 200 }]]);
    expect(await first.finished).toEqual({ status: 'stopped' }); expect(run.duration).toBe(300);
    run.seek(150); expect(h.x()).toBe(100); run.seek(50); expect(h.x()).toBe(50);
    run.finish(); expect(await run.finished).toEqual({ status: 'finished' });
  } finally { first.stop(); run?.stop(); }
});

it('пустой шаг не расходует общую задержку', () => {
  const h = harness();
  const run = h.runtime.sequence([[[], { x: 100 }, linear], [h.element, { x: [0, 100] }, linear]], { delay: 100 });
  try { expect(run.duration).toBe(200); run.seek(50); expect(h.x()).toBe(0); run.seek(150); expect(h.x()).toBe(50); }
  finally { run.stop(); }
});

for (const native of [false, true]) it(`повторная цель сохраняет паузу и умеет продолжиться, native=${native}`, async () => {
  const h = harness(native), first = h.runtime.animate(h.element, { x: 100 }, linear);
  first.seek(25); first.pause(); const second = h.runtime.animate(h.element, { x: 100 }, linear);
  try {
    expect(await first.finished).toEqual({ status: 'stopped' }); expect(second.state).toBe('paused');
    h.step(20); expect(h.x()).toBe(25); second.play(); expect(second.state).toBe('running');
    second.seek(75); expect(h.pose('x')).toBe(75); second.finish(); expect(await second.finished).toEqual({ status: 'finished' });
  } finally { first.stop(); second.stop(); }
});

for (const sequence of [false, true]) it(`соседний массив сохраняет пружину скалярной цели, sequence=${sequence}`, () => {
  const a = harness(), b = harness();
  const one = a.runtime.animate(a.element, { x: 100 });
  const mixed = sequence ? b.runtime.sequence([[b.element, { x: 100, opacity: [0, 1] }]]) : b.runtime.animate(b.element, { x: 100, opacity: [0, 1] });
  try { for (const t of [30, 100, 150]) { one.seek(t); mixed.seek(t); expect(b.x()).toBeCloseTo(a.x(), 9); } }
  finally { one.stop(); mixed.stop(); }
});

for (const corner of ['top-left', 'top-right', 'bottom-left', 'bottom-right', 'start-start', 'start-end', 'end-start', 'end-end']) {
  for (const authored of [false, true]) it(`радиус ${corner} получает px, authored=${authored}`, () => {
    const h = harness(), key = `border-${corner}-radius`; h.values.set(key, '0px');
    let run: Playback | undefined;
    try { run = h.runtime.animate(h.element, { [key]: authored ? [0, 12] : 12 }, linear); run.seek(50); expect(h.values.get(key)).toBe('6px'); run.finish(); expect(h.values.get(key)).toBe('12px'); }
    finally { run?.stop(); }
  });
}

it('смешанные свойства читают опции один раз и применяют times только к авторским кадрам', () => {
  const h = harness(); let reads = 0;
  const run = h.runtime.animate(h.element, { x: 100, opacity: [0, 1, 0] }, {
    get duration() { reads++; return 300; }, ease: 'linear', times: [0, .2, 1],
  });
  try {
    expect(reads).toBe(1); run.seek(60); expect(h.x()).toBe(20); expect(h.values.get('opacity')).toBe('1');
    run.seek(180); expect(h.x()).toBe(60); expect(Number(h.values.get('opacity'))).toBeCloseTo(.5, 10);
  } finally { run.stop(); }
});
