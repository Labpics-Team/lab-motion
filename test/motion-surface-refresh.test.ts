import { expect, it } from 'vitest';
import { harness } from './fixtures/motion-runtime.js';
import type { Playback } from '../src/motion/types.js';

const options = { duration: 1000, ease: 'linear' } as const;

it('новая transform Surface не повторяет чтение конструктора и сохраняет результат', () => {
  const h = harness(); const styles = h.host.styles; let reads = 0;
  h.host.styles = element => { reads++; return styles(element); };
  const run = h.runtime.animate(h.element, { x: 100 }, options);
  try { run.seek(500); expect(h.x()).toBe(50); expect(reads).toBe(2); }
  finally { run.stop(); }
});

it('оси стартуют из одной позы, публикация сохраняет более свежий неназначенный поворот', () => {
  const h = harness();
  let captured = false;
  h.host.styles = () => {
    const matrix = captured ? 'translate(36px,60px) rotate(28deg)' : 'translate(20px,40px) rotate(12deg)';
    captured = true;
    return { getPropertyValue: () => matrix } as unknown as CSSStyleDeclaration;
  };
  const run = h.runtime.animate(h.element, { x: 100, y: 100 }, options);
  try {
    expect([h.x(), h.y()]).toEqual([20, 40]);
    run.seek(500);
    expect([h.x(), h.y()]).toEqual([60, 70]);
    const angle = /rotate\(([^)]+)\)/.exec(h.values.get('transform') ?? '')?.[1];
    expect(Number.parseFloat(angle ?? '')).toBe(28);
  } finally { run.stop(); }
});

for (const native of [false, true]) it(`внешний transform обновляет пустую Surface, native=${native}`, () => {
  const h = harness(native); h.runtime.animate(h.element, { x: 100 }, options).finish();
  h.values.set('transform', 'translateX(20px)');
  const run = h.runtime.animate(h.element, { x: 100 }, options);
  try { run.seek(500); expect(h.pose('x')).toBe(60); }
  finally { run.stop(); }
});

for (const callback of ['styles', 'now'] as const) it(`повторный вход host.${callback} сохраняет выбранную группу и живой y`, () => {
  const h = harness(); const styles = h.host.styles; const now = h.host.now;
  let entered = false; let nested: Playback | undefined;
  const enter = () => {
    if (entered) return;
    entered = true;
    nested = h.runtime.animate(h.element, { y: 100 }, options); nested.seek(250);
  };
  h.host.styles = element => { if (callback === 'styles') enter(); return styles(element); };
  h.host.now = () => { if (callback === 'now') enter(); return now(); };
  const run = h.runtime.animate(h.element, { x: 100 }, options);
  try {
    run.seek(500); expect(h.x()).toBe(50); expect(h.y()).toBe(25); expect(nested?.state).toBe('running');
    nested?.seek(500); expect(h.y()).toBe(50);
  } finally { run.stop(); nested?.stop(); }
});

it('неподдержанный transform явно отказывает без подписок и разрешает восстановление', async () => {
  const h = harness(); h.values.set('transform', 'unsupported(1)');
  expect(() => h.runtime.animate(h.element, { x: 100 }, options)).toThrow('transform не поддержан');
  expect(h.updates.size + h.renders.size).toBe(0);
  h.values.set('transform', 'translateX(20px)');
  const run = h.runtime.animate(h.element, { x: 100 }, options);
  try { run.seek(500); expect(h.x()).toBe(60); run.finish(); expect(await run.finished).toEqual({ status: 'finished' }); }
  finally { run.stop(); }
  expect(h.updates.size + h.renders.size).toBe(0);
});

for (const native of [false, true]) it('a completed scalar surface reads the current CSS on reuse, native=' + native, () => {
  const h = harness(native);
  h.runtime.animate(h.element, { opacity: [.1, .9] }, options).finish();
  h.values.set('opacity', '.3');
  const next = h.runtime.animate(h.element, { opacity: .7 }, options);
  try {
    next.seek(500);
    expect(h.pose('opacity')).toBeCloseTo(.5);
  } finally { next.stop(); }
});

it('paused scrubbing uses the sampled pose until release, then respects external CSS', () => {
  const h = harness();
  const run = h.runtime.animate(h.element, { x: 100 }, options);
  run.pause();
  const style = h.element.style;
  const read = style.getPropertyValue.bind(style);
  let reads = 0;
  style.getPropertyValue = key => { reads++; return read(key); };
  for (const ms of [260, 850, 1, 320]) {
    run.seek(ms);
    expect(h.x()).toBeCloseTo(ms / 10);
  }
  expect(reads).toBe(0);
  run.stop();
  expect(h.x()).toBe(32);
  h.values.set('transform', 'translateX(60px)');
  const next = h.runtime.animate(h.element, { x: 100 }, options);
  try { next.seek(500); expect(h.x()).toBe(80); }
  finally { next.stop(); }
});
