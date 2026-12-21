/**
 * test/compositor-compile.test.ts — компилятор пружина → linear() + сегментер + read.
 */

import { describe, expect, it } from 'vitest';
import {
  compileSpringLinear,
  compileSpringPlan,
  readCompositorSpring,
  DEFAULT_TOLERANCE,
} from '../src/compositor/index.js';
import {
  buildSpringNodes,
  buildSpringNodesWithHorizon,
  baseGridSize,
} from '../src/compositor/segmenter.js';
import { spring, settleTimeUpperBound, type SpringParams } from '../src/spring.js';
import { solveSpring } from '../src/internal/solver.js';
import { MotionParamError } from '../src/index.js';

// ─── Пружины-образцы (разные режимы) ─────────────────────────────────────────
const STIFF: SpringParams = { mass: 1, stiffness: 170, damping: 26 }; // ~критич (Framer default)
const BOUNCY: SpringParams = { mass: 1, stiffness: 180, damping: 8 }; // сильно underdamped
const GENTLE: SpringParams = { mass: 1, stiffness: 120, damping: 30 }; // мягкий
const OVER: SpringParams = { mass: 1, stiffness: 100, damping: 40 }; // передемпфированный

/** Разбирает linear()-строку в узлы {progress, percent}. */
function parseLinear(s: string): { progress: number; percent: number }[] {
  expect(s.startsWith('linear(')).toBe(true);
  expect(s.endsWith(')')).toBe(true);
  return s
    .slice(7, -1)
    .split(', ')
    .map((tok) => {
      const [p, pct] = tok.split(' ');
      return { progress: Number(p), percent: Number(pct!.replace('%', '')) };
    });
}

// ─── compileSpringLinear: форма и детерминизм ────────────────────────────────

describe('compositor: compileSpringLinear — форма', () => {
  it('валидная linear()-строка: старт 0 0%, финиш 1 100%', () => {
    const s = compileSpringLinear(STIFF);
    const nodes = parseLinear(s);
    expect(nodes.length).toBeGreaterThanOrEqual(2);
    expect(nodes[0]).toEqual({ progress: 0, percent: 0 });
    expect(nodes[nodes.length - 1]).toEqual({ progress: 1, percent: 100 });
  });

  it('проценты неубывающие в [0,100], прогресс конечен', () => {
    for (const params of [STIFF, BOUNCY, GENTLE, OVER]) {
      const nodes = parseLinear(compileSpringLinear(params));
      for (let i = 0; i < nodes.length; i++) {
        expect(Number.isFinite(nodes[i]!.progress)).toBe(true);
        expect(nodes[i]!.percent).toBeGreaterThanOrEqual(0);
        expect(nodes[i]!.percent).toBeLessThanOrEqual(100);
        if (i > 0) expect(nodes[i]!.percent).toBeGreaterThanOrEqual(nodes[i - 1]!.percent);
      }
    }
  });

  it('детерминизм: две компиляции бит-в-бит равны', () => {
    expect(compileSpringLinear(BOUNCY)).toBe(compileSpringLinear(BOUNCY));
    expect(compileSpringLinear(BOUNCY, { tolerance: 0.001 })).toBe(
      compileSpringLinear(BOUNCY, { tolerance: 0.001 }),
    );
  });
});

// ─── АДАПТИВНОСТЬ: число узлов выводится, не фиксировано ──────────────────────

describe('compositor: адаптивная выборка', () => {
  it('bouncy (много осцилляций) даёт БОЛЬШЕ узлов, чем critical при равной толерантности', () => {
    const bouncyNodes = parseLinear(compileSpringLinear(BOUNCY)).length;
    const stiffNodes = parseLinear(compileSpringLinear(STIFF)).length;
    // Если бы число узлов было фиксировано (как у Motion/Джейка Арчибальда),
    // они были бы равны — этот assert ловит регрессию адаптивности.
    expect(bouncyNodes).toBeGreaterThan(stiffNodes);
  });

  it('передемпфированный (гладкий монотон) — меньше bouncy и заметно ниже фикс-100', () => {
    // Узлы концентрируются у СТАРТА (x″(0)=ω₀² высока даже без осцилляций), не
    // равномерно — потому меньше, чем у bouncy, но не «пара точек».
    const overNodes = parseLinear(compileSpringLinear(OVER)).length;
    const bouncyNodes = parseLinear(compileSpringLinear(BOUNCY)).length;
    expect(overNodes).toBeLessThan(bouncyNodes);
    expect(overNodes).toBeLessThan(50);
  });

  it('гладкая пружина компилируется НАМНОГО дешевле фикс-100 генераторов', () => {
    // Research «compass_395597»: индустрия печёт ~40–100 точек. Мягкая пружина у
    // нас — двузначное число максимум (пере-сэмплинг фикс-генераторов реклеймится).
    const gentleNodes = parseLinear(compileSpringLinear(GENTLE)).length;
    expect(gentleNodes).toBeLessThan(50);
  });

  it('меньше tolerance → не меньше узлов (монотонность бюджета)', () => {
    const coarse = parseLinear(compileSpringLinear(BOUNCY, { tolerance: 0.02 })).length;
    const fine = parseLinear(compileSpringLinear(BOUNCY, { tolerance: 0.0005 })).length;
    expect(fine).toBeGreaterThanOrEqual(coarse);
  });
});

