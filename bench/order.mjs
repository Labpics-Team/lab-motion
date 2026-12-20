function seededShuffle(values, seed) {
  const out = [...values];
  let state = seed >>> 0;
  const random = () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 0x1_0000_0000;
  };
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

/**
 * Один seeded shuffle задаёт базу, циклический сдвиг балансирует каждую позицию.
 * При числе прогонов, кратном N, каждый участник бывает на каждом месте поровну.
 */
export function makeRoundRobinOrders(ids, runs, seed) {
  if (!Array.isArray(ids) || ids.length === 0) throw new Error('round-robin: пустой список');
  return Array.from({ length: runs }, (_, run) => {
    const block = Math.floor(run / ids.length);
    const base = seededShuffle(ids, (seed + Math.imul(block, 0x9e3779b9)) >>> 0);
    const offset = run % ids.length;
    return [...base.slice(offset), ...base.slice(0, offset)];
  });
}

export function assertBalancedRunBlocks(name, ordersOrRuns, participantsOrIds) {
  if (Number.isSafeInteger(ordersOrRuns) && Number.isSafeInteger(participantsOrIds)) {
    if (
      participantsOrIds <= 0 ||
      ordersOrRuns < participantsOrIds ||
      ordersOrRuns % participantsOrIds !== 0
    ) {
      throw new Error(`${name}: число прогонов должно быть положительным кратным числу участников (${participantsOrIds})`);
    }
    return;
  }

  const orders = ordersOrRuns;
  const ids = participantsOrIds;
  if (!Array.isArray(orders) || !Array.isArray(ids) || ids.length === 0) {
    throw new Error(`${name}: ожидались матрица порядков и список участников`);
  }
  const uniqueIds = new Set(ids);
  if (uniqueIds.size !== ids.length || orders.length < ids.length || orders.length % ids.length !== 0) {
    throw new Error(`${name}: требуются полные блоки по ${ids.length} прогонов`);
  }
  for (let run = 0; run < orders.length; run++) {
    const order = orders[run];
    if (
      !Array.isArray(order) ||
      order.length !== ids.length ||
      new Set(order).size !== ids.length ||
      order.some((id) => !uniqueIds.has(id))
    ) {
      throw new Error(`${name}: run ${run + 1} не является перестановкой участников`);
    }
  }
  for (let blockStart = 0; blockStart < orders.length; blockStart += ids.length) {
    for (let position = 0; position < ids.length; position++) {
      const seen = new Set();
      for (let offset = 0; offset < ids.length; offset++) {
        seen.add(orders[blockStart + offset][position]);
      }
      if (seen.size !== ids.length) {
        throw new Error(`${name}: блок ${blockStart / ids.length + 1}, позиция ${position + 1} не сбалансирована`);
      }
    }
  }
}
