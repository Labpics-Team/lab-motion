import { expect, it } from 'vitest';
import { fromBounce } from '../src/spring/index.js';
import { springLinear } from '../src/native/spring-linear.js';
import { resolveSpring } from '../src/internal/resolve-spring.js';

it('one millisecond token drives the native and numeric APIs with the same physics', () => {
  for (const response of [160, 320, 420, 1200]) for (const bounce of [0, .1, .2, .5]) {
    const spring = fromBounce({ response, bounce });
    expect(spring).toEqual(resolveSpring({ response, bounce }));
    expect(springLinear(spring)).toEqual(springLinear(resolveSpring({ response, bounce })));
    const legacy = fromBounce({ duration: response / 1000, bounce });
    expect(spring.stiffness).toBeCloseTo(legacy.stiffness, 9);
    expect(spring.damping).toBeCloseTo(legacy.damping, 9);
  }
  expect(fromBounce({ response: 320 })).toEqual(resolveSpring({ response: 320 }));
  expect(() => fromBounce({ response: 0 })).toThrow(/LM093/);
  expect(() => fromBounce({ response: 320, duration: .32, bounce: 0 } as never)).toThrow(/LM093/);
});
