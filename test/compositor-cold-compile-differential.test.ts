import { describe, expect, it } from 'vitest';
import { makeSpringValueSampler, solveSpring } from '../src/internal/solver.js';
import { roundStop } from '../src/compositor/format.js';
import { settleTimeUpperBound, type SpringParams } from '../src/spring.js';

/**
 * Детерминированный LCG (тот же, что в остальном сьюте): seed фиксирован ⇒ сетка
 * фазза воспроизводима на каждом прогоне CI, без флака.
 */
function makeRng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s * 1103515245 + 12345) % 2147483648;
    return s / 2147483648;
  };
}

// ─── Группа 1: makeSpringValueSampler ≡ solveSpring().value (Object.is) ───────

describe('differential: makeSpringValueSampler(t) === solveSpring(t).value (точно)', () => {
  // Явные фикстуры по режимам — гарантируют, что КАЖДАЯ ветвь sampler исполнится
  // (случайный фазз почти никогда не даст zeta===1 точно, а критическую ветвь
  // надо покрыть для mutation). Для m=1, k — точный квадрат: omega0=√k точен,
  // damping=2·omega0 ⇒ zeta = 2·omega0/(2·1·omega0) = 1 бит-в-бит.
  const REGIMES: { name: string; p: SpringParams }[] = [
    { name: 'undamped (zeta=0)', p: { mass: 1, stiffness: 100, damping: 0 } },
    { name: 'underdamped bouncy', p: { mass: 1, stiffness: 180, damping: 8 } },
    { name: 'underdamped near-critical', p: { mass: 1, stiffness: 100, damping: 19 } },
    { name: 'critical (zeta=1) k=100', p: { mass: 1, stiffness: 100, damping: 20 } },
    { name: 'critical (zeta=1) k=400', p: { mass: 1, stiffness: 400, damping: 40 } },
    { name: 'critical (zeta=1) k=25', p: { mass: 1, stiffness: 25, damping: 10 } },
    { name: 'overdamped', p: { mass: 1, stiffness: 100, damping: 40 } },
    { name: 'overdamped strong', p: { mass: 2, stiffness: 90, damping: 120 } },
  ];

  // Сетка t: t≤0 (страж), около-ноль, малые, средние, большие (за оседанием).
  const T_GRID = [
    -1e300, -1, -1e-9, 0, 1e-300, 1e-9, 1e-4, 0.01, 0.1, 0.5, 1, 2, 5, 12, 50, 1e3,
  ];
  const V0_GRID = [0, 2, -2, 0.001, -0.001, 50, -50];

  it('все режимы × сетка t × v0 — бит-в-бит равны', () => {
    for (const { p } of REGIMES) {
      for (const v0 of V0_GRID) {
        const sample = makeSpringValueSampler(p, v0);
        for (const t of T_GRID) {
          const expected = solveSpring(p, t, v0).value;
          const actual = sample(t);
          // Object.is: отличает −0 от +0 и трактует NaN как равный NaN — точнее
          // toBe для этого инварианта (обычный === считал бы 0===−0 истиной).
          expect(Object.is(actual, expected)).toBe(true);
        }
      }
    }
  });

  it('seeded-фазз параметров (валидный диапазон) × v0 × t — 0 расхождений', () => {
    const rnd = makeRng(20260708);
    let checks = 0;
    for (let n = 0; n < 500; n++) {
      const p: SpringParams = {
        mass: 0.1 + rnd() * 5,
        stiffness: 1 + rnd() * 900,
        damping: rnd() * 120,
      };
      const v0 = (rnd() - 0.5) * 40;
      const sample = makeSpringValueSampler(p, v0);
      // Оседание параметр-зависимо — покрываем t от 0 до за-оседания.
      const T = settleTimeUpperBound(p);
      for (let m = 0; m < 12; m++) {
        const t = m === 0 ? 0 : (m / 11) * T * 1.3;
        expect(Object.is(sample(t), solveSpring(p, t, v0).value)).toBe(true);
        checks++;
      }
    }
    // Санити: цикл реально прогонял сравнения (ловит вырожденный no-op).
    expect(checks).toBe(500 * 12);
  });
});

describe('Точки CSS и остановка на ходу используют одну десятичную сетку', () => {
  const ref = (x: number, d: number): number => Number(x.toFixed(d)) + 0;

  const EDGE = [
    0, -0, 1, -1, 10, 100, 1000,
    1.2, 1.20000001, 1.2345, 1.23456, 0.12345, 0.123, 0.1235,
    99.9995, 99.99949, 100.00049,
    -0.00001, -0.0004, -0.00005, -0.000049, // около −0 после округления
    0.00001, 0.00004, 0.00005,
    1.005, 2.675, -2.675, 1.125, -1.125, 2 ** 52, 2 ** 53, 1e22,
    -1.23456, -99.9995, 1234.56789, -1234.56789,
    0.9999, 1.0001, 0.05, 0.005, 0.0005,
  ];

  it('крайние случаи (−0, целые, хвостовые нули, около-100) — совпадение координат', () => {
    for (const d of [0, 1, 2, 3, 4, 8, 15, 16, 100]) {
      for (const x of EDGE) {
        expect(roundStop(x, d)).toBe(ref(x, d));
      }
    }
  });

  it('сохраняет исходную точку за пределами точности toFixed', () => {
    for (const value of [1 / 3, 1e-105, -1e-220]) expect(roundStop(value, 101)).toBe(value);
  });

  it('seeded-фазз по x (домен эмиссии и шире) × d∈{3,4} — 0 расхождений', () => {
    const rnd = makeRng(770708);
    let checks = 0;
    for (let n = 0; n < 4000; n++) {
      // Смесь диапазонов: домен linear() (progress≈[-0.3,1.3], percent[0,100]),
      // около-ноль (кандидаты в −0), и широкий хвост для устойчивости контракта.
      const bucket = n % 5;
      let x: number;
      if (bucket === 0) x = rnd() * 1.3 - 0.3; // progress с оверслутом
      else if (bucket === 1) x = rnd() * 100; // percent
      else if (bucket === 2) x = (rnd() - 0.5) * 2e-3; // около нуля → −0-кейсы
      else if (bucket === 3) x = (rnd() - 0.5) * 2000; // широкий
      else x = (rnd() - 0.5) * 4; // средний со знаком
      for (const d of [3, 4]) {
        expect(roundStop(x, d)).toBe(ref(x, d));
        checks++;
      }
    }
    expect(checks).toBe(4000 * 2);
  });
});
