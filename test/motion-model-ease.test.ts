import { expect, it } from 'vitest';
import { authoredTiming, timing } from '../src/motion/model.js';

it('не путает явно выбранную standard и неявную кривую ключевых кадров', () => {
  const explicit = timing({ ease: 'standard' });
  const implicit = timing({ duration: 200 });
  expect(explicit._cssEase).toBe(implicit._cssEase);
  expect(authoredTiming(implicit)._ease(0.5)).toBe(0.5);
  expect(authoredTiming(explicit)._ease(0.5)).toBeGreaterThan(0.5);
  expect(authoredTiming(timing({ ease: 'standard' }))._cssEase).toBe(explicit._cssEase);
});

it('повторный вызов заново проверяет пользовательскую кривую', () => {
  const ease: [number, number, number, number] = [0.42, 0, 1, 1];
  const first = timing({ ease });
  ease[0] = -1;
  expect(() => timing({ ease })).toThrow('ease: X вне [0,1]');
  expect(first._cssEase).toBe('cubic-bezier(0.42,0,1,1)');
});