// ─── ФЛАГМАН: доказуемая граница ошибки реконструкции ─────────────────────────

describe('compositor: граница ошибки кусочно-линейной реконструкции ≤ tolerance', () => {
  /** Реконструирует значение прогресса из узлов в момент τ∈[0,1]. */
  function reconstruct(nodes: { progress: number; percent: number }[], tau: number): number {
    const x = tau * 100;
    for (let i = 1; i < nodes.length; i++) {
      if (x <= nodes[i]!.percent) {
        const a = nodes[i - 1]!;
        const b = nodes[i]!;
        const dx = b.percent - a.percent;
        return dx === 0 ? a.progress : a.progress + ((b.progress - a.progress) * (x - a.percent)) / dx;
      }
    }
    return nodes[nodes.length - 1]!.progress;
  }

  it('после округления CSS весь переход укладывается в допуск, включая последнюю хорду', () => {
    const critical = { mass: 1, stiffness: 1, damping: 2 };
    for (const [params, tolerance] of [
      [STIFF, .05 / 300], [BOUNCY, .002], [GENTLE, .002], [OVER, .002], [critical, .000024],
    ] as const) {
      for (const v0 of params === critical ? [0] : [-12, 0, 7]) {
        const nodes = parseLinear(compileSpringLinear(params, { v0, tolerance }));
        const [, T] = buildSpringNodesWithHorizon(params, v0, tolerance);
        const first = nodes[1]!;
        expect(first.progress / (first.percent / 100 * T)).toBeCloseTo(v0, 10);
        let worst = 0;
        for (let k = 0; k <= 4096; k++) {
          const tau = k / 4096, t = T * tau;
          const truth = params === critical ? 1 - (1 + t) * Math.exp(-t) : solveSpring(params, t, v0).value;
          worst = Math.max(worst, Math.abs(reconstruct(nodes, tau) - truth));
        }
        expect(worst).toBeLessThanOrEqual(tolerance);
      }
    }
  });

  it('переезд через весь экран остаётся в пределах 0.05 px на нативной кривой', () => {
    for (const [params, width] of [[STIFF, 2000], [OVER, 300]] as const) {
      const tolerance = .05 / width;
      const nodes = parseLinear(compileSpringLinear(params, { tolerance }));
      const [, T] = buildSpringNodesWithHorizon(params, 0, tolerance);
      for (let i = 1; i < nodes.length; i++) {
        const mid = (nodes[i - 1]!.percent + nodes[i]!.percent) / 200;
        expect(width * Math.abs(reconstruct(nodes, mid) - spring(params, mid * T).value)).toBeLessThan(.05);
      }
    }
  });

  it('при c = 2mω критическая пружина укладывается в лимит даже у его границы', () => {
    const mass = .55, stiffness = .033;
    const damping = 2 * mass * Math.sqrt(stiffness / mass);
    const params = { mass, stiffness, damping };
    expect(settleTimeUpperBound(params)).toBeCloseTo(33.11582, 4);
    expect(() => compileSpringLinear(params)).not.toThrow();
  });

  it('масштаб единиц не меняет ни длительность, ни точки пружины', () => {
    for (const [k, c, v0] of [[3, 10, 1], [2, 2, 0], [1, 1, -1]] as const) {
      const curve = (mass: number) => buildSpringNodesWithHorizon(
        { mass, stiffness: k * mass, damping: c * mass }, v0, .0025,
      );
      expect(curve(Number.MIN_VALUE)).toEqual(curve(1));
      expect(curve(2 ** 1019)).toEqual(curve(1));
    }
  });

  it('к концу затухающего движения шаг растёт, а при развороте сохраняется перелёт', () => {
    const nodes = buildSpringNodes(BOUNCY, 0, .0025);
    const gap = (i: number) => nodes[i + 1]!.percent - nodes[i]!.percent;
    expect(gap(nodes.length - 3)).toBeGreaterThan(gap(2));
    expect(Math.max(...nodes.map(node => node.progress))).toBeGreaterThan(1.3);
  });
});

