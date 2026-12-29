/**
 * compositor/cache.ts — ограниченный LRU-cache артефактов пружин.
 *
 * Зачем: staggered-списки и повторные интеракции компилируют ОДНУ и ту же
 * пружину много раз; компиляция (вычисление узлов) дороже поиска. Кэш амортизирует её
 * по элементам списка.
 *
 * Инвариант hot-path (mandate M1): ПОПАДАНИЕ не аллоцирует. Достигается так:
 * - Оба компилятора передают пять исходных IEEE-754 чисел
 *   (mass/stiffness/damping/v0/tolerance). Полиномиальная свёртка остаётся
 *   числом и не создаёт строк/объектов; окончательную identity проверяют поля.
 * - lookup(a,b,c,d,e) НЕ принимает замыкание-компилятор (замыкание аллоцировало
 *   бы на КАЖДЫЙ вызов, включая попадание); вызывающий сам делает
 *   `lookup → если undefined: compile+store`. Ветка попадания возвращает
 *   существующий артефакт до любой аллокации.
 * - Recency — интрузивный двусвязный LRU: hit переставляет существующий узел
 *   без аллокации, а полный cold-miss переиспользует хвостовой объект.
 *
 * Коллизии хеша безопасны: узел хранит пять исходных чисел и сверяет их на
 * попадании (без аллокаций) — несовпадение трактуется как промах (перекомпиляция
 * и перезапись), НИКОГДА не как чужой план. Exact-ключ принципиален: абсолютное
 * квантование малых коэффициентов меняло бы физику сильнее tolerance.
 */

/** Узел интрузивного LRU. Поля мутабельны ради переиспользования при вытеснении. */
class CacheNode<T> {
  declare _hash: number;
  declare a: number;
  declare b: number;
  declare c: number;
  declare d: number;
  declare e: number;
  declare _value: T;
  _prev: CacheNode<T> = this;
  _next: CacheNode<T> = this;
}

/**
 * Свёртка пяти raw double без аллокаций. Коллизия влияет только на hit-rate:
 * lookup всегда сверяет все исходные поля до возврата значения.
 */
function hash5(a: number, b: number, c: number, d: number, e: number): number {
  return ((((a * 31 + b) * 31 + c) * 31 + d) * 31 + e);
}

/** Ёмкость по умолчанию — слотов артефактов кривой в одном кэше. */
export const DEFAULT_CACHE_CAPACITY = 256;

/**
 * Ограниченный LRU-cache: числовой exact-key → артефакт кривой. Тип задаёт
 * владелец; compositor хранит единый `{ easing, serialized samples }` для всех
 * browser-веток. O(1) и ноль аллокаций на попадании/устоявшемся вытеснении.
 * Не потокобезопасен (JS однопоточен на кадре).
 */
export interface SpringLinearCache<T = string> {
  readonly _capacity: number;
  readonly _map: Map<number, CacheNode<T>>;
  _head: CacheNode<T> | undefined;
}

export function createSpringLinearCacheState<T = string>(capacity: number): SpringLinearCache<T> {
  // Нормализация живёт на единственной границе создания состояния: ни прямой
  // internal-consumer, ни публичная оболочка не могут собрать безграничный
  // либо неработающий LRU. Дефолт сохраняет прежний публичный контракт.
  const parsed = typeof capacity === 'number' && capacity > 0 && capacity % 1 === 0
    ? capacity
    : DEFAULT_CACHE_CAPACITY;
  return { _capacity: parsed, _map: new Map(), _head: undefined };
}

/** Кольцо: перед головой всегда самый старый узел. */
function touch<T>(cache: SpringLinearCache<T>, node: CacheNode<T>): void {
  const head = cache._head;
  if (head === node) return;
  if (head) {
    node._prev._next = node._next;
    node._next._prev = node._prev;
    node._prev = head._prev;
    node._next = head;
    node._prev._next = node;
    head._prev = node;
  }
  cache._head = node;
}

/**
 * Поиск по точному числовому ключу. Возвращает артефакт при попадании и даёт
 * узел в MRU-голову либо undefined при промахе.
 */
export function lookupSpringLinearCache<T>(
  cache: SpringLinearCache<T>,
  a: number,
  b: number,
  c: number,
  d: number,
  e: number,
): T | undefined {
  const hash = hash5(a, b, c, d, e);
  const node = cache._map.get(hash);
  // Сверка исходных чисел отсекает коллизию хеша (промах, не чужой план).
  if (node && node.a === a && node.b === b && node.c === c && node.d === d && node.e === e) {
    touch(cache, node);
    return node._value;
  }
  return undefined;
}

/**
 * Кладёт артефакт под точный числовой ключ. При заполнении ПЕРЕИСПОЛЬЗУЕТ
 * LRU-хвост. Промах на коллизии
 * хеша перезаписывает старую запись под тем же хешем (её ключ отличался).
 */
export function storeSpringLinearCache<T>(
  cache: SpringLinearCache<T>,
  a: number,
  b: number,
  c: number,
  d: number,
  e: number,
  value: T,
): void {
  const hash = hash5(a, b, c, d, e);
  let node = cache._map.get(hash);
  if (!node) {
    if (cache._map.size === cache._capacity) {
      node = cache._head!._prev;
      cache._map.delete(node._hash);
    } else node = new CacheNode<T>();
    node._hash = hash;
    cache._map.set(hash, node);
  }
  touch(cache, node);
  node.a = a;
  node.b = b;
  node.c = c;
  node.d = d;
  node.e = e;
  node._value = value;
}

// Холодный inspection/reset shell вынесен из class prototype: consumer-путь
// общей кривой не платит за методы, которые нужны только изолированной фабрике.
export function springLinearCacheSize(cache: SpringLinearCache<unknown>): number {
  return cache._map.size;
}

export function springLinearCacheCapacity(cache: SpringLinearCache<unknown>): number {
  return cache._capacity;
}

export function clearSpringLinearCache(cache: SpringLinearCache<unknown>): void {
  cache._map.clear();
  cache._head = undefined;
}
