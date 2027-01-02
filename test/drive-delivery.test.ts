import { describe, expect, it } from 'vitest';
import { drive, MotionValue } from '../src/driver/index.js';

function host() {
  const callbacks: Array<(time?: number) => void> = [];
  const requestFrame = Object.assign((cb: (t?: number) => void) => callbacks.push(cb), { now: () => 100 });
  return { callbacks, requestFrame };
}

const spring = { response: 360, bounce: .5 };

describe('drive: одна доставка на принятый кадр', () => {
  it.each([30, -30])('как у управляемой пружины с того же броска, скорость %d', async initialVelocity => {
    const { callbacks, requestFrame } = host();
    const y = new MotionValue({ initial: 0, spring, initialVelocity, requestFrame });
    const points: number[] = [];
    const done = drive({ from: 0, to: 1, spring, initialVelocity, requestFrame, onStep: x => points.push(x) });
    y.setTarget(1);
    for (const [index, time] of [116, 124, undefined, 180, 255, 400, 2000].entries()) {
      const jobs = callbacks.splice(0);
      expect(jobs).toHaveLength(2);
      for (const frame of jobs) { frame(time); frame(3500); }
      expect(points).toHaveLength(index + 1);
      expect(points[index]).toBe(y.value);
    }
    expect(callbacks).toHaveLength(0);
    expect(points.at(-1)).toBe(1);
    expect(points[0]).not.toBe(0);
    await done;
  });

  it.each([1, 2, 5])('отказ часов на запросе %d не считается достижением цели', async failingRequest => {
    const { callbacks, requestFrame } = host();
    const failure = new Error('clock closed');
    const points: number[] = [];
    let requests = 0;
    const done = drive({ from: 0, to: 100, spring, onStep: x => points.push(x), requestFrame(cb) {
      requestFrame(cb);
      if (++requests === failingRequest) throw failure;
      return requests;
    } });
    const rejected = expect(done).rejects.toBe(failure);
    for (let i = 0; i < failingRequest; i++) callbacks.shift()!(i * 16);
    await rejected;
    expect(points).toHaveLength(failingRequest - 1);
    expect(callbacks).toHaveLength(0);
  });

  it.each([116, 2100])('ошибка onStep при t=%d отклоняет обещание и прекращает движение', async time => {
    const { callbacks, requestFrame } = host();
    const failure = new Error('panel removed');
    const done = drive({ from: 3, to: 11, spring, requestFrame, onStep() { throw failure; } });
    const frame = callbacks.shift()!;
    frame(time);
    frame(time + 16);
    await expect(done).rejects.toBe(failure);
    expect(callbacks).toHaveLength(0);
  });
});

it('an injected clock freezing after progress cannot leave drive or finished pending forever', async () => {
  const { callbacks, requestFrame } = host();
  const values: number[] = [];
  const mv = new MotionValue({ initial: 0, spring, requestFrame });
  mv.setTarget(100);
  const finished = mv.finished;
  const done = drive({ from: 0, to: 100, spring, requestFrame, onStep: x => values.push(x) });
  for (let frame = 0; frame < 2100 && callbacks.length; frame++) {
    for (const tick of callbacks.splice(0)) tick(116);
  }
  expect(callbacks).toHaveLength(0);
  expect(values.at(-1)).toBe(100);
  expect(mv.value).toBe(100);
  await done;
  expect(await finished).toEqual({ status: 'finished' });
});
