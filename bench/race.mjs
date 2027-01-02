/** Сериализуется Playwright целиком. Каждый режим получает новый документ. */
export async function scene({ name, scenario, count, mode }) {
  const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
  const duration = 400;
  const group = scenario.endsWith('-group');
  const reverse = scenario.startsWith('reverse');
  const stream = scenario === 'stream';
  const observe = mode === 'poses';
  document.body.style.cssText = 'margin:0 220px;display:grid;grid-template-columns:repeat(25,30px);grid-auto-rows:16px';
  const nodes = Array.from({ length: count }, () => {
    const node = document.body.appendChild(document.createElement('div'));
    node.style.cssText = 'width:8px;height:8px;background:navy';
    return node;
  });
  const { animate, gsap } = window.lib;
  const go = {
    motion: (target, x) => animate(target, { x }, { duration: duration / 1000, ease: 'linear' }),
    gsap: (target, x) => gsap.to(target, { x, duration: duration / 1000, ease: 'none', overwrite: 'auto' }),
    animejs: (target, x) => animate(target, { x, duration, ease: 'linear' }),
  }[name] ?? ((target, x) => animate(target, { x }, { duration, ease: 'linear' }));
  const targets = scale => nodes.map((_, i) => scale * (group ? 200 : 100 + 100 * i / count));
  const outbound = targets(1);
  const requests = stream ? Array.from({ length: 40 }, (_, i) =>
    targets((i < 20 ? 1 : -1) * (0.5 + (i % 20) / 40))) : [targets(reverse ? 0 : 1)];
  const goal = requests.at(-1);
  // Все цели пропорциональны outbound: одной пары часов и одной доли достаточно на весь ряд.
  const effects = [];
  let startTime, from = 0, to = 0;
  function native(xs) {
    const now = document.timeline.currentTime;
    // A linear return to the original pose can reuse the entire path.
    // Stretch the full reversed path so the travelled fraction lasts duration.
    if (name === 'waapi-retime' && startTime !== undefined) {
      const elapsed = now - startTime;
      const full = duration / Math.min(1, elapsed / duration);
      const timing = { direction: 'reverse', duration: full, delay: elapsed + duration - full };
      for (const effect of effects) effect.effect.updateTiming(timing);
      return;
    }
    if (startTime !== undefined) from += (to - from) * Math.min(1, (now - startTime) / duration);
    startTime = now;
    to = xs[0] / outbound[0];
    for (let i = 0; i < count; i++) {
      const keys = { transform: [`translateX(${from * outbound[i]}px)`, `translateX(${xs[i]}px)`] };
      if (!reverse && !stream) {
        nodes[i].animate(keys, { duration, fill: 'forwards' }).startTime = now;
        continue;
      }
      if (name === 'waapi-reuse' && effects[i]) effects[i].effect.setKeyframes(keys);
      else {
        effects[i]?.cancel();
        effects[i] = nodes[i].animate(keys, { duration, fill: 'both' });
      }
      effects[i].startTime = now;
    }
  }
  function issue(xs) {
    if (name.startsWith('waapi')) native(xs);
    else if (group) go(nodes, xs[0]);
    else for (let i = 0; i < count; i++) go(nodes[i], xs[i]);
  }
  await frame();
  // Геометрия до начала и после конца замера, но никогда внутри временных прогонов.
  const left = nodes.map(node => node.getBoundingClientRect().left);
  const pose = () => nodes.map((node, i) => node.getBoundingClientRect().left - left[i]);
  let busy = mode === 'busy';
  const spin = () => { if (busy) requestAnimationFrame(spin); };
  spin();
  await frame();
  if (reverse) {
    issue(outbound);
    for (let i = 0; i < 8; i++) await frame();
  }
  const initial = observe ? pose() : null;
  const calls = [], samples = [];
  const start = document.timeline.currentTime;
  performance.mark('race:start');
  for (let i = 0; i < requests.length; i++) {
    if (i) await frame();
    if (observe && i) samples.push({ ms: document.timeline.currentTime - start, x: pose() });
    const t = performance.now();
    issue(requests[i]);
    calls.push(performance.now() - t);
  }
  const last = document.timeline.currentTime - start;
  if (observe) {
    do {
      const now = await frame();
      samples.push({ ms: now - start, x: pose() });
    } while (samples.at(-1).ms < last + duration + 100);
  } else await new Promise(resolve => setTimeout(resolve, duration + 100));
  performance.mark('race:end');
  busy = false;
  const final = pose();
  const miss = Math.max(...final.map((v, i) => Math.abs(v - goal[i])));
  return observe ? { initial, samples, goal, final, outbound, last, duration, requests: requests.length } :
    { calls, miss, errors: miss <= 0.5 ? [] : ['missed target'] };
}

