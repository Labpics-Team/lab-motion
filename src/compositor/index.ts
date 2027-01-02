/**
 * Публичный фасад compositor: ядро не зависит от дополнительных композиций,
 * поэтому новые возможности не могут замкнуть граф импортов через этот barrel.
 */

export {
  CompositorSpring, DEFAULT_TOLERANCE, compileSpringLinear, compileSpringPlan, createSpringLinearCache,
  handoffToLive, readCompositorSpring, resolveCompositorTier, supportsCompositor, supportsLinearEasing,
  type CompositorPlan, type CompositorPlanOptions, type CompositorSpringOptions, type CompositorTier,
  type HandoffToLiveOptions, type ReadSpringOptions, type SetTimerFn, type SpringLinearCompiler,
  type SpringLinearOptions, type SpringNode,
} from './core.js';
export { springCSS } from './css.js';
