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

it('явные CSS-шаги сохраняют единицы своей позы при удержании, перемотке и перехвате', async () => {
  const h = harness();
  const run = h.runtime.sequence([
    [h.element, { width: [0, 120] }, linear],
    [h.element, { width: ['30%', '75%'] }, { ...linear, at: 160 }],
  ]);
  run.pause();
  let next: Playback | undefined;
  try {
    for (const [time, width] of [[50, '60px'], [145, '120px'], [185, '41.25%'], [160, '30%'], [50, '60px']] as const) {
      run.seek(time); expect(h.values.get('width')).toBe(width);
    }
    next = h.runtime.animate(h.element, { width: 160 }, linear);
    expect(h.values.get('width')).toBe('60px');
    next.seek(50); expect(h.values.get('width')).toBe('110px');
    expect(await run.finished).toEqual({ status: 'stopped' });
    next.finish(); expect(h.values.get('width')).toBe('160px');
  } finally { run.stop(); next?.stop(); }
});

it('несовместимые типы CSS в одной дорожке не отменяют текущее движение', () => {
  const h = harness(); const active = h.runtime.animate(h.element, { '--value': [0, 100] }, linear);
  try {
    active.seek(40);
    expect(() => h.runtime.sequence([
      [h.element, { '--value': ['#f00', '#00f'] }, linear],
      [h.element, { '--value': [20, 40] }, linear],
    ])).toThrow('Разные единицы from/to');
    active.seek(60); expect(h.values.get('--value')).toBe('60');
  } finally { active.stop(); }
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

it('поток целей продолжает движение, даже если WAAPI не успевает стартовать', async () => {
  const h = harness(true);
  const update = (i: number) => h.runtime.animate(h.element, { x: 100, y: 10 * i, opacity: 1 - i / 10 }, linear);
  const first = update(1);
  let last = first;
  try {
    expect(h.effects).toHaveLength(2);
    // Время нативных эффектов остаётся в нуле до замены на следующем кадре.
    h.step(10);
    last = update(2);
    for (let i = 3; i <= 5; i++) {
      const x = h.pose('x'), y = h.pose('y'), opacity = h.pose('opacity');
      h.step(10 * (i - 1));
      last = update(i);
      expect(h.pose('x')).toBeGreaterThan(x);
      expect(h.pose('y')).toBeGreaterThan(y);
      expect(h.pose('opacity')).toBeLessThan(opacity);
    }
    expect(await first.finished).toEqual({ status: 'stopped' });
    h.step(140);
    expect(await last.finished).toEqual({ status: 'finished' });
    expect([h.pose('x'), h.pose('y'), h.pose('opacity')]).toEqual([100, 50, .5]);
    expect(h.updates.size).toBe(0);

    last = h.runtime.animate(h.element, { x: 0 }, linear);
    expect(h.effects.at(-1)?.cancelled).toBe(false);
  } finally { last.stop(); }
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
