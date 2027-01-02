import { describe, expect, it, vi } from 'vitest';
import { MotionValue, type MotionValueOptions } from '../src/driver/index.js';
import { createPresenceTransition } from '../src/presence/index.js';
import { createSpring } from '../src/solid/index.js';
import { fromBounce } from '../src/spring/index.js';

const spring = { response: 360, bounce: .5 };
function frames() {
  const queue: FrameRequestCallback[] = [];
  return {
    requestFrame(cb: (t?: number) => void) { return queue.push(cb); },
    step(t: number) { for (const cb of queue.splice(0)) cb(t); },
    get pending() { return queue.length; },
  };
}

describe('Одна пружина от события до удаления со страницы', () => {
  it('повторное открытие той же шторки сохраняет скорость и не вызывает устаревший onGone', async () => {
    const clock = frames();
    const y = new MotionValue({ initial: 0, spring, requestFrame: clock.requestFrame });
    const gone = vi.fn();
    const sheet = createPresenceTransition({
      initiallyPresent: true,
      exit() { y.setTarget(300); return y; },
      enter() { y.setTarget(0); return y; },
      onGone: gone,
    });
    const close = sheet.setPresent(false);
    const closing = y.finished;
    clock.step(0); clock.step(32);
    const speed = y.velocity;
    expect(speed).toBeGreaterThan(0);
    const reopen = sheet.setPresent(true);
    expect(y.velocity).toBe(speed);
    expect(y.finished).not.toBe(closing);
    expect(await closing).toEqual({ status: 'stopped' });
    expect((await close).status).toBe('superseded');
    expect(clock.pending).toBe(1);
    clock.step(2032);
    expect((await reopen).status).toBe('finished');
    expect(gone).not.toHaveBeenCalled();
    expect(y.value).toBe(0);
    const last = sheet.setPresent(false);
    clock.step(2050); clock.step(4050);
    expect((await last).status).toBe('finished');
    expect(gone).toHaveBeenCalledOnce();
    expect(clock.pending).toBe(0);
  });

  it.each(['snapTo', 'cancel', 'stop', 'destroy'] as const)('%s закрывает ожидание и отзывает старый кадр', async action => {
    const clock = frames();
    const y = new MotionValue({ initial: 100, spring, requestFrame: clock.requestFrame });
    y.setTarget(0);
    const before = y.finished;
    y.setTarget(0);
    expect(y.finished).toBe(before);
    if (action === 'snapTo') y.snapTo(0); else y[action]();
    expect(await before).toEqual({ status: action === 'snapTo' ? 'finished' : 'stopped' });
    clock.step(100);
    expect(clock.pending).toBe(0);
    expect(y.value).toBe(action === 'snapTo' ? 0 : 100);
  });

  it('после долгой паузы отсчёт идёт от нового события, скорость остаётся прежней', () => {
    const clock = frames();
    const value = new MotionValue({ initial: 100, spring, requestFrame: clock.requestFrame });
    const [x, setX, dispose] = createSpring(100, spring, 'instant', clock.requestFrame);
    value.setTarget(0, 0); setX(0, 0);
    clock.step(16);
    expect(value.value).toBeLessThan(100);
    const before = value.value, speed = value.velocity;
    const reference = new MotionValue({ initial: before, initialVelocity: speed, spring, requestFrame: clock.requestFrame });
    value.setTarget(200, 400); setX(200, 400); reference.setTarget(200, 400);
    for (const ms of [400, 408, 416, 448, 600]) {
      clock.step(ms);
      expect(value.value).toBeCloseTo(reference.value, 9);
      expect(value.velocity).toBeCloseTo(reference.velocity, 9);
      expect(x()).toBeCloseTo(reference.value, 9);
    }
    value.destroy(); reference.destroy(); dispose();
  });

  it('Solid по умолчанию сохраняет отскок и для явной физики', () => {
    const clock = frames();
    const [x, setX, dispose] = createSpring(0, fromBounce({ duration: .36, bounce: .5 }), 'instant', clock.requestFrame);
    setX(100, 400);
    clock.step(600);
    expect(x()).toBeGreaterThan(116);
    dispose();
    clock.step(620);
    expect(clock.pending).toBe(0);
  });

  it('при reduced motion Solid проверяет timestamp до изменения сигнала', () => {
    vi.stubGlobal('window', { matchMedia: () => ({ matches: true }) });
    const [x, setX, dispose] = createSpring(0, spring);
    try {
      expect(() => setX(100, NaN)).toThrow('LM045');
      expect(x()).toBe(0);
      setX(40, 1000);
      expect(x()).toBe(40);
    } finally { dispose(); vi.unstubAllGlobals(); }
  });

  it('первый общий кадр Solid учитывает время между событием и кадром', () => {
    const clock = frames();
    vi.stubGlobal('requestAnimationFrame', clock.requestFrame);
    vi.stubGlobal('performance', { now: () => 400 });
    const [x, setX, dispose] = createSpring(100, { mass: 1, stiffness: 100, damping: 20 });
    try {
      setX(0);
      clock.step(416);
      expect(x()).toBeCloseTo(100 * 1.16 * Math.exp(-.16), 9);
    } finally {
      dispose(); clock.step(432); vi.unstubAllGlobals();
    }
  });

  it('синхронная смена цели из часов сохраняет новый запуск', async () => {
    const clock = frames();
    const requestFrame = Object.assign(clock.requestFrame, { now() { y.setTarget(200, 100); return 0; } });
    const y = new MotionValue({ initial: 0, spring, requestFrame });
    y.setTarget(100);
    expect(clock.pending).toBe(1);
    clock.step(2100);
    expect(y.value).toBe(200);
    expect(await y.finished).toEqual({ status: 'finished' });
  });

  it('первый кадр броска уже прошёл расстояние от момента отпускания', () => {
    const clock = frames();
    const y = new MotionValue({ initial: 100, initialVelocity: -1000, spring: { mass: 1, stiffness: 100, damping: 20 }, requestFrame: clock.requestFrame });
    y.setTarget(0, 5432);
    for (const dt of [8, 16, 32, 100]) {
      clock.step(5432 + dt);
      expect(y.value).toBeCloseTo(100 * Math.exp(-dt / 100), 9);
      expect(y.velocity).toBeCloseTo(-1000 * Math.exp(-dt / 100), 9);
    }
    y.destroy();
  });

  it('у физики и response один расчёт, Solid сохраняет отскок, а для opacity доступно ограничение', () => {
    const clock = frames();
    const params: MotionValueOptions = { initial: 0, spring: fromBounce({ duration: .36, bounce: .5 }), clamp: false, requestFrame: clock.requestFrame };
    const reference = new MotionValue(params);
    const [x, setX, dispose] = createSpring(0, spring, 'instant', clock.requestFrame);
    const [alpha, setAlpha, destroy] = createSpring(0, { ...spring, clamp: true }, 'instant', clock.requestFrame);
    reference.setTarget(100); setX(100); setAlpha(1);
    let peak = 0;
    for (let ms = 0; ms <= 2000; ms += 8) {
      clock.step(ms);
      expect(x()).toBeCloseTo(reference.value, 9);
      expect(alpha()).toBeCloseTo(Math.min(1, x() / 100), 9);
      peak = Math.max(peak, x());
    }
    expect(peak).toBeGreaterThan(116);
    expect(x()).toBe(100);
    expect(clock.pending).toBe(0);
    dispose(); destroy(); reference.destroy();
  });
});
