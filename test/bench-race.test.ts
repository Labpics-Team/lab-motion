import { describe, expect, it } from 'vitest';
import { measure, taskTime } from '../bench/race.mjs';

function trace() {
  const outbound = [100, 150, 200];
  return {
    initial: [0, 0, 0], goal: outbound, final: outbound, outbound,
    samples: Array.from({ length: 26 }, (_, i) => ({
      x: outbound.map(x => x * Math.min(1, (i + 1) / 25)), ms: (i + 1) * 16,
    })), requests: 1, last: 0, duration: 400,
  };
}

describe('Гонка браузерных движков', () => {
  it('считает только занятое время внутри окна и только на потоке меток', () => {
    const task = (ts: number, dur: number, tid = 1) => ({ cat: 'toplevel', ph: 'X', pid: 1, tid, ts, dur });
    const events = [
      { ...task(1000, 0), cat: 'blink.user_timing', name: 'race:start' },
      task(0, 2000), task(1500, 300), task(1800, 500), task(0, 9000, 2), task(4000, 5000),
      { ...task(6000, 0), cat: 'blink.user_timing', name: 'race:end' },
    ];
    expect(taskTime(events)).toEqual({ total: 3.3, longest: 2, elapsed: 5 });
    expect(() => taskTime(events.slice(1))).toThrow();
  });

  it('сравнивает долю пути, а не разные цели в пикселях', () => {
    expect(measure('start', trace())).toMatchObject({ firstMs: 16, finishMs: 400, useful: 25, frames: 25, errors: [] });
  });

  it('не маскирует ни одну замершую карточку успехом остальных и финишем', () => {
    for (let card = 0; card < 3; card++) for (let i = 0; i < 25; i++) {
      const run = trace();
      run.samples[i].x[card] = i ? run.samples[i - 1].x[card] : 0;
      const result = measure('start', run);
      expect(result.lost).toMatchObject([{ frame: i + 1, card: card + 1 }]);
      expect(result.errors).toContain('out of sync');
    }
  });

  it('ловит разъезд даже без остановки, скачок к цели и уход с неё', () => {
    const run = trace();
    run.samples[1].x[2] += 4;
    expect(measure('start', run).errors).toContain('out of sync');
    run.samples[0].x = run.goal;
    expect(measure('start', run).errors).toEqual(expect.arrayContaining(['early finish', 'left target']));
    expect(measure('start', { ...run, final: [100, 150, 199] }).errors).toContain('missed target');
  });

  it('при перехвате проверяет именно следующий кадр, а не первый удачный', () => {
    const run = trace();
    const initial = run.outbound.map(x => x / 2);
    const samples = run.samples.map(({ ms, x }) => ({ ms, x: x.map((v, i) => initial[i] - v / 2) }));
    const reverse = { ...run, samples, initial, goal: run.initial, final: run.initial };
    expect(measure('reverse', reverse).errors).toEqual([]);
    samples[0].x = initial;
    expect(measure('reverse', reverse)).toMatchObject({ firstMs: 32, errors: ['lost first frame'] });
    expect(measure('reverse', { ...reverse, initial: run.goal }).errors).toContain('not in flight');
  });

  it('хвост не спасает застывший поток и не входит в счёт полезных запросов', () => {
    const run = trace();
    const stream = (xs: number[]) => measure('stream', {
      ...run, requests: 4, last: 48, goal: run.goal.map(v => -v), final: run.goal.map(v => -v),
      samples: [...xs, ...run.samples.map(s => -s.x[0])].map((x, i) => ({ ms: (i + 1) * 16, x: [x, 1.5 * x, 2 * x] })),
    });
    expect(stream([1, 2, 1])).toMatchObject({ useful: 4, frames: 4, errors: [] });
    expect(stream([0.02, 0.04, 0.02])).toMatchObject({ useful: 1 });
    expect(stream([0, 0, 0, 0]).errors).toContain('stalled stream');
    expect(stream([1, 2, 3, 4]).errors).toContain('stalled stream');
  });
});
