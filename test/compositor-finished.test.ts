import { describe, expect, it, vi } from 'vitest';
import { CompositorSpring, compileSpringPlan, supportsCompositor, resolveCompositorTier } from '../src/compositor/index.js';
import { createCompositorFollow } from '../src/compositor/follow/index.js';
import { createPresenceTransition } from '../src/presence/index.js';

const options = {
  spring: { mass: 1, stiffness: 170, damping: 26 }, property: 'opacity', from: 0, to: 1,
};

function effect() {
  const { promise, resolve, reject } = Promise.withResolvers<void>();
  return {
    finished: promise, finish: resolve, fail: reject, cancel: vi.fn(),
    timeline: { currentTime: 0 }, startTime: null as number | null, currentTime: 50,
  };
}

function frames() {
  const queue: Array<(time?: number) => void> = [];
  return {
    requestFrame: (callback: (time?: number) => void) => queue.push(callback),
    drain() {
      for (let i = 0; i < 200 && queue.length; ++i) queue.shift()?.();
      expect(queue).toHaveLength(0);
    },
  };
}

describe('CompositorSpring as a presence animation', () => {
  it('uses the writer when the browser supports WAAPI but no animation target was supplied', async () => {
    vi.stubGlobal('Element', class { animate() { return effect(); } });
    try {
      const clock = frames();
      const write = vi.fn();
      const panel = createCompositorFollow({ ...options, apply: write, requestFrame: clock.requestFrame });
      expect(supportsCompositor()).toBe(true);
      expect(resolveCompositorTier({ requestFrame: clock.requestFrame })).toBe('raf');
      panel.beginFollow(0);
      panel.settle(1, .1);
      expect(panel.tier).toBe('raf');
      clock.drain();
      expect(await panel.finished).toEqual({ status: 'finished' });
      expect(write).toHaveBeenLastCalledWith(1);
      panel.destroy();
    } finally { vi.unstubAllGlobals(); }
  });

  it('only reads the selected WAAPI target, and leaves it alone with reduced motion', () => {
    const animate = vi.fn(() => effect());
    for (const matches of [true, false]) {
      let reads = 0;
      const panel = new CompositorSpring({ ...options, matchMedia: () => ({ matches }),
        get target() { if (matches || reads++) throw Error('redundant DOM lookup'); return { animate }; },
      });
      panel.start();
      panel.destroy();
    }
    expect(animate).toHaveBeenCalledOnce();
  });

  it('picks up a rewound effect at the same pose and speed whether or not its finish was observed', async () => {
    async function rewind(observe: boolean) {
      const host = effect();
      const panel = new CompositorSpring({ ...options, target: { animate: () => host }, requestFrame: vi.fn() });
      panel.start();
      host.currentTime = compileSpringPlan(options).duration;
      host.finish();
      if (observe) await panel.finished;
      host.currentTime = 87;
      const live = panel.handoffToLive();
      const result = [live.value, live.velocity];
      panel.destroy();
      return result;
    }
    const [value, velocity] = await rewind(false);
    expect(value).toBeGreaterThan(0);
    expect(velocity).toBeGreaterThan(0);
    expect(await rewind(true)).toEqual([value, velocity]);
  });

  it('does not strand the held pointer when the native completion accessor throws', async () => {
    const fail = Error('cannot observe finish');
    const panel = createCompositorFollow({ ...options, target: { animate: () => ({
      get finished() { throw fail; },
    }) }, apply: vi.fn() });
    panel.beginFollow(.1);
    const held = panel.finished;
    expect(() => panel.settle(1, .2)).toThrow(fail);
    expect(await Promise.race([held, 'stranded'])).toEqual({ status: 'stopped' });
    panel.destroy();
  });

  it('does not report a successful release after a reduced-motion write failed', async () => {
    const fail = Error('cannot apply');
    const panel = createCompositorFollow({ ...options, matchMedia: () => ({ matches: true }),
      apply(v) { if (v === 1) throw fail; } });
    panel.beginFollow(.1);
    const held = panel.finished;
    expect(() => panel.settle(1, .2)).toThrow(fail);
    expect(await held).toEqual({ status: 'stopped' });
    panel.destroy();
  });

  it('observes a returned live controller even when it restarts after a stop', async () => {
    const clock = frames();
    const panel = new CompositorSpring({ ...options, requestFrame: clock.requestFrame });
    const live = panel.handoffToLive(1);
    const interrupted = panel.finished;
    panel.stop();
    expect(await interrupted).toEqual({ status: 'stopped' });
    expect(await panel.finished).toEqual({ status: 'stopped' });
    live.setTarget(2);
    const moving = panel.finished;
    expect(moving).toBe(live.finished);
    clock.drain();
    expect(await moving).toEqual({ status: 'finished' });
    expect(panel.value).toBe(2);
    panel.destroy();
  });

  it('rejects a reserved keyframe field before launching either controller', () => {
    for (const property of ['offset', 'easing', 'composite']) {
      const bad = { ...options, property };
      for (const create of [() => new CompositorSpring(bad), () => createCompositorFollow(bad)]) {
        expect(create).toThrowError(expect.objectContaining({ code: 'LM011' }));
      }
    }
  });

  it('does not report the idle pose as a successful delayed release after cancellation', async () => {
    const panel = new CompositorSpring({ ...options, requestFrame: vi.fn(), delay: 100, setTimer: () => vi.fn() });
    panel.start();
    const pending = panel.finished;
    panel.cancel();
    expect(await pending).toEqual({ status: 'stopped' });
    expect(await panel.finished).toEqual({ status: 'stopped' });
    panel.destroy();
  });

  it('reopens the same panel without letting the obsolete exit remove it', async () => {
    const exit = effect(), enter = effect(), last = effect();
    const target = { animate: vi.fn().mockReturnValueOnce(exit).mockReturnValueOnce(enter).mockReturnValueOnce(last) };
    const panel = createCompositorFollow({ ...options, target, apply: vi.fn() });
    const gone = vi.fn();
    const presence = createPresenceTransition({ initiallyPresent: true, onGone: gone,
      exit: () => { panel.retarget(1); return panel; },
      enter: () => { panel.retarget(0); return panel; },
    });
    const closing = presence.setPresent(false);
    const first = panel.finished;
    const opening = presence.setPresent(true);
    const reopened = panel.finished;
    expect(await closing).toEqual({ status: 'superseded', present: false });
    expect(await first).toEqual({ status: 'stopped' });
    expect(exit.cancel).toHaveBeenCalledOnce();
    exit.finish();
    await exit.finished;
    expect(await Promise.race([reopened, 'pending'])).toBe('pending');
    expect(enter.cancel).not.toHaveBeenCalled();
    enter.finish();
    expect(await opening).toEqual({ status: 'finished', present: true });
    expect(gone).not.toHaveBeenCalled();
    const closed = presence.setPresent(false);
    last.finish();
    expect(await closed).toEqual({ status: 'finished', present: false });
    expect(gone).toHaveBeenCalledOnce();
    panel.destroy();
  });

  it('starts fallback motion at the release event, not at the next frame', () => {
    const queue: Array<(t?: number) => void> = [];
    const panel = createCompositorFollow({ ...options, from: 100, spring: { mass: 1, stiffness: 100, damping: 20 },
      apply: vi.fn(), requestFrame: cb => queue.push(cb),
    });
    panel.beginFollow({ timeStamp: 0 });
    panel.settle(0, { timeStamp: 100 });
    for (const dt of [8, 16, 32]) {
      queue.shift()!(100 + dt);
      expect(panel.value).toBeCloseTo(100 * (1 + dt / 100) * Math.exp(-dt / 100), 9);
    }
    panel.destroy();
  });

  it.each([true, false])('a pointer catching an exit keeps the panel mounted until a new decision: %s', async open => {
    const exit = effect(), next = effect();
    const target = { animate: vi.fn().mockReturnValueOnce(exit).mockReturnValueOnce(next) };
    const panel = createCompositorFollow({ ...options, target, apply: vi.fn() });
    const gone = vi.fn();
    const presence = createPresenceTransition({ initiallyPresent: true, onGone: gone,
      exit: () => { panel.retarget(1); return panel; },
      enter: () => { panel.retarget(0); return panel; },
    });
    const closing = presence.setPresent(false);
    const held = panel.beginFollow({ timeStamp: 50 });
    expect(await closing).toEqual({ status: 'superseded', present: false });
    expect(gone).not.toHaveBeenCalled();
    expect(presence.state).not.toBe('gone');
    panel.follow(held / 2, { timeStamp: 100 });
    const release = presence.setPresent(open);
    expect(target.animate).toHaveBeenCalledTimes(2);
    next.finish();
    expect(await release).toEqual({ status: 'finished', present: open });
    expect(gone).toHaveBeenCalledTimes(open ? 0 : 1);
    expect(presence.state).toBe(open ? 'present' : 'gone');
    presence.destroy(); panel.destroy();
  });

  it('keeps a paused external clock at its selected position', () => {
    const paused = { ...effect(), playState: 'paused' };
    const panel = new CompositorSpring({ ...options, target: { animate: () => paused } });
    panel.start();
    expect(paused.startTime).toBeNull();
    expect(paused.currentTime).toBe(50);
    panel.destroy();
  });

  it('anchors both launches to the effect clock, even when it starts at zero', () => {
    const first = effect(), next = effect();
    next.timeline.currentTime = 63.5;
    const target = { animate: vi.fn().mockReturnValueOnce(first).mockReturnValueOnce(next) };
    const panel = new CompositorSpring({ ...options, delay: 150, now: () => 975, target });
    panel.start();
    panel.retarget(2);
    expect([first.startTime, next.startTime]).toEqual([0, 63.5]);
    panel.destroy();
  });

  it('does not touch finished on unobserved retargets, and cancellation is reusable', async () => {
    const active = effect();
    const get = vi.fn(() => active.finished);
    const target = { animate: () => ({ get finished() { return get(); }, cancel: active.cancel }) };
    const panel = new CompositorSpring({ ...options, target, now: () => 0 });
    panel.start();
    panel.retarget(2);
    expect(get).not.toHaveBeenCalled();
    const pending = panel.finished;
    expect(panel.finished).toBe(pending);
    panel.cancel();
    expect(await pending).toEqual({ status: 'stopped' });
    expect(await panel.finished).toEqual({ status: 'stopped' });
    panel.start();
    const restarted = panel.finished;
    active.finish();
    expect(await restarted).toEqual({ status: 'finished' });
    expect(panel.value).toBe(2);
    panel.destroy();
  });

  it('a nested start from the host setter owns the result and the stale handle is released', async () => {
    const old = effect(), current = effect();
    let count = 0;
    const panel = new CompositorSpring({ ...options, target: { animate: () => ++count === 1 ? old : current } });
    Object.defineProperty(old, 'startTime', { set: () => panel.start() });
    panel.start();
    expect(old.cancel).toHaveBeenCalledOnce();
    const pending = panel.finished;
    current.finish();
    expect(await pending).toEqual({ status: 'finished' });
    panel.destroy();
  });

  it('does not commit an obsolete completion if reading Animation.finished replaces its owner', async () => {
    const current = effect();
    let count = 0;
    const panel = new CompositorSpring({ ...options, target: { animate: () => ++count === 1 ? {
      get finished() { panel.start(); return Promise.resolve(); },
    } : current } });
    panel.start();
    expect(await panel.finished).toEqual({ status: 'stopped' });
    const pending = panel.finished;
    expect(await Promise.race([pending, 'pending'])).toBe('pending');
    current.finish();
    expect(await pending).toEqual({ status: 'finished' });
    panel.destroy();
  });

  it('keeps a delayed fallback pending through the timer and the last live frame', async () => {
    const clock = frames();
    const timers: Array<() => void> = [];
    const writes: Array<string | number> = [];
    const panel = new CompositorSpring({ ...options, delay: 50, requestFrame: clock.requestFrame,
      setTimer(callback) { timers.push(callback); return vi.fn(); }, apply: value => writes.push(value),
    });
    panel.start();
    const first = panel.finished;
    panel.start();
    expect(await first).toEqual({ status: 'stopped' });
    const second = panel.finished;
    timers[0]?.();
    clock.drain();
    expect(writes).toEqual([0]);
    expect(await Promise.race([second, 'pending'])).toBe('pending');
    timers[1]?.();
    expect(await Promise.race([second, 'pending'])).toBe('pending');
    clock.drain();
    expect(await second).toEqual({ status: 'finished' });
    expect(writes.at(-1)).toBe(1);
    panel.destroy();
  });

  it('does not attach a delayed waiter to a new target chosen by the scheduler', async () => {
    const clock = frames();
    const timers: Array<() => void> = [];
    const panel = new CompositorSpring({ ...options, delay: 50,
      setTimer(callback) { timers.push(callback); return vi.fn(); },
      requestFrame(callback) { panel.retarget(2); return clock.requestFrame(callback); },
    });
    panel.start();
    const delayed = panel.finished;
    timers[0]?.();
    const replacement = panel.finished;
    clock.drain();
    expect(await delayed).toEqual({ status: 'stopped' });
    expect(await replacement).toEqual({ status: 'finished' });
    expect(panel.value).toBe(2);
    panel.destroy();
  });

  it('waits for the live target and the next native release, not the abandoned callbacks', async () => {
    const clock = frames();
    const first = effect(), last = effect();
    const target = { animate: vi.fn().mockReturnValueOnce(first).mockReturnValueOnce(last) };
    const panel = createCompositorFollow({ ...options, requestFrame: clock.requestFrame, apply: vi.fn(), target });
    panel.start();
    const previous = panel.finished;
    const live = panel.handoffToLive(2);
    const moving = panel.finished;
    expect(await previous).toEqual({ status: 'stopped' });
    first.fail(new Error('late host rejection'));
    expect(await Promise.race([moving, 'pending'])).toBe('pending');
    clock.drain();
    expect(await moving).toEqual({ status: 'finished' });
    expect(live.value).toBe(2);
    live.setTarget(3);
    const interrupted = panel.finished;
    panel.handoffToCompositor(4);
    const returned = panel.finished;
    clock.drain();
    expect(await interrupted).toEqual({ status: 'stopped' });
    expect(await Promise.race([returned, 'pending'])).toBe('pending');
    last.finish();
    expect(await returned).toEqual({ status: 'finished' });
    panel.destroy();
  });

  it('accepts response and bounce and resolves reduced motion after the last write', async () => {
    const writes: Array<string | number> = [];
    const panel = createCompositorFollow({ ...options, spring: { response: 340, bounce: 0.2 },
      matchMedia: () => ({ matches: true }), apply: value => writes.push(value),
    });
    panel.beginFollow({ timeStamp: 180 });
    panel.follow(.25, { timeStamp: 196 });
    panel.settle(1, { timeStamp: 200 });
    expect(await panel.finished).toEqual({ status: 'finished' });
    expect(writes).toEqual([0, .25, 1]);
    panel.destroy();
  });

  it('a listener on a held pointer waits for the release, or stops on cancellation', async () => {
    const released = effect();
    const panel = createCompositorFollow({ ...options, apply: vi.fn(), target: { animate: () => released } });
    panel.beginFollow(0);
    const held = panel.finished;
    panel.follow(.2, .01);
    expect(await Promise.race([held, 'held'])).toBe('held');
    panel.handoffToCompositor(1);
    expect(await Promise.race([held, 'settling'])).toBe('settling');
    released.finish();
    expect(await held).toEqual({ status: 'finished' });
    panel.beginFollow(.4);
    const cancelled = panel.finished;
    panel.cancel();
    expect(await cancelled).toEqual({ status: 'stopped' });
    panel.destroy();
  });

  it('a host without finished uses its local clock, including the native delay', async () => {
    const host = { currentTime: 0 };
    const timers: Array<() => void> = [];
    const panel = new CompositorSpring({ ...options, delay: 100, target: { animate: () => host },
      setTimer(callback) { timers.push(callback); return vi.fn(); },
    });
    panel.start();
    expect(timers).toHaveLength(0);
    const pending = panel.finished;
    expect(timers).toHaveLength(1);
    host.currentTime = compileSpringPlan(options).duration + 99;
    timers.shift()?.();
    expect(await Promise.race([pending, 'early'])).toBe('early');
    host.currentTime += 1;
    timers.shift()?.();
    expect(await pending).toEqual({ status: 'finished' });
    expect(panel.value).toBe(1);
    panel.destroy();
  });

  it('uses the same release velocity for event milliseconds and numeric seconds', () => {
    const run = (time: (ms: number) => number | { timeStamp: number }) => {
      const target = { animate: vi.fn(() => effect()) };
      const panel = createCompositorFollow({ ...options, apply: vi.fn(), target });
      panel.beginFollow(time(100));
      panel.follow(.2, time(120));
      panel.settle(1, time(132));
      panel.destroy();
      return target.animate.mock.calls;
    };
    expect(run(timeStamp => ({ timeStamp }))).toEqual(run(ms => ms / 1000));
  });

  it('keeps the custom release clock even through the live scheduler wrapper', () => {
    const queue: Array<(t?: number) => void> = [];
    const clock = Object.assign((callback: (t?: number) => void) => queue.push(callback), { now: () => 400 });
    const panel = new CompositorSpring({ ...options, from: 100, to: 0,
      spring: { mass: 1, stiffness: 100, damping: 20 }, apply: vi.fn(), requestFrame: clock });
    panel.start();
    queue.shift()!(416);
    expect(panel.value).toBeCloseTo(100 * 1.16 * Math.exp(-.16), 9);
    panel.destroy();
  });

  it('allows another exit in the same turn after pickup, without an obsolete removal', async () => {
    const first = effect(), last = effect();
    const target = { animate: vi.fn().mockReturnValueOnce(first).mockReturnValueOnce(last) };
    const panel = createCompositorFollow({ ...options, target, apply: vi.fn() });
    const gone = vi.fn();
    const p = createPresenceTransition({ initiallyPresent: true, onGone: gone,
      exit() { panel.retarget(1); return panel; } });
    const old = p.setPresent(false);
    panel.beginFollow({ timeStamp: 51 });
    const latest = p.setPresent(false);
    expect(latest).not.toBe(old);
    expect(await old).toMatchObject({ status: 'superseded' });
    first.finish();
    expect(gone).not.toHaveBeenCalled();
    last.finish();
    expect(await latest).toMatchObject({ status: 'finished' });
    expect(gone).toHaveBeenCalledOnce();
    panel.destroy();
  });

  it('does not remove a panel picked up while a slower backdrop is finishing', async () => {
    const slide = effect(), backdrop = effect();
    const panel = createCompositorFollow({ ...options, target: { animate: () => slide }, apply: vi.fn() });
    const gone = vi.fn();
    const p = createPresenceTransition({ initiallyPresent: true, onGone: gone,
      exit() { panel.retarget(1); return [panel, backdrop]; } });
    const old = p.setPresent(false);
    slide.finish();
    await panel.finished;
    await Promise.resolve();
    await Promise.resolve();
    panel.beginFollow(1);
    backdrop.finish();
    expect(await old).toMatchObject({ status: 'superseded' });
    expect(gone).not.toHaveBeenCalled();
    expect(() => panel.follow(.25, 1.05)).not.toThrow();
    panel.destroy();
  });

  it('the same gesture can reclaim two channels before presence receives the first interruption', async () => {
    const native = [effect(), effect()];
    const panels = native.map(run => createCompositorFollow({ ...options, target: { animate: () => run }, apply: vi.fn() }));
    const p = createPresenceTransition({ initiallyPresent: true,
      exit() { for (const panel of panels) panel.start(); return panels; } });
    const old = p.setPresent(false);
    for (const panel of panels) panel.beginFollow(.15);
    expect(await old).toMatchObject({ status: 'superseded' });
    for (const panel of panels) {
      expect(() => panel.follow(.25, .16)).not.toThrow();
      panel.destroy();
    }
  });

  it('keeps the same wait through a delayed start and through a held gesture', async () => {
    const clock = frames();
    let wake!: () => void;
    const delayed = new CompositorSpring({ ...options, delay: 50, requestFrame: clock.requestFrame,
      setTimer(fn) { wake = fn; return vi.fn(); } });
    delayed.start();
    const wait = delayed.finished;
    wake();
    expect(delayed.finished).toBe(wait);
    clock.drain();
    expect(await wait).toMatchObject({ status: 'finished' });
    delayed.destroy();

    const release = effect();
    const panel = createCompositorFollow({ ...options, target: { animate: () => release }, apply: vi.fn() });
    panel.beginFollow(0);
    const held = panel.finished;
    panel.settle(1, .2);
    expect(panel.finished).toBe(held);
    release.finish();
    expect(await held).toMatchObject({ status: 'finished' });
    panel.destroy();
  });

  it('stops a held waiter if the first frame request fails after release', async () => {
    const panel = createCompositorFollow({ ...options, apply: vi.fn(),
      requestFrame() { throw new Error('scheduler failed'); } });
    panel.beginFollow(0);
    const held = panel.finished;
    expect(() => panel.settle(1, .1)).toThrow('scheduler failed');
    await Promise.resolve();
    await Promise.resolve();
    expect(await Promise.race([held, 'stranded'])).toEqual({ status: 'stopped' });
    panel.destroy();
  });

  it('does not coerce a missing or non-numeric event timestamp to a second clock', () => {
    const panel = createCompositorFollow({ ...options, apply: vi.fn() });
    for (const timeStamp of [null, '123', undefined, Infinity, NaN]) {
      expect(() => Reflect.apply(panel.beginFollow, panel, [{ timeStamp }]))
        .toThrowError(expect.objectContaining({ code: 'LM183' }));
    }
    panel.destroy();
  });
});
