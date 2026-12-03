import { afterEach, expect, it, vi } from 'vitest';
import { frame } from '../src/frame/index.js';
import { value } from '../src/motion/value.js';
import type { Playback } from '../src/motion/types.js';

afterEach(() => { frame.cancelAll(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

it('вложенный запуск из начального уведомления сохраняет нового владельца', async () => {
  const v = value(0); let nested: Playback | undefined;
  v.subscribe(n => { if (n === 1) nested = v.animate([2, 20], { duration: 1000, ease: 'linear' }); });
  const first = v.animate([1, 100], { duration: 1000, ease: 'linear' });
  try {
    expect(first.state).toBe('stopped'); expect(nested?.state).toBe('running'); expect(v.get()).toBe(2);
    first.finish(); nested!.seek(500); expect(v.get()).toBe(11);
    v.dispose(); expect(await nested!.finished).toEqual({ status: 'stopped' }); expect(await first.finished).toEqual({ status: 'stopped' });
  } finally { v.dispose(); first.stop(); nested?.stop(); }
});

it('ошибка прежнего уведомления не останавливает вложенного преемника', async () => {
  const v = value(0), error = new Error('old listener'); let nested: Playback | undefined;
  const off = v.subscribe(n => {
    if (n === 1) { nested = v.animate([2, 20], { duration: 1000, ease: 'linear' }); throw error; }
  });
  try {
    expect(() => v.animate([1, 100], { duration: 1000, ease: 'linear' })).toThrow(error);
    expect(nested?.state).toBe('running'); off(); nested!.seek(500); expect(v.get()).toBe(11);
    nested!.finish(); expect(await nested!.finished).toEqual({ status: 'finished' }); expect(v.get()).toBe(20);
  } finally { v.dispose(); nested?.stop(); }
});

it('вложенный set принимает значение синхронно и доставляет снимки FIFO', () => {
  const v = value(0), seen: number[] = []; let immediate = -1;
  v.subscribe(n => { if (n === 1) { v.set(2); immediate = v.get(); } }); v.subscribe(n => seen.push(n));
  try { v.set(1); expect(immediate).toBe(2); expect(v.get()).toBe(2); expect(seen).toEqual([1, 2]); }
  finally { v.dispose(); }
});

it('dispose из начального уведомления отзывает ещё не возвращённый Playback', async () => {
  const v = value(0); v.subscribe(n => { if (n === 1) v.dispose(); });
  const run = v.animate([1, 100], { duration: 1000, ease: 'linear' });
  try { expect(run.state).toBe('stopped'); expect(await run.finished).toEqual({ status: 'stopped' }); }
  finally { v.dispose(); run.stop(); }
});

for (const terminal of [false, true]) it(`ошибка подписчика отклоняет его Playback и сохраняет соседний, terminal=${terminal}`, async () => {
  let now = 0, id = 0; const queue = new Map<number, FrameRequestCallback>();
  vi.stubGlobal('performance', { now: () => now });
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => { queue.set(++id, cb); return id; });
  vi.stubGlobal('cancelAnimationFrame', (id: number) => { queue.delete(id); });
  const v = value(0), healthy = value(0), error = new Error('subscriber failed'), listener = vi.fn();
  v.subscribe(n => { if (n >= (terminal ? 1 : .5)) throw error; }); v.subscribe(listener);
  const run = v.animate(1, { duration: 1000, ease: 'linear' }), other = healthy.animate(2, { duration: 1000, ease: 'linear' });
  try {
    now = terminal ? 1000 : 500; const jobs = [...queue.values()]; queue.clear(); jobs.forEach(cb => cb(now));
    expect(listener).toHaveBeenCalled(); expect(run.state).toBe('failed'); await expect(run.finished).rejects.toBe(error);
    expect(healthy.get()).toBe(terminal ? 2 : 1); other.finish(); expect(await other.finished).toEqual({ status: 'finished' });
  } finally { v.dispose(); healthy.dispose(); run.stop(); other.stop(); }
});