/** Пересечение задач главного потока с окном; вложенные события не складываем повторно. */
export function taskTime(events) {
  const mark = name => events.find(e => e.name === name && e.cat.includes('user_timing'));
  const a = mark('race:start'), b = mark('race:end');
  if (!a || !b || a.pid !== b.pid || a.tid !== b.tid || b.ts <= a.ts) throw new Error('missing timing window');
  const tasks = events.filter(e => e.pid === a.pid && e.tid === a.tid && e.ph === 'X' && e.dur &&
    e.cat.includes('toplevel') && e.ts < b.ts && e.ts + e.dur > a.ts).sort((x, y) => x.ts - y.ts || y.dur - x.dur);
  let end = a.ts, total = 0, longest = 0;
  for (const e of tasks) {
    const until = Math.min(e.ts + e.dur, b.ts);
    const start = Math.max(a.ts, e.ts);
    longest = Math.max(longest, until - start);
    total += Math.max(0, until - Math.max(end, start));
    end = Math.max(end, until);
  }
  if (!total) throw new Error('empty main thread trace');
  return { total: total / 1000, longest: longest / 1000, elapsed: (b.ts - a.ts) / 1000 };
}

/** Проверяем каждую карточку, включая середину ряда, до устойчивого финиша. */
export function measure(scenario, { initial, samples, goal, final, outbound, requests, last, duration }) {
  const reverse = scenario.startsWith('reverse'), stream = scenario === 'stream';
  const errors = new Set();
  if (!samples.length || samples.length < requests || [initial, final, goal, ...samples.map(s => s.x)].some(xs =>
    xs.length !== outbound.length || !xs.every(Number.isFinite))) return { errors: ['incomplete poses'] };
  if (reverse && !initial.every((x, i) => x > 1 && x < outbound[i] - 1)) errors.add('not in flight');
  const arrived = xs => xs.every((x, i) => Math.abs(x - goal[i]) <= 0.5);
  let firstMs = null, finishMs = null, useful = 0, frames = 0, maxSkew = 0, maxGap = 0;
  let previous = initial, time = 0;
  const lost = [], edges = [];
  for (const [index, { x, ms }] of samples.entries()) {
    const sign = reverse || (stream && index >= requests / 2) ? -1 : 1;
    const progress = x.map((v, i) => v / outbound[i]);
    const skew = (Math.max(...progress) - Math.min(...progress)) * 100;
    maxSkew = Math.max(maxSkew, skew);
    edges.push({ ms, first: x[0], last: x.at(-1), skew });
    if (finishMs !== null) {
      if (!arrived(x)) errors.add('left target');
      continue;
    }
    const dt = ms - time;
    maxGap = Math.max(maxGap, dt);
    const tail = !stream || index >= requests - 1;
    const failed = x.findIndex((v, i) => {
      if (tail && Math.abs(previous[i] - goal[i]) <= 0.5 && Math.abs(v - goal[i]) <= 0.5) return false;
      // Даже синхронное ползание на сотые доли px вместо линейного шага — потеря кадра.
      const target = tail ? goal[i] : sign * (0.5 + (index % (requests / 2)) / requests) * outbound[i];
      const step = Math.abs(target - previous[i]) * Math.min(1, dt / duration);
      return sign * (v - previous[i]) <= Math.max(0.01, step / 4);
    });
    if (!stream || index < requests) {
      frames++;
      if (failed < 0) useful++;
    }
    if (failed >= 0) {
      lost.push({ frame: index + 1, card: failed + 1, from: previous[failed], to: x[failed] });
      errors.add(index === 0 ? 'lost first frame' : 'lost frame');
    }
    if (firstMs === null && x.every((v, i) => (reverse ? -1 : 1) * (v - initial[i]) > 0.01)) firstMs = ms;
    if (tail && arrived(x)) finishMs = ms - last;
    previous = x;
    time = ms;
  }
  if (maxGap > 25) errors.add('frame gap');
  if (maxSkew > 1) errors.add('out of sync');
  if (firstMs === null) errors.add('no progress');
  if (finishMs === null || !arrived(final)) errors.add('missed target');
  else if (finishMs < duration - 32) errors.add('early finish');
  if (stream) {
    const mid = samples[requests / 2 - 1].x;
    if (!mid.every((v, i) => v > initial[i] && v > samples[requests - 1].x[i])) errors.add('stalled stream');
  }
  return { firstMs, finishMs, useful, frames, lost, maxGap, maxSkew, initial, edges, final, errors: [...errors] };
}
