import { afterEach, expect, it, vi } from 'vitest';
import { frame, createFrameLoop } from '../src/frame/index.js';

afterEach(() => { frame.cancelAll(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

it('ошибка native cancellation не оставляет прежних подписчиков', () => {
  const queue: FrameRequestCallback[] = [];
  const error = new Error('cancel failed');
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => { queue.push(cb); return queue.length; });
  vi.stubGlobal('cancelAnimationFrame', () => { throw error; });
  const loop = createFrameLoop(), old = vi.fn(), teardown = vi.fn(), fresh = vi.fn();
  loop.read(old, { onTeardown: teardown }); loop.render(old, { onTeardown: teardown });
  expect(() => loop.cancelAll()).toThrow(error); expect(teardown).toHaveBeenCalledTimes(2);
  vi.stubGlobal('cancelAnimationFrame', () => {});
  loop.update(fresh, { once: true }); for (const fire of queue.splice(0)) fire(1);
  expect(old).not.toHaveBeenCalled(); expect(fresh).toHaveBeenCalledTimes(1); loop.cancelAll();
});
