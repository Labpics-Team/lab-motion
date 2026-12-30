import { expect, it, vi } from 'vitest';
import { animate, createAnimateScope, type AnimateProps } from '../src/animate/index.js';
import { sampleKeyframes } from '../src/keyframes/index.js';
import { fakeEl, lcg, makeClock, makeNow, makeTimer, readTranslateX } from './animate-facade-helpers.js';

const linear = (t: number) => t;
const square = (t: number) => t * t;

it.each([3, 4, 11])('N=%i: числовые и CSS-кадры совпадают с sampleKeyframes', async n => {
  const rand = lcg(205);
  for (let run = 0; run < 20; run++) {
    const middle = Array.from({ length: n - 2 }, () => Math.floor(rand() * 9) / 8);
    const times = [0, ...middle.sort((a, b) => a - b), 1];
    const values = times.map(() => Math.floor(rand() * 100));
    const ease = middle.concat(1).map((_, i) => i % 2 ? linear : square);
    const { el } = fakeEl();
    const props: AnimateProps = {
      x: values as [number, number, ...number[]],
      width: values.map(v => v + 'px') as [string, string, ...string[]],
    };
    const a = animate(el, props, { times, ease, duration: 1024, requestFrame: () => 1 });
    a.pause();
    for (const t of [0, ...middle.filter(t => t < 1), ...Array.from({ length: 8 }, rand), 1]) {
      a.seek(t * 1024);
      const expected = sampleKeyframes(values, times, ease, t);
      expect(parseFloat(el.style.getPropertyValue('width'))).toBeCloseTo(expected, 8);
      expect(readTranslateX(el.style.getPropertyValue('transform')) ?? 0).toBeCloseTo(expected, 8);
    }
    await a.finished;
  }
});

it('снимок не меняется после вызова, один lifecycle на каскад', async () => {
  const items = [fakeEl(), fakeEl()];
  const clock = makeClock(), complete = vi.fn();
  const values: [number, number, number] = [0, 20, 40];
  const times = [0, .25, 1], ease = [linear, square];
  const a = animate(items.map(f => f.el), { x: values }, {
    times, ease, stagger: 50, duration: 200, requestFrame: clock.requestFrame, onComplete: complete,
  });
  times.fill(0); values.fill(0); ease.fill(square);
  clock.step(0); clock.step(25);
  expect(readTranslateX(items[0]!.writes.at(-1)!.value)).toBe(10);
  expect(items[1]!.writes).toHaveLength(0);
  a.pause(); clock.drain(); a.play(); clock.drain();
  await a.finished;
  expect(complete).toHaveBeenCalledOnce();
  for (const f of items) expect(readTranslateX(f.writes.at(-1)!.value)).toBe(40);
});

it('один эффект на transform без rAF; пауза и перемотка сохраняют шкалу', async () => {
  const f = fakeEl({}, true), timer = makeTimer(), time = makeNow();
  const requestFrame = vi.fn(() => 1);
  const a = animate(f.el, { x: [10, 20, 30], rotate: [0, 45, 90] }, {
    times: [0, .25, 1], duration: 400, setTimer: timer.setTimer, now: time.now, requestFrame,
  });
  expect(f.animateCalls).toHaveLength(1);
  expect(f.animateCalls[0]!.keyframes.map(k => k.offset)).toEqual([0, .25, 1]);
  time.advance(100); a.pause();
  expect(f.writes.at(-1)?.value).toContain('rotate(45deg)');
  a.seek(200); a.play();
  expect(f.animateCalls[1]!.timing.delay).toBe(-200);
  expect(timer.pending()).toEqual([{ ms: 200 }]);
  time.advance(200); timer.fire(); await a.finished;
  expect(f.cancels).toBe(2);
  expect(requestFrame).not.toHaveBeenCalled();
  expect(readTranslateX(f.writes.at(-1)!.value)).toBe(30);
});

it.each([true, false])('seek на конец завершает и на паузе, WAAPI=%s', async native => {
  const f = fakeEl({}, native), timer = makeTimer(), complete = vi.fn();
  const a = animate(f.el, { opacity: [1, .6, .4] }, {
    duration: 400, setTimer: timer.setTimer, requestFrame: () => 1, onComplete: complete,
  });
  a.pause(); a.seek(400); a.play();
  expect(complete).toHaveBeenCalledOnce();
  await a.finished;
  expect(timer.pending()).toHaveLength(0);
  expect(f.writes.at(-1)?.value).toBe('0.4');
});

it('проверяет сетку, sparse и getters до запроса селектора', () => {
  const querySelectorAll = vi.fn(() => []);
  const scope = createAnimateScope({ querySelectorAll });
  const sparse = [0, , 1] as never;
  const bad = [0, 1, 2];
  Object.defineProperty(bad, 1, { get() { throw Error('stop'); } });
  expect(() => scope.animate('.a', { x: bad as never })).toThrow('stop');
  expect(() => scope.animate('.a', { x: sparse })).toThrow(/LM142/);
  expect(() => scope.animate('.a', { x: [1, 2, 3] }, { times: sparse })).toThrow(/LM141/);
  expect(() => scope.animate('.a', { x: [1, 2, 3] }, { ease: [linear, , linear] as never })).toThrow(/LM138/);
  expect(() => scope.animate('.a', { x: [1, 2, 3], y: 1 }, { ease: [linear, linear] })).toThrow(/LM141/);
  expect(() => scope.animate('.a', { x: [1, 2, 3] }, { spring: { mass: 1, stiffness: 100, damping: 10 } })).toThrow(/LM136/);
  expect(querySelectorAll).not.toHaveBeenCalled();
  scope.destroy();
});

it('вложенный animate из ease вытесняет старый seek до записи', async () => {
  const f = fakeEl();
  const old = animate(f.el, { x: [0, 10, 20] }, {
    requestFrame: () => 1, duration: 100,
    ease(t) {
      animate(f.el, { x: [0, 80, 90] }, { matchMedia: () => ({ matches: true }) });
      return t;
    },
  });
  old.seek(25);
  await old.finished;
  expect(f.writes).toHaveLength(1);
  expect(readTranslateX(f.writes[0]!.value)).toBe(90);
});

it('откатывает всю начатую группу, если второй WAAPI host отказал', () => {
  const a = fakeEl({}, true), b = fakeEl({}, true), timer = makeTimer();
  b.el.animate = () => { throw Error('host'); };
  expect(() => animate([a.el, b.el], { x: [0, 10, 20] }, { setTimer: timer.setTimer })).toThrow('host');
  expect(timer.pending()).toHaveLength(0);
  expect(a.cancels).toBe(1);
});

it('reduced сразу публикует последний кадр без захвата часов', async () => {
  const f = fakeEl({}, true), requestFrame = vi.fn(() => 1);
  await animate(f.el, { width: ['0px', '5px', '12px'], opacity: [0, 1, .5] }, {
    matchMedia: () => ({ matches: true }), requestFrame,
  }).finished;
  expect(f.writes.map(w => w.value)).toEqual(['12px', '0.5']);
  expect(f.animateCalls).toHaveLength(0);
  expect(requestFrame).not.toHaveBeenCalled();
});
