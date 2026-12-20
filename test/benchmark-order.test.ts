import { describe, expect, it } from 'vitest';
import { assertBalancedRunBlocks, makeRoundRobinOrders } from '../bench/order.mjs';

describe('Порядок измерений', () => {
  it('чередует участников на каждой позиции', () => {
    const ids = ['a', 'b', 'c', 'd'];
    const orders = makeRoundRobinOrders(ids, 8, 0x51f15e);
    expect(orders).toEqual(makeRoundRobinOrders(ids, 8, 0x51f15e));
    expect(orders).not.toEqual(Array.from({ length: 8 }, () => ids));
    for (const order of orders) expect([...order].sort()).toEqual([...ids].sort());
    for (let position = 0; position < ids.length; position++) {
      const counts = new Map(ids.map((id) => [id, 0]));
      for (const order of orders) counts.set(order[position]!, counts.get(order[position]!)! + 1);
      expect(new Set(counts.values())).toEqual(new Set([2]));
    }
  });

  it('меняет порядок между блоками и отклоняет неполный блок', () => {
    const ids = Array.from({ length: 9 }, (_, index) => `lib-${index}`);
    const orders = makeRoundRobinOrders(ids, 18, 0x51f15e);
    expect(orders).toEqual(makeRoundRobinOrders(ids, 18, 0x51f15e));
    expect(orders.slice(9)).not.toEqual(orders.slice(0, 9));
    for (let block = 0; block < 2; block++) {
      const blockOrders = orders.slice(block * ids.length, (block + 1) * ids.length);
      for (let position = 0; position < ids.length; position++) {
        expect(new Set(blockOrders.map((order) => order[position]))).toEqual(new Set(ids));
      }
    }
    expect(() => assertBalancedRunBlocks('BENCH_RUNS', orders, ids)).not.toThrow();
    expect(() => assertBalancedRunBlocks('BENCH_RUNS', 8, ids.length)).toThrow(/BENCH_RUNS/);
    expect(() => assertBalancedRunBlocks('BENCH_RUNS', 10, ids.length)).toThrow(/BENCH_RUNS/);

    const duplicate = structuredClone(orders);
    duplicate[1] = [...duplicate[0]];
    expect(() => assertBalancedRunBlocks('BENCH_RUNS', duplicate, ids)).toThrow(/BENCH_RUNS/);

    const missing = structuredClone(orders);
    missing[0][0] = missing[0][1];
    expect(() => assertBalancedRunBlocks('BENCH_RUNS', missing, ids)).toThrow(/run 1/i);
  });
});
