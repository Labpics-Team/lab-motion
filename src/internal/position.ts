/** Both clocks supply their own end cursor and time unit. Invalid references yield NaN. */
export function resolvePosition(at: string | number | undefined, labels: ReadonlyMap<string, number>, end: number, start: number): number {
  if (typeof at !== 'string') return at === undefined ? end : at;
  const match = /^([^=]*?)(?:([+-])=(\d+|\d*\.\d+))?$/.exec(at.trim());
  if (!match) return NaN;
  const [, name, sign, amount] = match;
  const base = name === '<' ? start : name === '>' || !name && sign ? end : labels.get(name!) ?? NaN;
  return sign ? base + Number(sign + amount) : base;
}
