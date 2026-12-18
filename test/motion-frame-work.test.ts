import { expect, it, vi } from 'vitest';
import { Run } from '../src/motion/runtime.js';
import { harness } from './fixtures/motion-runtime.js';

it('frame sampling retains the channel topology until completion', async () => {
  const h = harness();
  const own = vi.spyOn(Run.prototype, '_own');
  const run = h.runtime.animate(h.element, { x: 100, y: 200, width: 50 }, {
    duration: 1000, ease: 'linear',
  });
  const groups = [...new Set(own.mock.calls.map(([track]) => track._group))];
  const topology = groups.map(group => group._tracks);
  own.mockRestore();
  try {
    for (const time of [250, 750]) {
      h.step(time);
      groups.forEach((group, i) => expect(group._tracks).toBe(topology[i]));
      expect(h.x()).toBe(time / 10); expect(h.y()).toBe(time / 5);
      expect(h.values.get('width')).toBe(time / 20 + 'px');
    }
    h.step(1000);
    expect(await run.finished).toEqual({ status: 'finished' });
    expect(h.x()).toBe(100); expect(h.y()).toBe(200);
    expect(h.values.get('width')).toBe('50px');
    expect(groups.every(group => group._tracks.length === 0)).toBe(true);
    expect(h.updates.size + h.renders.size).toBe(0);
  } finally { run.stop(); }
});