// ─── Сегментер: юнит базовой сетки ─────────────────────────────────────

describe('compositor: сегментер — базовая сетка', () => {
  it('baseGridSize растёт при более тугой tolerance', () => {
    const coarse = baseGridSize(BOUNCY, settleTimeUpperBound(BOUNCY), 0.01);
    const fine = baseGridSize(BOUNCY, settleTimeUpperBound(BOUNCY), 0.0005);
    expect(fine).toBeGreaterThan(coarse); // ∝ 1/√tol
    expect(coarse).toBeGreaterThanOrEqual(32); // пол сетки
    expect(fine).toBeLessThanOrEqual(4096); // потолок
  });

  it('buildSpringNodes: первый прогресс 0, последний ровно 1', () => {
    const nodes = buildSpringNodes(BOUNCY, 0, 0.002);
    expect(nodes[0]!.progress).toBe(0);
    expect(nodes[0]!.percent).toBe(0);
    expect(nodes[nodes.length - 1]!.progress).toBe(1);
    expect(nodes[nodes.length - 1]!.percent).toBe(100);
  });
});

// ─── readCompositorSpring: O(1) чтение (механизм ретаргета) ───────────────────

describe('compositor: readCompositorSpring — closed-form (value, velocity)', () => {
  it('t=0: value=from, velocity=v0·range', () => {
    const r = readCompositorSpring(STIFF, { from: 10, to: 110, v0: 0, t: 0 });
    expect(r.value).toBe(10);
    expect(r.velocity).toBe(0);
    const rv = readCompositorSpring(STIFF, { from: 0, to: 100, v0: 2, t: 0 });
    expect(rv.velocity).toBeCloseTo(2 * 100, 9); // v0·range
  });

  it('differential: денормализация ≡ solveSpring·range бит-в-бит (случайные t)', () => {
    const from = 20;
    const to = 220;
    const range = to - from;
    for (const t of [0.05, 0.13, 0.3, 0.7, 1.2]) {
      const raw = solveSpring(STIFF, t, 0);
      const r = readCompositorSpring(STIFF, { from, to, v0: 0, t });
      expect(r.value).toBe(from + raw.value * range);
      expect(r.velocity).toBe(raw.velocity * range);
    }
  });

  it('большой t: оседает в цель, скорость → 0', () => {
    const r = readCompositorSpring(STIFF, { from: 0, to: 100, v0: 0, t: 50 });
    expect(r.value).toBeCloseTo(100, 3);
    expect(Math.abs(r.velocity)).toBeLessThan(1e-3);
  });

  it('НЕПРЕРЫВНОСТЬ C¹ ретаргета: reseed сохраняет позицию И скорость', () => {
    // Прогон 1: 0→100, покой. В момент t*=0.1 читаем (val, vel).
    const t1 = 0.1;
    const r1 = readCompositorSpring(STIFF, { from: 0, to: 100, v0: 0, t: t1 });
    // Пере-засев на новую цель 250 со скоростью r1.velocity.
    const newFrom = r1.value;
    const newTo = 250;
    const range2 = newTo - newFrom;
    const v0n = r1.velocity / range2;
    // Прогон 2 в t=0: позиция должна СОВПАСТЬ (C⁰), скорость — СОВПАСТЬ (C¹).
    const r2 = readCompositorSpring(STIFF, { from: newFrom, to: newTo, v0: v0n, t: 0 });
    expect(r2.value).toBe(newFrom); // C⁰
    expect(r2.velocity).toBeCloseTo(r1.velocity, 6); // C¹
  });

  it('финитность: враждебные конечные входы никогда не дают NaN/∞', () => {
    let seed = 7;
    const rnd = (): number => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed / 2147483648;
    };
    for (let n = 0; n < 500; n++) {
      const p: SpringParams = {
        mass: 0.1 + rnd() * 5,
        stiffness: 1 + rnd() * 900,
        damping: rnd() * 120,
      };
      // Пропускаем физически невалидные (spring() проверяет только физику)
      // И неоседающие в бюджет кадра (readCompositorSpring — граница исполнителя,
      // вызывает validateSpringForFrameLoop). Физика ≠ бюджет (#218).
      try {
        spring(p, 0);
      } catch (e) {
        // Ожидаем только физический отказ; иной класс ошибки = регресс солвера.
        const code = (e as MotionParamError).code;
        if (code !== 'LM088' && code !== 'LM089' && code !== 'LM090') throw e;
        continue;
      }
      let r: ReturnType<typeof readCompositorSpring>;
      try {
        r = readCompositorSpring(p, {
          from: (rnd() - 0.5) * 1e5,
          to: (rnd() - 0.5) * 1e5,
          v0: (rnd() - 0.5) * 20,
          t: rnd() * 40,
        });
      } catch (e) {
        // readCompositorSpring вызывает validateSpringForFrameLoop на границе
        // исполнителя (#218): физика пройдена выше, поэтому легален только
        // бюджетный LM091. Любая иная ошибка = регресс, тест обязан упасть.
        if ((e as MotionParamError).code !== 'LM091') throw e;
        continue;
      }
      expect(Number.isFinite(r.value)).toBe(true);
      expect(Number.isFinite(r.velocity)).toBe(true);
    }
  });
});

