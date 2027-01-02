// m·x″ + c·x′ + k·x = k, x(0) = 0, x′(0) = v₀.
// Вызывающая сторона переводит нормированное решение в единицы свойства.
import { type SpringParams } from './types.js';

/** Коэффициенты линейного решения по начальной скорости. */
export interface MutableSpringBasis {
  _value: number;
  _valueV0: number;
  _velocity: number;
  _velocityV0: number;
}

export function solveSpringWithBasis(
  params: SpringParams,
  t: number,
  v0: number,
  out: { value: number; velocity: number } = { value: 0, velocity: 0 },
  basis?: MutableSpringBasis,
): { value: number; velocity: number } {
  const { mass: m, stiffness: k, damping: c } = params;
  let value: number;
  let velocity: number;
  if (t <= 0) {
    value = 0;
    velocity = v0;
    if (basis !== undefined) {
      basis._valueV0 = 0;
      basis._velocityV0 = 1;
    }
  } else {
    const omega0 = Math.sqrt(k / m);
    // Сначала сократим массу. Произведение 2mω может потерять точность или переполниться.
    const zeta = c / m / (2 * omega0);
    if (zeta <= 1) {
      // При w = 0 подставляем пределы sin(wt)/w → t и cos(wt) → 1.
      // Порядок деления B нужен для битового совпадения с springAsEasing.
      const alpha = zeta * omega0;
      const w = omega0 * Math.sqrt(1 - zeta * zeta);
      const decay = Math.exp(-alpha * t);
      const cosD = Math.cos(w * t);
      const sinD = w ? Math.sin(w * t) : t;
      const scale = w ? w : 1;
      const B = (v0 - alpha) / scale;
      const mode = B * sinD - cosD;
      value = 1 + decay * mode;
      // Multiply by sin before alpha: alpha * B can overflow even with finite velocity.
      velocity = decay * ((w ? w * (sinD + B * cosD) : B) - alpha * mode);
      if (basis !== undefined) {
        basis._valueV0 = decay * sinD / scale;
        basis._velocityV0 = decay * (cosD - alpha * sinD / scale);
      }
    } else {
      // Две огромные модальные амплитуды при |v0|≈MAX взаимно уничтожаются у
      // t≈0. Разделение конечной базы и линейного вклада v0 сохраняет x'(0)=v0
      // без epsilon-переключателя и одновременно является базисом пакета.
      // Домен ограничен ζ² ≤ MAX_VALUE (ζ ≲ 1.34e154): дальше ζ² переполняется
      // и полюса вырождаются. Страховать это здесь не нужно и дорого по байтам —
      // такие параметры не проходят публичную валидацию (LM091, fail-closed),
      // граница закреплена тестом в spring-overdamped-slow-pole.
      const sqrtTerm = Math.sqrt(zeta * zeta - 1);
      // Быстрый полюс складывает слагаемые одного знака и потому точен всегда.
      // Медленный берём из тождества r₁·r₂ = ω₀², а не как ω₀(ζ−√(ζ²−1)):
      // при ζ > 1/√ε (≈6.7e7) √(ζ²−1) округляется ровно в ζ, разность даёт −0,
      // и переход навсегда застывает на нуле вместо прихода в цель.
      const r2 = -omega0 * (zeta + sqrtTerm);
      const r1 = omega0 * omega0 / r2;
      const denominator = r1 - r2;
      const e1 = Math.exp(r1 * t);
      // exp(r1·t)−exp(r2·t) округляется в ноль у t≈0. Форма от медленной
      // моды и expm1 сохраняет предел valueV0→t, velocityV0→1 на всей шкале.
      const modalDelta = Math.expm1(-denominator * t);
      const valueV0 = (-e1 * modalDelta) / denominator;
      const velocityV0 = e1 * (1 - (r2 * modalDelta) / denominator);
      // −expm1(r2·t) сохраняет малую базовую позицию вместо 1−exp(r2·t).
      value = -Math.expm1(r2 * t) + (r2 + v0) * valueV0;
      velocity = r1 * r2 * valueV0 + v0 * velocityV0;
      if (basis !== undefined) {
        basis._valueV0 = valueV0;
        basis._velocityV0 = velocityV0;
      }
    }
  }

  if (basis !== undefined) {
    basis._value = value;
    // У старта −0 — нейтральный элемент, сохраняющий знак входного v0 при
    // последующем сложении basis._velocity + v0·basis._velocityV0.
    basis._velocity = t <= 0 ? -0 : velocity;
  }

  out.value = value;
  out.velocity = velocity;
  return out;
}

// Only projection and multi-channel animation need derivatives with respect to v0.
// Keep that output private to their imports even in a shared ESM chunk.
export function solveSpring(
  params: SpringParams,
  t: number,
  v0: number,
  out?: { value: number; velocity: number },
): { value: number; velocity: number } {
  return solveSpringWithBasis(params, t, v0, out);
}

const basisSample = { value: 0, velocity: 0 };

/**
 * Строит линейный по v0 базис тем же физическим ядром. Внутренний output-seam
 * дописывает производные коэффициенты из уже посчитанных exp/sin/cos, поэтому
 * пакет каналов платит ровно за один solve без второй копии трёх режимов.
 */
export function sampleSpringBasisUnchecked(
  params: SpringParams,
  t: number,
  out: MutableSpringBasis,
): MutableSpringBasis {
  solveSpringWithBasis(params, t, 0, basisSample, out);
  return out;
}

export { makeSpringValueSampler } from './spring-value.generated.js';
