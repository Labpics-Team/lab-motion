/** Сцена без зависимостей: измерение и наблюдение получают отдельные документы. */
export async function springScene({ name, scenario, count, mode }) {
  const native = name === 'waapi', observe = mode === 'poses';
  const release = scenario !== 'spring-start', corner = scenario === 'spring-turn';
  const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
  const response = 320, w = 2000 * Math.PI / response;
  const duration = 900, windowMs = 1100;
  const nodes = Array.from({ length: count }, (_, i) => {
    const el = document.body.appendChild(document.createElement('div'));
    el.style.cssText = `position:absolute;top:${i % 20 * 16 + 40}px;left:${(i / 20 | 0) * 30 + 210}px;width:8px;height:8px;background:navy`;
    return el;
  });
  const out = nodes.map((_, i) => [100 + 90 * i / count, 20 + 50 * i / count]);
  const goals = release ? out.map(([, y]) => [0, corner ? 120 - y : 0]) : out;
  const previous = [], runs = [];
  let busy = mode === 'busy';
  const spin = () => { if (busy) requestAnimationFrame(spin); };
  spin(); await frame();
  const origin = nodes.map(el => el.getBoundingClientRect());
  await frame();
  const clock = () => document.timeline.currentTime;
  // Free response of a critically damped spring in the original coordinates.
  function at(x, v, goal, t) {
    return goal + ((x - goal) * (1 + w * t) + v * t) * Math.exp(-w * t);
  }
  const text = (x, y) => `translate(${x}px,${y}px)`;
  const outboundStart = clock();
  function issue(active, targets, elapsed, start) {
    if (!native) {
      targets.forEach(([x, y], i) => active.push(lib.animate(nodes[i], { x, y }, { spring: { response } })));
      return;
    }
    const p = at(0, 0, 1, elapsed), v = w * w * elapsed * Math.exp(-w * elapsed);
    const turning = active === runs && corner;
    // Одна кривая для пропорциональных путей; повороту нужны обе координаты.
    const easing = turning ? 'linear' : `linear(${Array.from({ length: 193 }, (_, j) => {
      const goal = elapsed ? 0 : 1;
      return j === 192 ? 1 : +((at(p, v, goal, duration / 1000 * j / 192) - p) / (goal - p)).toFixed(6);
    })})`;
    for (let i = 0; i < count; i++) {
      const [x, y] = out[i], [tx, ty] = targets[i];
      const keys = { transform: turning ? Array.from({ length: 193 }, (_, j) => {
        const t = duration / 1000 * j / 192;
        return j === 192 ? text(tx, ty) : text(at(x * p, x * v, tx, t), at(y * p, y * v, ty, t));
      }) : [text(x * p, y * p), text(tx, ty)] };
      if (active === runs) previous[i]?.cancel();
      const effect = nodes[i].animate(keys, { duration, easing, fill: 'both' });
      effect.startTime = start; active.push(effect);
    }
  }
  if (release) {
    issue(previous, out, 0, outboundStart);
    for (let j = 0; j < 6; j++) await frame();
  }
  const start = clock(), elapsed = (start - outboundStart) / 1000;
  let keys = 0, effects = 0;
  if (observe) {
    const animate = Element.prototype.animate;
    Element.prototype.animate = function (frames, timing) {
      effects++; keys += Array.isArray(frames) ? frames.length : frames.transform.length;
      return animate.call(this, frames, timing);
    };
  }
  const errors = new Set();
  let maxGap = 0, worst = 0, last = 0, first = null;
  function check(ms) {
    const decay = Math.exp(-w * elapsed), p = 1 - (1 + w * elapsed) * decay, v = w * w * elapsed * decay;
    maxGap = Math.max(maxGap, ms - last); last = ms;
    nodes.forEach((el, i) => {
      const rect = el.getBoundingClientRect(), x = rect.left - origin[i].left, y = rect.top - origin[i].top;
      const expected = out[i].map((a, j) => at(a * p, a * v, goals[i][j], ms / 1000));
      const error = Math.hypot(x - expected[0], y - expected[1]);
      worst = Math.max(worst, error);
      if (!(error <= .5)) { errors.add('trajectory'); first ??= { i, ms, x, y, expected }; }
    });
  }
  performance.mark('race:start');
  const t = performance.now();
  issue(runs, goals, elapsed, start);
  const calls = [performance.now() - t];
  let done = false;
  Promise.all(runs.map(async (run, i) => {
    const result = await run.finished;
    if (native) {
      nodes[i].style.transform = text(...goals[i]); run.cancel();
    } else if (result.status !== 'finished') errors.add('unfinished');
  })).then(() => { done = true; }, () => errors.add('rejected'));
  if (observe) {
    do { await frame(); check(clock() - start); } while (last < windowMs);
    if (maxGap > 25) errors.add('frame gap');
  } else await new Promise(resolve => setTimeout(resolve, Math.max(0, windowMs - (performance.now() - t))));
  performance.mark('race:end'); busy = false;
  if (!done || document.getAnimations().length) errors.add('unfinished');
  if (!native && previous.some(run => run.state !== 'stopped')) errors.add('donor still active');
  if (!observe) check(windowMs);
  return { calls, errors: [...errors], effects, keys, worst, first, maxGap };
}