// ─── compileSpringPlan: полный план ──────────────────────────────────────────

describe('compositor: compileSpringPlan', () => {
  it('два кейфрейма [from,to], easing=linear(), duration=compile horizon, defaults', () => {
    const plan = compileSpringPlan({ spring: STIFF, property: 'opacity', from: 0, to: 1 });
    expect(plan.keyframes).toEqual([
      { offset: 0, opacity: 0 },
      { offset: 1, opacity: 1 },
    ]);
    expect(plan.easing.startsWith('linear(')).toBe(true);
    expect(plan.duration).toBeCloseTo(buildSpringNodesWithHorizon(STIFF, 0, DEFAULT_TOLERANCE)[1] * 1000, 6);
    expect(plan.iterations).toBe(1);
    expect(plan.fill).toBe('both');
    expect(plan.composite).toBe('replace');
    expect(plan.nodes.length).toBeGreaterThanOrEqual(2);
  });

  it('format форматирует значения (единицы)', () => {
    const plan = compileSpringPlan({
      spring: STIFF,
      property: 'transform',
      from: 0,
      to: 240,
      format: (v) => `translateX(${v}px)`,
    });
    expect(plan.keyframes[0]!['transform']).toBe('translateX(0px)');
    expect(plan.keyframes[1]!['transform']).toBe('translateX(240px)');
  });

  it('fill/composite переопределяемы', () => {
    const plan = compileSpringPlan({
      spring: STIFF,
      property: 'opacity',
      from: 0,
      to: 1,
      fill: 'forwards',
      composite: 'add',
    });
    expect(plan.fill).toBe('forwards');
    expect(plan.composite).toBe('add');
  });

  it("property, конфликтующее с полями кейфрейма ('offset'/'easing'/'composite') → MotionParamError", () => {
    for (const property of ['offset', 'easing', 'composite']) {
      expect(() => compileSpringPlan({ spring: STIFF, property, from: 0, to: 1 })).toThrow(
        MotionParamError,
      );
    }
  });
});

// ─── Валидация входов ────────────────────────────────────────────────────────

describe('compositor: валидация → MotionParamError рано', () => {
  it('невалидные параметры пружины', () => {
    expect(() => compileSpringLinear({ mass: -1, stiffness: 100, damping: 10 })).toThrow(
      MotionParamError,
    );
    expect(() => compileSpringLinear({ mass: 1, stiffness: 0, damping: 10 })).toThrow(
      MotionParamError,
    );
  });

  it('невалидная tolerance (0, ≥1, NaN, отрицательная)', () => {
    for (const tolerance of [0, 1, 1.5, -0.1, NaN, Infinity]) {
      expect(() => compileSpringLinear(STIFF, { tolerance })).toThrow(MotionParamError);
    }
  });

  it('невалидная v0 (NaN/∞)', () => {
    expect(() => compileSpringLinear(STIFF, { v0: NaN })).toThrow(MotionParamError);
    expect(() => compileSpringLinear(STIFF, { v0: Infinity })).toThrow(MotionParamError);
  });

  it('невалидные from/to/t в readCompositorSpring / compileSpringPlan', () => {
    expect(() => readCompositorSpring(STIFF, { from: NaN, to: 1, t: 0 })).toThrow(MotionParamError);
    expect(() => readCompositorSpring(STIFF, { from: 0, to: 1, t: NaN })).toThrow(MotionParamError);
    expect(() => compileSpringPlan({ spring: STIFF, property: 'x', from: 0, to: Infinity })).toThrow(
      MotionParamError,
    );
    expect(() => compileSpringPlan({ spring: STIFF, property: '', from: 0, to: 1 })).toThrow(
      MotionParamError,
    );
  });

  it('DEFAULT_TOLERANCE в разумных пределах (субпиксель при типичной амплитуде)', () => {
    expect(DEFAULT_TOLERANCE).toBeGreaterThan(0);
    expect(DEFAULT_TOLERANCE).toBeLessThan(0.01);
  });
});
