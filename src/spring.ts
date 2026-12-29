import { MotionParamError } from './errors.js';
import { CONVERGENCE_THRESHOLD, FIXED_DT_S, MAX_FRAMES } from './internal/constants.js';
import { clampFinite } from './internal/finite.js';
import { solveSpring } from './internal/solver.js';
import { type SpringParams } from './internal/types.js';

// Публичная точка типа — определение в internal/types.ts (разрыв модульного
// цикла spring ↔ solver), потребители продолжают импортировать отсюда.
export { type SpringParams };

/** Output of the spring solver at a given time. */
export interface SpringResult {
  /**
   * Normalized spring position [0..~1] at time t.
   * 0 = start, 1 = target (may overshoot slightly for underdamped springs).
   */
  readonly value: number;
  /** Velocity in position-units per second. */
  readonly velocity: number;
}

// Для самой медленной моды с амплитудой A и скоростью затухания r берём
// t ≥ ln(max(1, A)·max(1, ω₀)/ε)/r. Это учитывает и положение, и скорость.
export function settleTimeAtRestUpperBound(p: SpringParams): number {
  const omega0 = Math.sqrt(p.stiffness / p.mass);
  const zetaRaw = p.damping / p.mass / (2 * omega0);
  // При c = 2mω деление может дать число чуть меньше 1. Вблизи
  // критического режима оцениваем время по соседней устойчивой моде.
  const under = zetaRaw < 1 - Number.EPSILON;
  const zeta = under ? Math.min(.999, zetaRaw) : Math.max(1.001, zetaRaw);
  const d = Math.sqrt(Math.abs(zeta * zeta - 1)); // √|ζ²−1|: ωd/ω₀ | расщепление корней
  // Медленный корень через тождество ζ−d = 1/(ζ+d): вычитания нет, поэтому
  // форма точна на всём домене. Прямая разность теряет цифры задолго до
  // вырождения — измерено 0.58% ошибки при ζ=1e7, 4.3% при 2e7, 25.5% при 5e7
  // и 100% при 1e8, где бюджет уходил в Infinity и валидатор отвергал
  // физически корректную пружину как LM091.
  const sum = zeta + d;
  const rate = under ? zeta * omega0 : omega0 / sum;
  if (!(rate > 0)) return Infinity; // ζ=0: незатухающая — не оседает никогда
  // Амплитуда ≥ 1 в обоих режимах, так как при ζ > 1 всегда ζ ≥ d.
  const amp = (under ? 1 : sum / 2) / d;
  const needLn =
    Math.log(1 / CONVERGENCE_THRESHOLD) +
    Math.log(Math.max(1, omega0)) +
    Math.log(amp);
  return needLn / rate;
}

/**
 * Аналитическая верхняя граница времени оседания (сек) для валидных m/k/c и
 * произвольной нормализованной начальной скорости. При подхвате учитываем энергию движения.
 */
export function settleTimeUpperBound(p: SpringParams, v0 = 0): number {
  if (v0 === 0) return settleTimeAtRestUpperBound(p);

  const omega0 = Math.sqrt(p.stiffness / p.mass);

  // Для y=x−1 обе величины ограничиваются одной экспонентой с линейным
  // множителем. Неравенство t·e^(−rt) ≤ 8/(e·r)·e^(−7rt/8) превращает его в
  // замкнутый консервативный горизонт без итераций и аллокаций. В
  // передемпфированной ветке r=ω₀²/(α+√(α²−ω₀²)) — устойчивая форма медленного
  // корня без катастрофического вычитания.
  const alpha = p.damping / p.mass / 2;
  const omega2 = omega0 * omega0;
  const delta = omega2 - alpha * alpha;
  const split = Math.sqrt(Math.abs(delta));
  const envelopeRate = delta >= 0 ? alpha : omega2 / (alpha + split);
  if (!(envelopeRate > 0)) return Infinity;
  const stableExponent =
    (8 * Math.log(
      Math.max(
        envelopeRate + (8 * Math.abs(v0 - alpha)) / Math.E,
        envelopeRate * Math.abs(v0) +
          (8 * Math.abs(omega2 - alpha * v0)) / Math.E,
      ) /
        (envelopeRate * CONVERGENCE_THRESHOLD),
    )) / 7;

  // Вдали от критического режима модальные амплитуды дают более тесную, но
  // столь же доказанную границу. Берём минимум ДВУХ верхних границ: около
  // критического демпфирования стабильная полиномиальная форма естественно
  // выигрывает, без эмпирического epsilon-переключателя.
  if (delta === 0) return stableExponent / envelopeRate;
  // |a|+|b| и slow·|a|+fast·|b| overdamped-мод точно сворачиваются в
  // L∞-нормы. Амплитуда ≥ 1, поэтому её логарифм относительно ε положителен.
  const modalAmplitude =
    delta > 0
      ? Math.max(
        Math.hypot(1, (v0 - alpha) / split),
        Math.hypot(v0, (omega2 - alpha * v0) / split),
      )
      : Math.max(
        1,
        Math.abs((v0 - alpha) / split),
        Math.abs(v0),
        Math.abs((omega2 - alpha * v0) / split),
      );
  return Math.min(
    stableExponent,
    Math.log(modalAmplitude / CONVERGENCE_THRESHOLD),
  ) / envelopeRate;
}

/**
 * Физическая валидность (#218, ADR-0002): ТОЛЬКО домен ОДУ —
 * конечная mass > 0, stiffness > 0, damping ≥ 0. Никаких бюджетов
 * исполнителя: медленные (ω₀ → 0) и незатухающие (c = 0) системы
 * физически валидны, аналитический солвер вычисляет их точно на любом t.
 */
