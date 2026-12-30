/**
 * src/future-layout/coordinator.ts — document-scoped coordinator поверхностей.
 *
 * Спека «DOCUMENT-SCOPED COORDINATOR»: один document — одна active
 * Future Layout generation. Законы запечатаны RED-тестами:
 *  - новый transition supersede-ит визуальное представление старого
 *    (onSupersede-handler вытесняемой generation вызывается в begin());
 *  - stale commit НЕ публикует состояние после supersede;
 *  - stale finish НЕ очищает новую generation;
 *  - cleanup ровно один раз; skip освобождает owner.
 *
 * Имена view-transition — монотонная последовательность модуля (не статичные
 * глобальные имена: коллизия невозможна в пределах realm), CSS отключает
 * UA-анимации group/image-pair/old/new (спека «VIEW TRANSITION HOST»).
 */

export interface SurfaceGenerationInput {
  readonly target: unknown;
  readonly fromWidth: number;
  readonly toWidth: number;
}

export interface SurfaceGeneration {
  readonly generation: number;
  readonly viewTransitionName: string;
  readonly generatedCss: string;
  /** Публикует состояние; stale после supersede — молча игнорируется. */
  commit(): void;
  /** Терминализирует generation ровно один раз; stale — игнорируется. */
  finish(): void;
  /** skip UA/host: терминализирует без публикации (owner освобождается). */
  skip(): void;
  readonly published: boolean;
  readonly released: boolean;
  /** true с момента, когда эта generation вытеснена новой (до finish/skip). */
  readonly superseded: boolean;
  /** Остановка старого визуального представления при supersede: begin()
   * новой generation вызывает handler ровно один раз (если зарегистрирован
   * и generation ещё не released). */
  onSupersede(handler: () => void): void;
}

export interface SurfaceCoordinator {
  begin(input?: SurfaceGenerationInput): SurfaceGeneration;
  readonly activeGeneration: number;
}

// Монотонный счётчик имён realm: уникальные bounded view-transition-name
// без глобальных статичных имён и без реестра владельцев.
let NAME_SEQ = 0;

function hostCss(name: string): string {
  // UA default-анимации width/height/transform/opacity полностью отключены:
  // браузер не исполняет собственный layout transition поверх Lab Motion.
  return ['group', 'image-pair', 'old', 'new']
    .map((p) => `::view-transition-${p}(${name}) { animation: none; }`)
    .join('\n');
}

export function createSurfaceCoordinator(): SurfaceCoordinator {
  let active = 0;
  let onSupersede: (() => void) | undefined;

  return {
    begin(): SurfaceGeneration {
      const previous = onSupersede;
      const generation = active = ++NAME_SEQ;
      const name = `lm-surface-${generation}`;
      let published = false, released = false;
      // Сначала сменяем владельца: cleanup старой проекции может вызвать begin().
      onSupersede = undefined;
      try { previous?.(); } catch { /* остановка старой — best effort */ }
      const release = (): void => {
        if (active !== generation) return;
        released = true;
        active = 0;
        onSupersede = undefined;
      };
      return {
        generation,
        viewTransitionName: name,
        generatedCss: hostCss(name),
        commit() { if (active === generation) published = true; },
        finish: release,
        skip: release,
        get published() { return published; },
        get released() { return released; },
        get superseded() { return !released && active !== generation; },
        onSupersede(handler) { if (active === generation) onSupersede = handler; },
      };
    },
    get activeGeneration() { return active; },
  };
}
