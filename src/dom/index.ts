/** @addonrpc/layer-layout DOM API. */
export {
  createCanvasCameraController,
  type CanvasCameraAnimationSettings,
  type CanvasCameraCenterOptions,
  type CanvasCameraController,
  type CanvasCameraControllerOptions,
  type CanvasCameraEasing,
  type CanvasCameraMoveOptions,
} from "./camera.ts";
export {
  applyLayerFrameGeometry,
  applyLayerShellState,
  applyLayerWorldPosition,
  type LayerFrameBounds,
  type LayerShellStateOptions,
  type ResolvedLayerShellState,
} from "./layer-shell.ts";
export {
  mountStage,
  type StageBackgroundContext,
  type StageControls,
  type StageHandle,
  type StageHost,
  type StageNodeContext,
  type StageOptions,
  type StagePaneContext,
  type StagePaneRenderResult,
} from "./stage.ts";
export {
  mountStackLayerManager,
  mountStackLayerManager as mountLayerManager,
  type StackLayerManagerHandle,
  type StackLayerManagerOptions,
} from "./layer-manager.ts";
export {
  DENSITY_NAMES,
  STAGE_STYLES,
  THEME_NAMES,
  ensureStageStyles,
  resolveDensity,
  resolveTheme,
  type DensityMode,
  type DensityName,
  type StyleOptions,
  type ThemeMode,
  type ThemeName,
} from "./styles.ts";