export function validateSpringPhysics(p: SpringParams): void {
  if (!Number.isFinite(p.mass) || p.mass <= 0) {
    throw new MotionParamError('LM088: mass > 0');
  }
  if (!Number.isFinite(p.stiffness) || p.stiffness <= 0) {
    throw new MotionParamError('LM089: stiffness > 0');
  }
  // Домен damping включает границу представимости (не бюджет исполнителя):
  // за ζ² > MAX_VALUE полюса вырождаются в double и солвер молча врёт нулём
  // (контрпример: m=1e-300,k=1,c=1e10, t=1e9 → 0 вместо 0.095). Раньше класс
  // закрывал бюджетный LM091; после сплита #218 домен закрывает его сам.
  // Одно условие покрывает всё: NaN damping → ζ=NaN → !(ζ≥0); отрицательный →
  // ζ<0; Infinity/overflow → ζ² превышает MAX. √k·√m устойчиво к переполнению.
  const zeta = p.damping / (2 * Math.sqrt(p.stiffness) * Math.sqrt(p.mass));
  if (!(zeta >= 0 && zeta * zeta < 1 / 0)) {
    throw new MotionParamError('LM090: damping >= 0');
  }
}

/**
 * Валидатор ГРАНИЦЫ КАДРОВОГО ИСПОЛНИТЕЛЯ (#218, ADR-0002): физическая
 * валидность ПЛЮС бюджет оседания — аналитическая верхняя граница времени
 * оседания обязана помещаться в MAX_FRAMES·FIXED_DT_S (≈33.3 с), иначе
 * исполнитель не способен представить траекторию (снап на кадре-капе).
 *
 * Вызывается синхронно на границе исполнителя (drive/driver/MotionValue/
 * compositor/…) — до конструирования Promise и планирования кадра, чтобы
 * невалидная конфигурация падала детерминированно при любом шедулере.
 * Валидатору нужна только пружина из покоя; отдельный вызов позволяет
 * tree-shaking удалить v0-envelope из MotionValue/биндингов без компилятора.
 */
export function validateSpringForFrameLoop(p: SpringParams): void {
  // Полевые проверки продублированы телом (не вызовом validateSpringPhysics):
  // esbuild инлайнит вызов IIFE-обёрткой (+24 B gz в mixed-гейте); эквивалентность
  // пинует тест. ζ-гард здесь не нужен: вырожденные полюса дают settle=Infinity
  // и отвергаются бюджетом ниже (LM091) — класс «молча неверно» не проходит.
  if (!Number.isFinite(p.mass) || p.mass <= 0) {
    throw new MotionParamError('LM088: mass > 0');
  }
  if (!Number.isFinite(p.stiffness) || p.stiffness <= 0) {
    throw new MotionParamError('LM089: stiffness > 0');
  }
  if (!Number.isFinite(p.damping) || p.damping < 0) {
    throw new MotionParamError('LM090: damping >= 0');
  }
  // SETTLE_BUDGET_S из ADR 0002. Не вычисляем его при импорте модуля.
  if (!(settleTimeAtRestUpperBound(p) <= MAX_FRAMES * FIXED_DT_S)) {
    throw new MotionParamError('LM091: spring must settle in 33s');
  }
}

/**
 * Историческое имя (semver-совместимость): семантика границы исполнителя
 * (физика + бюджет). Новый код выбирает валидатор явно:
 * validateSpringPhysics — чистая аналитика, validateSpringForFrameLoop —
 * кадровые исполнители.
 */
export const validateSpringParams: (p: SpringParams) => void =
  validateSpringForFrameLoop;

/**
 * Internal solver — same as spring() but skips validation.
 * Used by drive() which validates spring params once at its boundary (before any
 * Promise or frame is scheduled) so the per-frame tick loop pays zero validation cost.
 * Never call this directly from outside this module; use spring() or drive() instead.
 *
 * @internal
 */
export function springUnchecked(params: SpringParams, t: number): SpringResult {
  // Делегат к общему солверу (internal/solver.ts, v0=0 — частный случай):
  // формы решений символьно идентичны прежним построчным. Общий clampFinite
  // сохраняет политику результата spring; у motion-value своя.
  const { value, velocity } = solveSpring(params, t, 0);
  return {
    value: clampFinite(value),
    velocity: clampFinite(velocity),
  };
}

/**
 * Compute normalized spring position and velocity at time `t` (seconds).
 *
 * Public entry point — validates params then delegates to the solver.
 * drive() uses springUnchecked() internally (params already validated at drive boundary).
 *
 * Analytical closed-form solution for a spring-mass-damper system:
 *   m * x'' + c * x' + k * x = k  (driving toward 1)
 *   Initial conditions: x(0)=0, x'(0)=0
 *
 * Three regimes:
 *   1. Underdamped:  c < 2*sqrt(k*m)
 *   2. Critically:   c = 2*sqrt(k*m)
 *   3. Overdamped:   c > 2*sqrt(k*m)
 *
 * Чистая аналитика (#218): валидируется ТОЛЬКО физический домен —
 * медленные и незатухающие системы математически валидны и вычислимы
 * замкнутой формой на любом t. Бюджет оседания — забота кадровых
 * исполнителей (validateSpringForFrameLoop на их границе).
 *
 * @param params - spring physics parameters
 * @param t      - time in seconds (≥ 0)
 */
export function spring(params: SpringParams, t: number): SpringResult {
  validateSpringPhysics(params);
  return springUnchecked(params, t);
}
